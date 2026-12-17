import { fetchMalListByStatus, getMalUsername } from "../src/lib/mal-utils.js";
import { jsonError, jsonOk } from "../src/lib/response.js";

export async function GET() {
	const username = getMalUsername();
	try {
		const [completed, planToWatch] = await Promise.all([
			fetchMalListByStatus(username, 2),
			fetchMalListByStatus(username, 6),
		]);

		if (completed !== null && planToWatch !== null) {
			return jsonOk({
				completed: completed.length,
				planToWatch: planToWatch.length,
			});
		}
	} catch {
		// Handled by returning 502 error below
	}

	return jsonError("Failed to fetch MyAnimeList stats", 502);
}
