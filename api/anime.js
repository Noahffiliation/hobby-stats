import { fetchMalListByStatus, getMalUsername } from "../src/lib/mal-utils.js";
import { jsonError, jsonOk } from "../src/lib/response.js";
import { resolveOriginUrl } from "../src/lib/url-utils.js";

const MAL_ORIGIN = "https://myanimelist.net";

function mapBaseAnime(item) {
	const url =
		resolveOriginUrl(item.anime_url, MAL_ORIGIN) ??
		(item.anime_id
			? `${MAL_ORIGIN}/anime/${encodeURIComponent(item.anime_id)}`
			: undefined);
	return {
		id: item.anime_id,
		title: item.anime_title_eng || item.anime_title,
		episodes: item.anime_num_episodes,
		mediaType: item.anime_media_type_string,
		...(url ? { url } : {}),
	};
}

export async function GET() {
	const rawUsername = getMalUsername();
	const username = encodeURIComponent(rawUsername);

	try {
		const [ptwData, compData] = await Promise.all([
			fetchMalListByStatus(rawUsername, 6),
			fetchMalListByStatus(rawUsername, 2),
		]);

		if (ptwData !== null && compData !== null) {
			return jsonOk({
				profileUrl: `${MAL_ORIGIN}/profile/${username}`,
				totalPlanToWatch: ptwData.length,
				totalCompleted: compData.length,
				planToWatch: ptwData.map(mapBaseAnime),
				completed: compData.map((item) => ({
					...mapBaseAnime(item),
					watchedEpisodes: item.num_watched_episodes,
					score: item.score,
				})),
			});
		}
	} catch {
		// Handled by returning 502 error below
	}

	return jsonError("Failed to fetch anime list", 502);
}
