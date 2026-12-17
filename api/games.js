import {
	BACKLOG_REGEX,
	BACKLOGGD_ORIGIN,
	cleanBackloggdGameTitle,
	collectBackloggdGamePages,
	extractBackloggdGameUrl,
	fetchBackloggdHtml,
	getBackloggdFallbackStats,
	getBackloggdUsername,
	isBotChallengeHtml,
	parseBackloggdGameList,
	parseSubtitleGamesCount,
	PLAYED_REGEX,
	pushUniqueGameByTitle,
	WISHLIST_REGEX,
} from "../src/lib/backloggd-utils.js";
import { parseCountMatch } from "../src/lib/mal-utils.js";
import { jsonOk } from "../src/lib/response.js";

export function parseProfileStats(html) {
	return {
		totalPlayed: parseCountMatch(PLAYED_REGEX, html),
		totalBacklog: parseCountMatch(BACKLOG_REGEX, html),
		totalWishlist: parseCountMatch(WISHLIST_REGEX, html),
	};
}

export function parseBacklogHtml(html) {
	return parseBackloggdGameList(html);
}

export function parseReviewCard(sec) {
	const titleMatch = /<img[^>]*alt="([^"]+)"/i.exec(sec);
	if (!titleMatch) return null;

	const url = extractBackloggdGameUrl(sec);
	const statusMatch = /<p class="mb-0 play-type [^"]*">([^<]+)<\/p>/i.exec(sec);
	const platformMatch =
		/class="[^"]*review-platform"[^>]*><p class="mb-0">([^<]+)<\/p>/i.exec(sec);
	const dateMatch = /<time[^>]*>([^<]+)<\/time>/i.exec(sec);

	return {
		title: cleanBackloggdGameTitle(titleMatch[1]),
		...(url ? { url } : {}),
		status: statusMatch ? statusMatch[1].trim() : undefined,
		platform: platformMatch ? platformMatch[1].trim() : undefined,
		date: dateMatch ? dateMatch[1].trim() : undefined,
	};
}

export function parseReviewsHtml(html) {
	if (isBotChallengeHtml(html)) {
		return [];
	}

	const played = [];
	const seen = new Set();
	const sections = html.split("review-card");
	for (let i = 1; i < sections.length; i++) {
		pushUniqueGameByTitle(played, seen, parseReviewCard(sections[i]));
	}
	return played;
}

export function aggregatePlayedGames(reviewsHtmls) {
	const played = [];
	const seen = new Set();
	for (const html of reviewsHtmls) {
		for (const item of parseReviewsHtml(html)) {
			pushUniqueGameByTitle(played, seen, item);
		}
	}
	return played;
}

export async function extractFulfilledText(res) {
	if (res.status === "fulfilled" && res.value.ok) {
		return res.value.text();
	}
	return null;
}

export async function GET() {
	const username = encodeURIComponent(getBackloggdUsername());

	const [
		profileHtml,
		backlogResult,
		wishlistResult,
		reviewsHtml1,
		reviewsHtml2,
	] = await Promise.all([
		fetchBackloggdHtml(`${BACKLOGGD_ORIGIN}/u/${username}/`),
		collectBackloggdGamePages(
			`${BACKLOGGD_ORIGIN}/u/${username}/games/backlog/`,
		),
		collectBackloggdGamePages(
			`${BACKLOGGD_ORIGIN}/u/${username}/games/wishlist/`,
		),
		fetchBackloggdHtml(`${BACKLOGGD_ORIGIN}/u/${username}/reviews/`),
		fetchBackloggdHtml(`${BACKLOGGD_ORIGIN}/u/${username}/reviews?page=2`),
	]);

	const stats = profileHtml ? parseProfileStats(profileHtml) : {};
	stats.totalBacklog ??= parseSubtitleGamesCount(backlogResult.firstHtml);
	stats.totalWishlist ??= parseSubtitleGamesCount(wishlistResult.firstHtml);

	const fallback = getBackloggdFallbackStats();
	if (fallback) {
		stats.totalBacklog ??= fallback.backlog;
		stats.totalPlayed ??= fallback.played;
		stats.totalWishlist ??= fallback.wishlist;
	}

	const validReviewsHtmls = [reviewsHtml1, reviewsHtml2].filter(
		(html) => html !== null,
	);
	const played = aggregatePlayedGames(validReviewsHtmls);

	return jsonOk({
		profileUrl: `${BACKLOGGD_ORIGIN}/u/${username}/`,
		totalBacklog: stats.totalBacklog,
		totalPlayed: stats.totalPlayed,
		totalWishlist: stats.totalWishlist,
		backlog: backlogResult.items,
		played,
		wishlist: wishlistResult.items,
	});
}
