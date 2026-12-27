import { DEFAULT_BROWSER_UA } from "../src/lib/mal-utils.js";
import { jsonError, jsonOk } from "../src/lib/response.js";
import {
	getTraktAccessToken,
	getTraktClientId,
} from "../src/lib/trakt-auth.js";

const DIRECT_ENDPOINTS = new Map([
	["stats", "stats"],
	["recent-movies", "history/movies?limit=25"],
	["recent-episodes", "history/shows?limit=25"],
]);

const PAGINATED_ENDPOINTS = new Map([
	[
		"watchlist-movies",
		{ path: "watchlist/movies/released", mediaKey: "movie" },
	],
	["watchlist-shows", { path: "watchlist/shows/released", mediaKey: "show" }],
]);

export function getTraktUsername() {
	return (
		process.env.TRAKT_USERNAME ||
		process.env.NEXT_PUBLIC_TRAKT_USERNAME ||
		"noahffiliation"
	);
}

export function getTraktHeaders(accessToken) {
	const headers = {
		"Content-Type": "application/json",
		"trakt-api-version": "2",
		"trakt-api-key": getTraktClientId(),
		"User-Agent": DEFAULT_BROWSER_UA,
	};
	if (accessToken) {
		headers.Authorization = `Bearer ${accessToken}`;
	}
	return headers;
}

async function fetchTraktUrl(url) {
	const token = await getTraktAccessToken();
	let response = await fetch(url, {
		method: "GET",
		headers: getTraktHeaders(token),
	});

	if (response.status === 401 && token) {
		const refreshedToken = await getTraktAccessToken({
			forceRefresh: true,
			failedToken: token,
		});
		response = await fetch(url, {
			method: "GET",
			headers: getTraktHeaders(refreshedToken),
		});
	}

	return response;
}

async function fetchTrakt(endpointPath) {
	const username = encodeURIComponent(getTraktUsername());
	const response = await fetchTraktUrl(
		`https://api.trakt.tv/users/${username}/${endpointPath}`,
	);

	if (!response.ok) {
		throw new Error(`Failed to fetch Trakt endpoint: ${endpointPath}`);
	}

	return response;
}

function filterWatchlistItems(items, mediaKey, sortHow) {
	const filtered = items.filter((item) => Boolean(item?.[mediaKey]));
	return sortHow?.toLowerCase() === "desc" ? filtered.toReversed() : filtered;
}

async function fetchTraktPaginated(endpointPath, mediaKey) {
	const username = encodeURIComponent(getTraktUsername());
	const limit = 250;
	const baseUrl = `https://api.trakt.tv/users/${username}/${endpointPath}`;
	const response = await fetchTraktUrl(`${baseUrl}?limit=${limit}&page=1`);

	if (!response.ok) {
		throw new Error(`Failed to fetch Trakt paginated: ${endpointPath}`);
	}

	const pageCountHeader = response.headers.get("X-Pagination-Page-Count");
	const pageCount = pageCountHeader ? Number.parseInt(pageCountHeader, 10) : 1;
	const sortHow = response.headers.get("X-Sort-How");
	const truncated = Boolean(response.headers.get("X-Visitor-Depth"));
	let allItems = await response.json();

	if (pageCount > 1) {
		const promises = [];
		for (let p = 2; p <= pageCount; p++) {
			promises.push(
				fetchTraktUrl(`${baseUrl}?limit=${limit}&page=${p}`).then(
					async (res) => {
						if (!res.ok) throw new Error(`Failed to fetch page ${p}`);
						return res.json();
					},
				),
			);
		}
		const remainingPages = await Promise.all(promises);
		for (const pageData of remainingPages) {
			allItems = allItems.concat(pageData);
		}
	}

	return {
		items: filterWatchlistItems(allItems, mediaKey, sortHow),
		truncated,
	};
}

async function fetchWatchedShowsCount() {
	const res = await fetchTrakt("watched/shows?limit=1&page=1");
	if (res.headers.get("X-Visitor-Depth")) {
		const statsRes = await fetchTrakt("stats");
		const stats = await statsRes.json();
		if (typeof stats?.shows?.watched === "number") {
			return stats.shows.watched;
		}
	}
	const itemCountHeader = res.headers.get("X-Pagination-Item-Count");
	return itemCountHeader
		? Number.parseInt(itemCountHeader, 10)
		: (await res.json()).length;
}

export async function GET(request) {
	const { searchParams } = new URL(request.url, "http://localhost");
	const endpoint = searchParams.get("endpoint") ?? "";

	if (endpoint === "profile") {
		const rawUsername = getTraktUsername();
		const username = encodeURIComponent(rawUsername);
		return jsonOk({
			username: rawUsername,
			profileUrl: `https://og.trakt.tv/users/${username}`,
		});
	}

	try {
		const directPath = DIRECT_ENDPOINTS.get(endpoint);
		if (directPath) {
			const res = await fetchTrakt(directPath);
			return jsonOk(await res.json());
		}

		const paginatedConfig = PAGINATED_ENDPOINTS.get(endpoint);
		if (paginatedConfig) {
			const { items, truncated } = await fetchTraktPaginated(
				paginatedConfig.path,
				paginatedConfig.mediaKey,
			);
			return jsonOk(
				items,
				truncated ? { "Cache-Control": "no-store" } : undefined,
			);
		}

		if (endpoint === "watched-shows") {
			return jsonOk({ count: await fetchWatchedShowsCount() });
		}

		return jsonError("Invalid or missing endpoint parameter", 400);
	} catch {
		return jsonError("Failed to fetch Trakt data", 502);
	}
}
