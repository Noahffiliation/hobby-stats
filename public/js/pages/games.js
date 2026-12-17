import * as defaultApi from "../api.js";
import {
	bootPage,
	createBadge,
	createMediaItem,
	createMediaTitle,
	createTimestamp,
	createTitleRow,
	runCollectionPage,
} from "../components.js";

function renderGameCard(doc, item) {
	return createMediaItem(
		doc,
		false,
		createMediaTitle(doc, item.title, item.url),
		item.platform ? createBadge(doc, item.platform) : null,
	);
}

export async function initGamesPage(
	doc = globalThis.document,
	api = defaultApi,
) {
	await runCollectionPage(doc, {
		tablistId: "games-tabs",
		loadingMessage: "Loading games...",
		errorMessage: "Unable to load games data. Please try again later.",
		fetchData: () => api.getGamesList(),
		tabs: [
			{
				panelId: "panel-backlog",
				key: "backlog",
				totalKey: "totalBacklog",
				emptyMessage: "No backlog games found.",
				renderItem: renderGameCard,
			},
			{
				panelId: "panel-played",
				key: "played",
				totalKey: "totalPlayed",
				emptyMessage: "No played games found.",
				renderItem: (d, item) =>
					createMediaItem(
						d,
						true,
						createTitleRow(
							d,
							item.title,
							item.url,
							item.status ? createBadge(d, item.status, "emerald") : null,
							item.platform ? createBadge(d, item.platform) : null,
						),
						item.date ? createTimestamp(d, item.date) : null,
					),
			},
			{
				panelId: "panel-wishlist",
				key: "wishlist",
				totalKey: "totalWishlist",
				emptyMessage: "No wishlist games found.",
				renderItem: renderGameCard,
			},
		],
	});
}

await bootPage("games", initGamesPage);
