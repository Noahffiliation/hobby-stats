export const DEFAULT_BROWSER_UA =
	"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

export const MAL_PAGE_SIZE = 300;
const MAL_MAX_PAGES = 20;

export function getMalUsername() {
	return (
		process.env.MAL_USERNAME ||
		process.env.NEXT_PUBLIC_MAL_USERNAME ||
		"Noahffiliation"
	);
}

export function parseCountMatch(regex, html) {
	const match = regex.exec(html);
	return match ? Number.parseInt(match[1].replaceAll(",", ""), 10) : undefined;
}

export async function fetchMalListByStatus(
	username,
	status,
	maxPages = MAL_MAX_PAGES,
) {
	const encodedUsername = encodeURIComponent(username);
	const headers = {
		"User-Agent": DEFAULT_BROWSER_UA,
		Accept: "application/json, text/javascript, */*; q=0.01",
	};
	const items = [];

	for (let page = 0; page < maxPages; page++) {
		const offset = page * MAL_PAGE_SIZE;
		const response = await fetch(
			`https://myanimelist.net/animelist/${encodedUsername}/load.json?offset=${offset}&status=${status}`,
			{ method: "GET", headers },
		);

		if (response.status !== 200) {
			return null;
		}

		const data = await response.json();
		if (!Array.isArray(data)) {
			return null;
		}

		items.push(...data);
		if (data.length < MAL_PAGE_SIZE) {
			break;
		}
	}

	return items;
}
