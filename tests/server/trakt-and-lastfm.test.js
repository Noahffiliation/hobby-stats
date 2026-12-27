import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { GET as getLastfm, getLastfmUsername } from "../../api/lastfm.js";
import {
	GET as getTrakt,
	getTraktHeaders,
	getTraktUsername,
} from "../../api/trakt.js";
import { EDGE_CACHE_CONTROL } from "../../src/lib/response.js";
import { resetTraktAuthState } from "../../src/lib/trakt-auth.js";

describe("api/trakt", () => {
	const savedEnv = { ...process.env };
	const originalFetch = globalThis.fetch;

	beforeEach(() => {
		process.env = { ...savedEnv };
		delete process.env.TRAKT_USERNAME;
		delete process.env.NEXT_PUBLIC_TRAKT_USERNAME;
		delete process.env.TRAKT_API_KEY;
		delete process.env.NEXT_PUBLIC_TRAKT_API_KEY;
		delete process.env.TRAKT_CLIENT_SECRET;
		delete process.env.TRAKT_ACCESS_TOKEN;
		delete process.env.TRAKT_REFRESH_TOKEN;
		delete process.env.UPSTASH_REDIS_REST_URL;
		delete process.env.UPSTASH_REDIS_REST_TOKEN;
		delete process.env.KV_REST_API_URL;
		delete process.env.KV_REST_API_TOKEN;
		delete process.env.TRAKT_KV_KEY;
		resetTraktAuthState();
	});

	afterEach(() => {
		process.env = { ...savedEnv };
		globalThis.fetch = originalFetch;
		resetTraktAuthState();
	});

	it("resolves username and headers from primary, fallback, and default env vars", () => {
		assert.equal(getTraktUsername(), "noahffiliation");
		assert.equal(getTraktHeaders()["trakt-api-key"], "");

		process.env.NEXT_PUBLIC_TRAKT_USERNAME = "pub_user";
		process.env.NEXT_PUBLIC_TRAKT_API_KEY = "pub_key";
		assert.equal(getTraktUsername(), "pub_user");
		assert.equal(getTraktHeaders()["trakt-api-key"], "pub_key");

		process.env.TRAKT_USERNAME = "srv_user";
		process.env.TRAKT_API_KEY = "srv_key";
		assert.equal(getTraktUsername(), "srv_user");
		assert.equal(getTraktHeaders()["trakt-api-key"], "srv_key");
		assert.equal(getTraktHeaders().Authorization, undefined);
		assert.equal(getTraktHeaders("tok_123").Authorization, "Bearer tok_123");
	});

	it("attaches Bearer token when configured and retries on 401 via token refresh or unauthenticated fallback", async () => {
		process.env.TRAKT_API_KEY = "cid";
		process.env.TRAKT_CLIENT_SECRET = "csec";
		process.env.TRAKT_ACCESS_TOKEN = "stale_tok";
		process.env.TRAKT_REFRESH_TOKEN = "ref_tok";

		const seenAuthHeaders = [];
		globalThis.fetch = mock.fn(async (url, init) => {
			if (String(url).includes("/oauth/token")) {
				return Response.json({
					access_token: "new_tok",
					refresh_token: "new_ref",
					expires_in: 86400,
				});
			}
			const auth = init?.headers?.Authorization;
			seenAuthHeaders.push(auth);
			if (auth === "Bearer stale_tok") {
				return new Response("Unauthorized", { status: 401 });
			}
			return Response.json([{ type: "movie", movie: { title: "Full List" } }]);
		});

		const retryOk = await getTrakt(
			new Request("http://localhost/api/trakt?endpoint=watchlist-movies"),
		);
		assert.equal(retryOk.status, 200);
		assert.deepEqual(await retryOk.json(), [
			{ type: "movie", movie: { title: "Full List" } },
		]);
		assert.deepEqual(seenAuthHeaders, ["Bearer stale_tok", "Bearer new_tok"]);

		// When refresh cannot recover (no refresh token), falls back to unauthenticated request
		resetTraktAuthState();
		delete process.env.TRAKT_REFRESH_TOKEN;
		process.env.TRAKT_ACCESS_TOKEN = "revoked_tok";
		const fallbackAuthHeaders = [];
		globalThis.fetch = mock.fn(async (_url, init) => {
			const auth = init?.headers?.Authorization;
			fallbackAuthHeaders.push(auth);
			if (auth === "Bearer revoked_tok") {
				return new Response("Unauthorized", { status: 401 });
			}
			return Response.json({ movies: { watched: 10 } });
		});

		const fallbackOk = await getTrakt(
			new Request("http://localhost/api/trakt?endpoint=stats"),
		);
		assert.equal(fallbackOk.status, 200);
		assert.deepEqual(fallbackAuthHeaders, ["Bearer revoked_tok", undefined]);
	});

	it("handles profile, stats, watched-shows (with and without header), recent-movies, and recent-episodes", async () => {
		const profileRes = await getTrakt(
			new Request("http://localhost/api/trakt?endpoint=profile"),
		);
		assert.equal(profileRes.status, 200);
		assert.deepEqual(await profileRes.json(), {
			username: "noahffiliation",
			profileUrl: "https://og.trakt.tv/users/noahffiliation",
		});

		globalThis.fetch = mock.fn(async (url) => {
			if (url.endsWith("/stats")) {
				return Response.json({ movies: { watched: 42 } });
			}
			if (url.includes("/watched/shows")) {
				return new Response(JSON.stringify([{ show: { title: "A" } }]), {
					status: 200,
					headers: { "X-Pagination-Item-Count": "88" },
				});
			}
			if (url.includes("/history/movies")) {
				return Response.json([{ id: 1, movie: { title: "Inception" } }]);
			}
			if (url.includes("/history/shows")) {
				return Response.json([{ id: 2, show: { title: "Severance" } }]);
			}
			return new Response("Not found", { status: 404 });
		});

		const statsRes = await getTrakt(
			new Request("http://localhost/api/trakt?endpoint=stats"),
		);
		assert.equal(statsRes.status, 200);
		assert.deepEqual(await statsRes.json(), { movies: { watched: 42 } });

		const watchedRes = await getTrakt(
			new Request("http://localhost/api/trakt?endpoint=watched-shows"),
		);
		assert.deepEqual(await watchedRes.json(), { count: 88 });

		const moviesRes = await getTrakt(
			new Request("http://localhost/api/trakt?endpoint=recent-movies"),
		);
		assert.equal((await moviesRes.json())[0].movie.title, "Inception");

		const episodesRes = await getTrakt(
			new Request("http://localhost/api/trakt?endpoint=recent-episodes"),
		);
		assert.equal((await episodesRes.json())[0].show.title, "Severance");

		// Watched shows fallback to array length when pagination header is absent
		globalThis.fetch = mock.fn(async () =>
			Response.json([{ show: { title: "S1" } }, { show: { title: "S2" } }]),
		);
		const fallbackWatched = await getTrakt(
			new Request("http://localhost/api/trakt?endpoint=watched-shows"),
		);
		assert.deepEqual(await fallbackWatched.json(), { count: 2 });

		// Watched shows falls back to /stats when X-Visitor-Depth truncates pagination
		globalThis.fetch = mock.fn(async (url) => {
			if (url.includes("/watched/shows")) {
				return new Response(JSON.stringify([{ show: { title: "A" } }]), {
					status: 200,
					headers: {
						"X-Pagination-Item-Count": "25",
						"X-Visitor-Depth": "25",
					},
				});
			}
			if (url.endsWith("/stats")) {
				return Response.json({ shows: { watched: 528 } });
			}
			return new Response("Not found", { status: 404 });
		});
		const visitorWatched = await getTrakt(
			new Request("http://localhost/api/trakt?endpoint=watched-shows"),
		);
		assert.deepEqual(await visitorWatched.json(), { count: 528 });

		// When /stats lacks numeric shows.watched under X-Visitor-Depth, fall back to pagination count
		globalThis.fetch = mock.fn(async (url) => {
			if (url.includes("/watched/shows")) {
				return new Response(JSON.stringify([{ show: { title: "A" } }]), {
					status: 200,
					headers: {
						"X-Pagination-Item-Count": "25",
						"X-Visitor-Depth": "25",
					},
				});
			}
			return Response.json(null);
		});
		const visitorWatchedNullStats = await getTrakt(
			new Request("http://localhost/api/trakt?endpoint=watched-shows"),
		);
		assert.deepEqual(await visitorWatchedNullStats.json(), { count: 25 });

		globalThis.fetch = mock.fn(async (url) => {
			if (url.includes("/watched/shows")) {
				return new Response(JSON.stringify([{ show: { title: "A" } }]), {
					status: 200,
					headers: {
						"X-Pagination-Item-Count": "25",
						"X-Visitor-Depth": "25",
					},
				});
			}
			return Response.json({ shows: {} });
		});
		const visitorWatchedMissingField = await getTrakt(
			new Request("http://localhost/api/trakt?endpoint=watched-shows"),
		);
		assert.deepEqual(await visitorWatchedMissingField.json(), { count: 25 });
	});

	it("handles paginated watchlist-movies and watchlist-shows across multiple pages", async () => {
		globalThis.fetch = mock.fn(async (url) => {
			if (url.includes("page=1")) {
				return new Response(
					JSON.stringify([
						{ type: "show", show: { title: "Ignored Show" } },
						{ type: "movie", movie: { title: "M1" } },
						null,
					]),
					{
						status: 200,
						headers: {
							"X-Pagination-Page-Count": "2",
							"X-Sort-How": "asc",
						},
					},
				);
			}
			return Response.json([{ type: "movie", movie: { title: "M2" } }]);
		});

		const moviesWl = await getTrakt(
			new Request("http://localhost/api/trakt?endpoint=watchlist-movies"),
		);
		assert.equal(moviesWl.status, 200);
		assert.equal(moviesWl.headers.get("Cache-Control"), EDGE_CACHE_CONTROL);
		assert.deepEqual(await moviesWl.json(), [
			{ type: "movie", movie: { title: "M1" } },
			{ type: "movie", movie: { title: "M2" } },
		]);

		// Trakt visitor mode returns mixed types sorted desc -> filter by media type and normalize to asc
		globalThis.fetch = mock.fn(
			async () =>
				new Response(
					JSON.stringify([
						{ type: "show", show: { title: "Newest Show" } },
						{ type: "movie", movie: { title: "Newest Movie" } },
						{ type: "show", show: { title: "Older Show" } },
						{ type: "movie", movie: { title: "Older Movie" } },
					]),
					{
						status: 200,
						headers: {
							"X-Pagination-Page-Count": "1",
							"X-Sort-By": "added",
							"X-Sort-How": "desc",
							"X-Visitor-Depth": "25",
						},
					},
				),
		);
		const visitorMoviesWl = await getTrakt(
			new Request("http://localhost/api/trakt?endpoint=watchlist-movies"),
		);
		assert.equal(visitorMoviesWl.headers.get("Cache-Control"), "no-store");
		assert.deepEqual(await visitorMoviesWl.json(), [
			{ type: "movie", movie: { title: "Older Movie" } },
			{ type: "movie", movie: { title: "Newest Movie" } },
		]);

		const visitorShowsWl = await getTrakt(
			new Request("http://localhost/api/trakt?endpoint=watchlist-shows"),
		);
		assert.equal(visitorShowsWl.headers.get("Cache-Control"), "no-store");
		assert.deepEqual(await visitorShowsWl.json(), [
			{ type: "show", show: { title: "Older Show" } },
			{ type: "show", show: { title: "Newest Show" } },
		]);

		globalThis.fetch = mock.fn(async () =>
			Response.json([{ show: { title: "Show1" } }]),
		);
		const showsWl = await getTrakt(
			new Request("http://localhost/api/trakt?endpoint=watchlist-shows"),
		);
		assert.deepEqual(await showsWl.json(), [{ show: { title: "Show1" } }]);
	});

	it("returns 400 on invalid endpoint and 502 on upstream failure", async () => {
		const invalid = await getTrakt(
			new Request("http://localhost/api/trakt?endpoint=nope"),
		);
		assert.equal(invalid.status, 400);

		globalThis.fetch = mock.fn(
			async () => new Response("Err", { status: 500 }),
		);
		const failSingle = await getTrakt(
			new Request("http://localhost/api/trakt?endpoint=stats"),
		);
		assert.equal(failSingle.status, 502);

		const failPaginated1 = await getTrakt(
			new Request("http://localhost/api/trakt?endpoint=watchlist-movies"),
		);
		assert.equal(failPaginated1.status, 502);

		globalThis.fetch = mock.fn(async (url) => {
			if (url.includes("page=1")) {
				return new Response(JSON.stringify([{ movie: { title: "M1" } }]), {
					status: 200,
					headers: { "X-Pagination-Page-Count": "2" },
				});
			}
			return new Response("Page 2 failed", { status: 503 });
		});
		const failPaginated2 = await getTrakt(
			new Request("http://localhost/api/trakt?endpoint=watchlist-movies"),
		);
		assert.equal(failPaginated2.status, 502);
	});
});

