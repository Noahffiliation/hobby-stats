import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { GET as getBackloggd } from "../../api/backloggd.js";
import {
	aggregatePlayedGames,
	extractFulfilledText,
	GET as getGames,
	parseBacklogHtml,
	parseProfileStats,
	parseReviewCard,
	parseReviewsHtml,
} from "../../api/games.js";
import {
	collectBackloggdGamePages,
	CookieJar,
	fetchBackloggdHtml,
	getBackloggdCookie,
	getBackloggdFallbackStats,
	getBackloggdUsername,
	hasNextBackloggdPage,
	parseAnubisChallenge,
	parseSubtitleGamesCount,
	parseWishlistCount,
	resolveBackloggdWishlistCount,
	sharedBackloggdCookieJar,
	solveAnubisPoW,
} from "../../src/lib/backloggd-utils.js";
import { resolveOriginUrl } from "../../src/lib/url-utils.js";

describe("backloggd-utils", () => {
	const savedEnv = { ...process.env };
	const originalFetch = globalThis.fetch;

	beforeEach(() => {
		process.env = { ...savedEnv };
		sharedBackloggdCookieJar.clear();
		delete process.env.BACKLOGGD_USERNAME;
		delete process.env.NEXT_PUBLIC_BACKLOGGD_USERNAME;
		delete process.env.BACKLOGGD_COOKIE;
		delete process.env.NEXT_PUBLIC_BACKLOGGD_COOKIE;
		delete process.env.BACKLOGGD_PLAYED;
		delete process.env.NEXT_PUBLIC_BACKLOGGD_PLAYED;
		delete process.env.BACKLOGGD_BACKLOG;
		delete process.env.NEXT_PUBLIC_BACKLOGGD_BACKLOG;
		delete process.env.BACKLOGGD_WISHLIST;
		delete process.env.NEXT_PUBLIC_BACKLOGGD_WISHLIST;
	});

	afterEach(() => {
		process.env = { ...savedEnv };
		globalThis.fetch = originalFetch;
		sharedBackloggdCookieJar.clear();
	});

	it("manages CookieJar and env helpers", () => {
		const jar = new CookieJar();
		jar.setCookieString();
		jar.setCookieString("=nameless; a=1; b=two; empty=");
		assert.equal(jar.toHeader(), "a=1; b=two");

		jar.setCookies(["c=3; Path=/; HttpOnly", "a=; Max-Age=0"]);
		assert.equal(jar.toHeader(), "b=two; c=3");
		jar.clear();
		assert.equal(jar.toHeader(), "");

		assert.equal(getBackloggdUsername(), "Noahffiliation");
		assert.equal(getBackloggdCookie(), undefined);
		assert.equal(getBackloggdFallbackStats(), null);

		process.env.NEXT_PUBLIC_BACKLOGGD_USERNAME = "pub_bg";
		process.env.NEXT_PUBLIC_BACKLOGGD_COOKIE = "s=pub";
		process.env.NEXT_PUBLIC_BACKLOGGD_PLAYED = "10";
		process.env.NEXT_PUBLIC_BACKLOGGD_BACKLOG = "bad";
		assert.equal(getBackloggdUsername(), "pub_bg");
		assert.equal(getBackloggdCookie(), "s=pub");
		assert.equal(getBackloggdFallbackStats(), null);

		process.env.BACKLOGGD_PLAYED = "120";
		process.env.BACKLOGGD_BACKLOG = "80";
		assert.deepEqual(getBackloggdFallbackStats(), { played: 120, backlog: 80 });

		process.env.NEXT_PUBLIC_BACKLOGGD_WISHLIST = "bad";
		assert.deepEqual(getBackloggdFallbackStats(), { played: 120, backlog: 80 });

		process.env.NEXT_PUBLIC_BACKLOGGD_WISHLIST = "15";
		assert.deepEqual(getBackloggdFallbackStats(), {
			played: 120,
			backlog: 80,
			wishlist: 15,
		});

		process.env.BACKLOGGD_WISHLIST = "25";
		assert.deepEqual(getBackloggdFallbackStats(), {
			played: 120,
			backlog: 80,
			wishlist: 25,
		});
	});

	it("parses subtitle counts, wishlist counts, and pagination across Backloggd HTML variants", async () => {
		assert.equal(parseSubtitleGamesCount(null), undefined);
		assert.equal(
			parseSubtitleGamesCount("Making sure you&#39;re not a bot!"),
			undefined,
		);
		assert.equal(
			parseSubtitleGamesCount(
				'<p class="other">No match</p><p class="subtitle-text">No numbers here</p>',
			),
			undefined,
		);
		assert.equal(
			parseSubtitleGamesCount(
				'<div>unclassed</div><p class="subtitle-text">Unclosed 99 games',
			),
			undefined,
		);
		assert.equal(
			parseSubtitleGamesCount(
				`<div class="subtitle-text">${"a".repeat(520)} 10 games</div>`,
			),
			undefined,
		);
		assert.equal(
			parseSubtitleGamesCount(
				"<div class='col subtitle-text'><p><span>306</span> Games</p></div>",
			),
			306,
		);
		assert.equal(
			parseSubtitleGamesCount('<div class="other">Showing 306 games</div>'),
			306,
		);
		assert.equal(
			parseSubtitleGamesCount(
				'<p class="subtitle-text">Noahffiliation</p><p class="mt-2 subtitle-text">Showing 94 games</p>',
			),
			94,
		);
		assert.equal(
			parseSubtitleGamesCount('<p class="subtitle-text">1,234 Games</p>'),
			1234,
		);
		assert.equal(
			parseSubtitleGamesCount('<p class="subtitle-text">Showing 1 game</p>'),
			1,
		);
		assert.equal(
			parseSubtitleGamesCount('<p class="subtitle-text">0 games</p>'),
			0,
		);

		assert.equal(
			parseWishlistCount(
				'<a href="/u/Noahffiliation/games/wishlist/"><h4>18</h4></a>',
				'<p class="subtitle-text">Showing 99 games</p>',
			),
			18,
		);
		assert.equal(
			parseWishlistCount(
				'<a href="/u/Noahffiliation/games/played/"><h4>100</h4></a>',
				'<p class="subtitle-text">Showing 42 games</p>',
			),
			42,
		);
		assert.equal(
			parseWishlistCount(
				null,
				'<div class="card game-cover"><img alt="Hades II"></div><div class="card game-cover"><img alt="Silksong"></div>',
			),
			2,
		);
		assert.equal(parseWishlistCount(null, "<html>empty wishlist</html>"), 0);
		assert.equal(parseWishlistCount(null, null), undefined);
		assert.equal(
			parseWishlistCount(null, "Making sure you&#39;re not a bot!"),
			undefined,
		);

		assert.equal(
			await resolveBackloggdWishlistCount(
				"https://backloggd.com/u/Noahffiliation/games/wishlist/",
				'<a href="/u/Noahffiliation/games/wishlist/"><h4>18</h4></a>',
				null,
			),
			18,
		);
		assert.equal(
			await resolveBackloggdWishlistCount(
				"https://backloggd.com/u/Noahffiliation/games/wishlist/",
				null,
				"Making sure you&#39;re not a bot!",
			),
			undefined,
		);
		assert.equal(
			await resolveBackloggdWishlistCount(
				"https://backloggd.com/u/Noahffiliation/games/wishlist/",
				null,
				'<p class="subtitle-text">Showing 306 games</p>',
			),
			306,
		);

		assert.equal(
			hasNextBackloggdPage('<a href="/u/test/wishlist?page=2">2</a>', 2),
			true,
		);
		assert.equal(
			hasNextBackloggdPage(
				'<turbo-frame id="games_pagination" src="?format=turbo_stream&amp;page=2"></turbo-frame>',
				2,
			),
			true,
		);
		assert.equal(
			hasNextBackloggdPage('<a href="/u/test/wishlist?page=20">20</a>', 2),
			false,
		);
		assert.equal(hasNextBackloggdPage("<html>single page</html>", 2), false);

		// Multi-page collection: stops when next page returns null
		globalThis.fetch = mock.fn(async (url) => {
			if (url.endsWith("?page=2")) {
				return new Response(
					'<div class="card game-cover"><img alt="Game Two"></div><a href="?page=3">3</a>',
					{ status: 200 },
				);
			}
			if (url.endsWith("?page=3")) {
				return new Response("err", { status: 500 });
			}
			return new Response(
				'<div class="card game-cover"><img alt="Game One"></div><a href="?page=2">2</a>',
				{ status: 200 },
			);
		});
		const partialPages = await collectBackloggdGamePages(
			"https://backloggd.com/u/test/wishlist",
		);
		assert.equal(partialPages.items.length, 2);

		// Stops when page repeats existing titles (no new unique games)
		globalThis.fetch = mock.fn(
			async () =>
				new Response(
					'<div class="card game-cover"><img alt="Repeated"></div><a href="?page=2">2</a><a href="?page=3">3</a>',
					{ status: 200 },
				),
		);
		const dedupedPages = await collectBackloggdGamePages(
			"https://backloggd.com/u/test/wishlist",
		);
		assert.deepEqual(dedupedPages.items, [{ title: "Repeated" }]);

		// Respects maxPages cap
		globalThis.fetch = mock.fn(
			async () =>
				new Response(
					'<div class="card game-cover"><img alt="Cap Game"></div><a href="?page=2">2</a>',
					{ status: 200 },
				),
		);
		const cappedPages = await collectBackloggdGamePages(
			"https://backloggd.com/u/test/wishlist",
			1,
		);
		assert.deepEqual(cappedPages.items, [{ title: "Cap Game" }]);
	});

	it("solves and parses Anubis PoW challenges", () => {
		assert.equal(solveAnubisPoW("seed", 7), null);
		assert.equal(solveAnubisPoW("seed", 4, 0), null);

		const evenSol = solveAnubisPoW("test-seed", 2);
		assert.ok(evenSol);
		assert.ok(evenSol.hash.startsWith("00"));

		const oddSol = solveAnubisPoW("test-seed", 1);
		assert.ok(oddSol);
		assert.ok(oddSol.hash.startsWith("0"));

		assert.equal(parseAnubisChallenge("<html>no challenge</html>"), null);
		assert.equal(
			parseAnubisChallenge(
				'<script id="anubis_challenge" type="application/json">{bad json</script>',
			),
			null,
		);
		assert.equal(
			parseAnubisChallenge(
				'<script id="anubis_challenge" type="application/json">null</script>',
			),
			null,
		);
		assert.equal(
			parseAnubisChallenge(
				'<script id="anubis_challenge" type="application/json">{"rules":{"algorithm":"slow","difficulty":1}}</script>',
			),
			null,
		);
		assert.equal(
			parseAnubisChallenge(
				'<script id="anubis_challenge" type="application/json">{"rules":{"algorithm":"fast","difficulty":1},"challenge":{}}</script>',
			),
			null,
		);

		const validChallenge = parseAnubisChallenge(
			'<script id="anubis_challenge" type="application/json">{"rules":{"algorithm":"fast","difficulty":1},"challenge":{"id":"cid","randomData":"abc"}}</script>',
		);
		assert.deepEqual(validChallenge, {
			id: "cid",
			randomData: "abc",
			difficulty: 1,
		});
	});

	it("fetches Backloggd HTML directly and solves Anubis bot challenge across edge cases", async () => {
		process.env.BACKLOGGD_COOKIE = "init=1";
		const challengeHtml =
			'Making sure you&#39;re not a bot! <script id="anubis_challenge" type="application/json">{"rules":{"algorithm":"fast","difficulty":1},"challenge":{"id":"c1","randomData":"seed"}}</script>';

		let step = 0;
		globalThis.fetch = mock.fn(async () => {
			step++;
			if (step === 1) {
				return new Response(challengeHtml, { status: 200 });
			}
			if (step === 2) {
				return new Response("", {
					status: 302,
					headers: { "set-cookie": "anubis=ok; Path=/" },
				});
			}
			return new Response("<html>profile ok</html>", { status: 200 });
		});

		const solvedHtml = await fetchBackloggdHtml(
			"https://backloggd.com/u/test/",
		);
		assert.equal(solvedHtml, "<html>profile ok</html>");

		// Response without getSetCookie function on headers
		globalThis.fetch = mock.fn(async () => ({
			ok: true,
			headers: {},
			text: async () => "<html>bare response</html>",
		}));
		assert.equal(
			await fetchBackloggdHtml("https://backloggd.com/u/bare/"),
			"<html>bare response</html>",
		);

		// Bot text without valid challenge script -> null
		globalThis.fetch = mock.fn(
			async () =>
				new Response("Making sure you&#39;re not a bot!", { status: 200 }),
		);
		assert.equal(await fetchBackloggdHtml("https://backloggd.com/u/x/"), null);

		// Challenge with excessive difficulty -> solveAnubisPoW returns null
		const hardChallengeHtml =
			'Making sure you&#39;re not a bot! <script id="anubis_challenge" type="application/json">{"rules":{"algorithm":"fast","difficulty":9},"challenge":{"id":"c9","randomData":"seed"}}</script>';
		globalThis.fetch = mock.fn(
			async () => new Response(hardChallengeHtml, { status: 200 }),
		);
		assert.equal(await fetchBackloggdHtml("https://backloggd.com/u/x/"), null);

		// Final response non-ok after passing challenge
		step = 0;
		globalThis.fetch = mock.fn(async () => {
			step++;
			if (step === 1) return new Response(challengeHtml, { status: 200 });
			if (step === 2) return new Response("", { status: 302 });
			return new Response("Server error", { status: 500 });
		});
		assert.equal(await fetchBackloggdHtml("https://backloggd.com/u/x/"), null);

		// Non-ok response without challenge
		globalThis.fetch = mock.fn(
			async () => new Response("Not found", { status: 404 }),
		);
		assert.equal(await fetchBackloggdHtml("https://backloggd.com/u/x/"), null);

		// Still blocked after passing challenge
		step = 0;
		globalThis.fetch = mock.fn(async () => {
			step++;
			if (step === 1) return new Response(challengeHtml, { status: 200 });
			if (step === 2) return new Response("", { status: 302 });
			return new Response("Making sure you&#39;re not a bot!", { status: 200 });
		});
		assert.equal(await fetchBackloggdHtml("https://backloggd.com/u/x/"), null);

		// Network throw
		globalThis.fetch = mock.fn(async () => {
			throw new Error("Connection reset");
		});
		assert.equal(await fetchBackloggdHtml("https://backloggd.com/u/x/"), null);

		// Concurrent Anubis challenges share one PoW solve and retry followers with the new cookie
		delete process.env.BACKLOGGD_COOKIE;
		sharedBackloggdCookieJar.clear();
		let passCalls = 0;
		globalThis.fetch = mock.fn(async (url, init) => {
			if (url.includes("pass-challenge")) {
				passCalls++;
				await new Promise((r) => setTimeout(r, 15));
				return new Response("", {
					status: 302,
					headers: { "set-cookie": "anubis=shared_ok; Path=/" },
				});
			}
			if (init?.headers?.Cookie?.includes("anubis=shared_ok")) {
				return new Response(`<html>ok:${url}</html>`, { status: 200 });
			}
			return new Response(challengeHtml, { status: 200 });
		});
		const [firstConcurrent, secondConcurrent] = await Promise.all([
			fetchBackloggdHtml("https://backloggd.com/u/test/"),
			fetchBackloggdHtml("https://backloggd.com/u/test/games/wishlist/"),
		]);
		assert.equal(passCalls, 1);
		assert.equal(
			firstConcurrent,
			"<html>ok:https://backloggd.com/u/test/</html>",
		);
		assert.equal(
			secondConcurrent,
			"<html>ok:https://backloggd.com/u/test/games/wishlist/</html>",
		);

		// Concurrent follower retry failure branches (non-ok without cookie & still bot-blocked)
		sharedBackloggdCookieJar.clear();
		let followerHits = 0;
		globalThis.fetch = mock.fn(async (url) => {
			if (url.includes("pass-challenge")) {
				await new Promise((r) => setTimeout(r, 15));
				return new Response("", { status: 302 });
			}
			if (url.includes("follower-500")) {
				followerHits++;
				return followerHits === 1
					? new Response(challengeHtml, { status: 200 })
					: new Response("err", { status: 500 });
			}
			if (url.includes("follower-bot")) {
				return new Response(challengeHtml, { status: 200 });
			}
			return new Response(challengeHtml, { status: 200 });
		});
		const [, followerErr, followerBot] = await Promise.all([
			fetchBackloggdHtml("https://backloggd.com/u/test/"),
			fetchBackloggdHtml("https://backloggd.com/u/test/follower-500"),
			fetchBackloggdHtml("https://backloggd.com/u/test/follower-bot"),
		]);
		assert.equal(followerErr, null);
		assert.equal(followerBot, null);
	});
});

