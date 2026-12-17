import {
	BACKLOG_REGEX,
	BACKLOGGD_ORIGIN,
	fetchBackloggdHtml,
	getBackloggdFallbackStats,
	getBackloggdUsername,
	PLAYED_REGEX,
	resolveBackloggdWishlistCount,
} from "../src/lib/backloggd-utils.js";
import { parseCountMatch } from "../src/lib/mal-utils.js";
import { jsonError, jsonOk } from "../src/lib/response.js";

export async function GET() {
	const username = encodeURIComponent(getBackloggdUsername());
	const wishlistUrl = `${BACKLOGGD_ORIGIN}/u/${username}/games/wishlist/`;
	const [profileHtml, wishlistHtml] = await Promise.all([
		fetchBackloggdHtml(`${BACKLOGGD_ORIGIN}/u/${username}/`),
		fetchBackloggdHtml(wishlistUrl),
	]);

	const fallback = getBackloggdFallbackStats();
	const scrapedWishlist = await resolveBackloggdWishlistCount(
		wishlistUrl,
		profileHtml,
		wishlistHtml,
	);

	if (profileHtml) {
		const played = parseCountMatch(PLAYED_REGEX, profileHtml);
		const backlog = parseCountMatch(BACKLOG_REGEX, profileHtml);

		if (played !== undefined && backlog !== undefined) {
			return jsonOk({
				played,
				backlog,
				wishlist: scrapedWishlist ?? fallback?.wishlist ?? 0,
			});
		}
	}

	if (fallback) {
		return jsonOk({
			played: fallback.played,
			backlog: fallback.backlog,
			wishlist: scrapedWishlist ?? fallback.wishlist ?? 0,
		});
	}

	return jsonError("Failed to fetch Backloggd stats", 502);
}