describe("api/lastfm", () => {
	const savedEnv = { ...process.env };
	const originalFetch = globalThis.fetch;

	beforeEach(() => {
		process.env = { ...savedEnv };
		delete process.env.LASTFM_USERNAME;
		delete process.env.NEXT_PUBLIC_LASTFM_USERNAME;
		delete process.env.LASTFM_API_KEY;
		delete process.env.NEXT_PUBLIC_LASTFM_API_KEY;
	});

	afterEach(() => {
		process.env = { ...savedEnv };
		globalThis.fetch = originalFetch;
	});

	it("resolves username/apiKey fallbacks and proxies recent tracks, non-ok status, and network errors", async () => {
		globalThis.fetch = mock.fn(async () =>
			Response.json({ recenttracks: { track: [{ name: "Song" }] } }),
		);

		// Empty API key fallback ("")
		assert.equal(getLastfmUsername(), "noahffiliation");
		assert.equal((await getLastfm()).status, 200);

		// NEXT_PUBLIC_LASTFM_* fallbacks
		process.env.NEXT_PUBLIC_LASTFM_USERNAME = "pub_fm";
		process.env.NEXT_PUBLIC_LASTFM_API_KEY = "pub_fm_key";
		assert.equal(getLastfmUsername(), "pub_fm");
		assert.equal((await getLastfm()).status, 200);

		// Primary LASTFM_* env vars
		process.env.LASTFM_USERNAME = "srv_fm";
		process.env.LASTFM_API_KEY = "fm_key";
		assert.equal(getLastfmUsername(), "srv_fm");
		const okRes = await getLastfm();
		assert.equal(okRes.status, 200);
		assert.deepEqual(await okRes.json(), {
			recenttracks: { track: [{ name: "Song" }] },
			profileUrl: "https://www.last.fm/user/srv_fm",
		});

		globalThis.fetch = mock.fn(
			async () => new Response("Forbidden", { status: 403 }),
		);
		const errRes = await getLastfm();
		assert.equal(errRes.status, 403);

		globalThis.fetch = mock.fn(async () => {
			throw new Error("Network down");
		});
		const netErr = await getLastfm();
		assert.equal(netErr.status, 502);
	});
});