describe("api/backloggd and api/games", () => {
	const savedEnv = { ...process.env };
	const originalFetch = globalThis.fetch;

	beforeEach(() => {
		process.env = { ...savedEnv };
		sharedBackloggdCookieJar.clear();
		delete process.env.BACKLOGGD_PLAYED;
		delete process.env.BACKLOGGD_BACKLOG;
		delete process.env.BACKLOGGD_WISHLIST;
		delete process.env.NEXT_PUBLIC_BACKLOGGD_PLAYED;
		delete process.env.NEXT_PUBLIC_BACKLOGGD_BACKLOG;
		delete process.env.NEXT_PUBLIC_BACKLOGGD_WISHLIST;
	});

	afterEach(() => {
		process.env = { ...savedEnv };
		globalThis.fetch = originalFetch;
	});

	const sampleProfile = `
		<a href="/u/Noahffiliation/games/played/type:played/"><h4>1,234</h4></a>
		<a href="/u/Noahffiliation/games/backlog/"><h4>56</h4></a>
	`;

	const sampleWishlistPage = `
		<p class="subtitle-text">Showing 42 games</p>
		<div class="card game-cover">
			<a class="cover-link" href="/games/hades-ii/"></a>
			<img src="h2.jpg" alt="Hades II">
		</div>
	`;

	it("handles /api/backloggd scraped stats, wishlist counts, env fallback, and 502 error", async () => {
		globalThis.fetch = mock.fn(async (url) => {
			if (url.endsWith("/games/wishlist/")) {
				return new Response(sampleWishlistPage, { status: 200 });
			}
			return new Response(sampleProfile, { status: 200 });
		});
		const okRes = await getBackloggd();
		assert.equal(okRes.status, 200);
		assert.deepEqual(await okRes.json(), {
			played: 1234,
			backlog: 56,
			wishlist: 42,
		});

		// Multi-page wishlist fallback when .subtitle-text is absent
		globalThis.fetch = mock.fn(async (url) => {
			if (url.endsWith("/games/wishlist/")) {
				return new Response(
					'<div class="card game-cover"><img alt="Wish 1"></div><a href="?page=2">2</a>',
					{ status: 200 },
				);
			}
			if (url.endsWith("/games/wishlist/?page=2")) {
				return new Response(
					'<div class="card game-cover"><img alt="Wish 2"></div>',
					{ status: 200 },
				);
			}
			return new Response(sampleProfile, { status: 200 });
		});
		assert.deepEqual(await (await getBackloggd()).json(), {
			played: 1234,
			backlog: 56,
			wishlist: 2,
		});

		// Profile succeeds, wishlist fetch fails -> uses fallback wishlist when set, else 0
		process.env.BACKLOGGD_PLAYED = "77";
		process.env.BACKLOGGD_BACKLOG = "33";
		process.env.BACKLOGGD_WISHLIST = "12";
		globalThis.fetch = mock.fn(async (url) => {
			if (url.endsWith("/games/wishlist/")) {
				return new Response("down", { status: 500 });
			}
			return new Response(sampleProfile, { status: 200 });
		});
		assert.deepEqual(await (await getBackloggd()).json(), {
			played: 1234,
			backlog: 56,
			wishlist: 12,
		});

		delete process.env.BACKLOGGD_PLAYED;
		delete process.env.BACKLOGGD_BACKLOG;
		delete process.env.BACKLOGGD_WISHLIST;
		assert.deepEqual(await (await getBackloggd()).json(), {
			played: 1234,
			backlog: 56,
			wishlist: 0,
		});

		// 200 HTML without matching counters
		globalThis.fetch = mock.fn(
			async () => new Response("<html>no counters</html>", { status: 200 }),
		);
		assert.equal((await getBackloggd()).status, 502);

		globalThis.fetch = mock.fn(
			async () => new Response("empty", { status: 500 }),
		);
		const failRes = await getBackloggd();
		assert.equal(failRes.status, 502);

		process.env.BACKLOGGD_PLAYED = "77";
		process.env.BACKLOGGD_BACKLOG = "33";
		const fbRes = await getBackloggd();
		assert.equal(fbRes.status, 200);
		assert.deepEqual(await fbRes.json(), {
			played: 77,
			backlog: 33,
			wishlist: 0,
		});

		process.env.BACKLOGGD_WISHLIST = "11";
		const fbWishlistRes = await getBackloggd();
		assert.equal(fbWishlistRes.status, 200);
		assert.deepEqual(await fbWishlistRes.json(), {
			played: 77,
			backlog: 33,
			wishlist: 11,
		});
	});

	it("parses games backlog, review cards, deduplication, and /api/games endpoint", async () => {
		assert.equal(resolveOriginUrl(null, "https://backloggd.com"), undefined);
		assert.equal(
			resolveOriginUrl("/games/elden-ring/", "https://backloggd.com"),
			"https://backloggd.com/games/elden-ring/",
		);
		assert.equal(
			resolveOriginUrl("https://evil.example/x", "https://backloggd.com"),
			undefined,
		);
		assert.equal(
			resolveOriginUrl("http://[::1", "https://backloggd.com"),
			undefined,
		);

		assert.deepEqual(parseProfileStats(sampleProfile), {
			totalPlayed: 1234,
			totalBacklog: 56,
			totalWishlist: undefined,
		});
		assert.deepEqual(
			parseProfileStats(
				`${sampleProfile}<a href="/u/Noahffiliation/games/wishlist/"><h4>19</h4></a>`,
			),
			{
				totalPlayed: 1234,
				totalBacklog: 56,
				totalWishlist: 19,
			},
		);
		assert.deepEqual(parseBacklogHtml(null), []);
		assert.deepEqual(parseBacklogHtml("Making sure you&#39;re not a bot!"), []);
		assert.deepEqual(parseReviewsHtml("Making sure you&#39;re not a bot!"), []);
		assert.equal(parseReviewCard("<div>no img</div>"), null);

		const backlogHtml = `
			<div class="card game-cover"><div>missing image</div></div>
			<div class="card game-cover">
				<a class="cover-link" href="/games/baldurs-gate-3/"></a>
				<img src="a.jpg" alt="Baldur&#39;s Gate 3">
			</div>
			<div class="card game-cover"><img src="a.jpg" alt="Baldur&#39;s Gate 3"></div>
			<a href="/games/hades/"><div class="card game-cover"><img src="b.jpg" alt="Hades &amp; More"></div></a>
			<div class="card game-cover"><img src="c.jpg" alt="Plain Game"><a href="/games/lib/popular">Lib</a></div>
		`;
		assert.deepEqual(parseBacklogHtml(backlogHtml), [
			{
				title: "Baldur's Gate 3",
				url: "https://backloggd.com/games/baldurs-gate-3/",
			},
			{
				title: "Hades & More",
				url: "https://backloggd.com/games/hades/",
			},
			{ title: "Plain Game" },
		]);

		const reviewsHtml = `
			<div class="review-card">
				<a href="/games/elden-ring/"><img alt="Elden Ring"></a>
				<p class="mb-0 play-type completed">Completed</p>
				<div class="review-platform"><p class="mb-0">PC</p></div>
				<time>Oct 10, 2026</time>
			</div>
			<div class="review-card">
				<img alt="Unlinked Game">
			</div>
			<div class="review-card">
				<div>no title card</div>
			</div>
			<div class="review-card">
				<img alt="Elden Ring">
			</div>
		`;
		assert.deepEqual(aggregatePlayedGames([reviewsHtml, reviewsHtml]), [
			{
				title: "Elden Ring",
				url: "https://backloggd.com/games/elden-ring/",
				status: "Completed",
				platform: "PC",
				date: "Oct 10, 2026",
			},
			{
				title: "Unlinked Game",
				status: undefined,
				platform: undefined,
				date: undefined,
			},
		]);

		assert.equal(
			await extractFulfilledText({
				status: "fulfilled",
				value: new Response("hello", { status: 200 }),
			}),
			"hello",
		);
		assert.equal(
			await extractFulfilledText({
				status: "fulfilled",
				value: new Response("err", { status: 500 }),
			}),
			null,
		);
		assert.equal(
			await extractFulfilledText({ status: "rejected", reason: "err" }),
			null,
		);

		const wishlistPage1Html = `
			<p class="subtitle-text">Showing 2 games</p>
			<div class="card game-cover">
				<a class="cover-link" href="/games/hades-ii/"></a>
				<img src="h2.jpg" alt="Hades II">
			</div>
			<nav class="pagy nav"><a href="/u/Noahffiliation/wishlist?page=2" aria-label="Next">Next</a></nav>
		`;
		const wishlistPage2Html = `
			<div class="card game-cover">
				<a class="cover-link" href="/games/hollow-knight-silksong/"></a>
				<img src="ss.jpg" alt="Hollow Knight: Silksong">
			</div>
		`;

		process.env.BACKLOGGD_PLAYED = "99";
		process.env.BACKLOGGD_BACKLOG = "44";
		process.env.BACKLOGGD_WISHLIST = "15";
		globalThis.fetch = mock.fn(async (url) => {
			if (url.endsWith("/games/backlog/")) {
				return new Response(backlogHtml, { status: 200 });
			}
			if (url.endsWith("/games/wishlist/")) {
				return new Response(wishlistPage1Html, { status: 200 });
			}
			if (url.endsWith("/games/wishlist/?page=2")) {
				return new Response(wishlistPage2Html, { status: 200 });
			}
			if (url.includes("/reviews")) {
				return new Response(reviewsHtml, { status: 200 });
			}
			return new Response("no counts", { status: 200 });
		});

		const gamesRes = await getGames();
		assert.equal(gamesRes.status, 200);
		const gamesJson = await gamesRes.json();
		assert.equal(
			gamesJson.profileUrl,
			"https://backloggd.com/u/Noahffiliation/",
		);
		assert.equal(gamesJson.totalPlayed, 99);
		assert.equal(gamesJson.totalBacklog, 44);
		assert.equal(gamesJson.totalWishlist, 2);
		assert.equal(gamesJson.backlog.length, 3);
		assert.equal(gamesJson.played.length, 2);
		assert.deepEqual(gamesJson.wishlist, [
			{
				title: "Hades II",
				url: "https://backloggd.com/games/hades-ii/",
			},
			{
				title: "Hollow Knight: Silksong",
				url: "https://backloggd.com/games/hollow-knight-silksong/",
			},
		]);

		// Upstream 500 -> null profileHtml & empty lists with fallback totals
		globalThis.fetch = mock.fn(
			async () => new Response("down", { status: 500 }),
		);
		const fallbackGamesRes = await getGames();
		assert.deepEqual(await fallbackGamesRes.json(), {
			profileUrl: "https://backloggd.com/u/Noahffiliation/",
			totalBacklog: 44,
			totalPlayed: 99,
			totalWishlist: 15,
			backlog: [],
			played: [],
			wishlist: [],
		});

		// Upstream 500 without fallback
		delete process.env.BACKLOGGD_PLAYED;
		delete process.env.BACKLOGGD_BACKLOG;
		delete process.env.BACKLOGGD_WISHLIST;
		const emptyGamesRes = await getGames();
		assert.deepEqual(await emptyGamesRes.json(), {
			profileUrl: "https://backloggd.com/u/Noahffiliation/",
			backlog: [],
			played: [],
			wishlist: [],
		});
	});
});
