import crypto from "node:crypto";
import { DEFAULT_BROWSER_UA, parseCountMatch } from "./mal-utils.js";
import { resolveOriginUrl } from "./url-utils.js";

export const BACKLOGGD_ORIGIN = "https://backloggd.com";
const BOT_CHALLENGE_TEXT = "Making sure you&#39;re not a bot!";
const OPEN_TAG_REGEX = /<([a-z][a-z0-9]*)\b([^<>]*)>/gi;
const CLASS_ATTR_REGEX = /\bclass=(?:"([^"]+)"|'([^']+)')/i;
const GAMES_COUNT_REGEX = /\b(\d[\d,]*)\s+games?\b/i;
const SHOWING_GAMES_REGEX = /\bshowing\s+(\d[\d,]*)\s+games?\b/i;
const PAGE_PARAM_REGEX = /(?:[?&]|&amp;)page=(\d+)\b/gi;
const DEFAULT_MAX_GAME_PAGES = 15;

export function getBackloggdUsername() {
	return (
		process.env.BACKLOGGD_USERNAME ||
		process.env.NEXT_PUBLIC_BACKLOGGD_USERNAME ||
		"Noahffiliation"
	);
}

export function getBackloggdCookie() {
	return (
		process.env.BACKLOGGD_COOKIE || process.env.NEXT_PUBLIC_BACKLOGGD_COOKIE
	);
}

function parseOptionalInt(value) {
	if (value === undefined) {
		return undefined;
	}
	const parsed = Number.parseInt(value, 10);
	return Number.isNaN(parsed) ? undefined : parsed;
}

export function getBackloggdFallbackStats() {
	const played = parseOptionalInt(
		process.env.BACKLOGGD_PLAYED ?? process.env.NEXT_PUBLIC_BACKLOGGD_PLAYED,
	);
	const backlog = parseOptionalInt(
		process.env.BACKLOGGD_BACKLOG ?? process.env.NEXT_PUBLIC_BACKLOGGD_BACKLOG,
	);

	if (played !== undefined && backlog !== undefined) {
		const wishlist = parseOptionalInt(
			process.env.BACKLOGGD_WISHLIST ??
				process.env.NEXT_PUBLIC_BACKLOGGD_WISHLIST,
		);
		return {
			played,
			backlog,
			...(wishlist !== undefined ? { wishlist } : {}),
		};
	}
	return null;
}

export const PLAYED_REGEX =
	/href="\/u\/[^/]+(?:\/games)?\/played\/[^"]*"[^>]*>\s*<h\d+>\s*([0-9,]+)\s*<\/h\d+>/i;
export const BACKLOG_REGEX =
	/href="\/u\/[^/]+(?:\/games)?\/backlog\/[^"]*"[^>]*>\s*<h\d+>\s*([0-9,]+)\s*<\/h\d+>/i;
export const WISHLIST_REGEX =
	/href="\/u\/[^/]+(?:\/games)?\/wishlist(?:\/[^"]*)?"[^>]*>\s*<h\d+>\s*([0-9,]+)\s*<\/h\d+>/i;
export const ANUBIS_CHALLENGE_REGEX =
	/<script id="anubis_challenge" type="application\/json">([\s\S]*?)<\/script>/;

export function isBotChallengeHtml(html) {
	return Boolean(html?.includes(BOT_CHALLENGE_TEXT));
}

export function cleanBackloggdGameTitle(raw) {
	return raw
		.replaceAll("&#39;", "'")
		.replaceAll("&quot;", '"')
		.replaceAll("&amp;", "&")
		.trim();
}

export function extractBackloggdGameUrl(section, previousSection = "") {
	const withoutTrailingOpenAnchor = section.replace(/<a\b[^>]*>\s*$/i, "");
	const innerMatch = /href="(\/games\/[^/"]+\/?)"/i.exec(
		withoutTrailingOpenAnchor,
	);
	if (innerMatch) {
		return resolveOriginUrl(innerMatch[1], BACKLOGGD_ORIGIN);
	}
	const outerMatch = /<a\b[^>]*href="(\/games\/[^/"]+\/?)"[^>]*>\s*$/i.exec(
		previousSection,
	);
	return outerMatch
		? resolveOriginUrl(outerMatch[1], BACKLOGGD_ORIGIN)
		: undefined;
}

export function pushUniqueGameByTitle(list, seen, item) {
	if (item?.title && !seen.has(item.title)) {
		seen.add(item.title);
		list.push(item);
	}
}

export function parseBackloggdGameList(html) {
	if (!html || isBotChallengeHtml(html)) {
		return [];
	}

	const games = [];
	const seen = new Set();
	const sections = html.split(/<div class="[^"]*game-cover[^"]*"[^>]*>/i);
	for (let i = 1; i < sections.length; i++) {
		const titleMatch = /<img[^>]*alt="([^"]+)"/i.exec(sections[i]);
		if (!titleMatch) continue;
		const url = extractBackloggdGameUrl(sections[i], sections[i - 1]);
		pushUniqueGameByTitle(games, seen, {
			title: cleanBackloggdGameTitle(titleMatch[1]),
			...(url ? { url } : {}),
		});
	}
	return games;
}

function stripTags(snippet) {
	let out = "";
	let inTag = false;
	for (const ch of snippet) {
		if (ch === "<") {
			inTag = true;
			out += " ";
		} else if (ch === ">") {
			inTag = false;
		} else if (!inTag) {
			out += ch;
		}
	}
	return out;
}

function extractSubtitleElementText(html, lowerHtml, match) {
	const tagName = match[1].toLowerCase();
	const start = match.index + match[0].length;
	const closeIndex = lowerHtml.indexOf(`</${tagName}>`, start);
	if (closeIndex === -1 || closeIndex - start > 500) {
		return null;
	}
	return stripTags(html.slice(start, closeIndex));
}

export function parseSubtitleGamesCount(html) {
	if (!html || isBotChallengeHtml(html)) {
		return undefined;
	}

	const lowerHtml = html.toLowerCase();
	for (const match of html.matchAll(OPEN_TAG_REGEX)) {
		const classMatch = CLASS_ATTR_REGEX.exec(match[2]);
		const classValue = classMatch?.[1] ?? classMatch?.[2];
		if (!classValue?.split(/\s+/).includes("subtitle-text")) {
			continue;
		}
		const text = extractSubtitleElementText(html, lowerHtml, match);
		const countMatch = text ? GAMES_COUNT_REGEX.exec(text) : null;
		if (countMatch) {
			return Number.parseInt(countMatch[1].replaceAll(",", ""), 10);
		}
	}

	const showingMatch = SHOWING_GAMES_REGEX.exec(stripTags(html));
	return showingMatch
		? Number.parseInt(showingMatch[1].replaceAll(",", ""), 10)
		: undefined;
}

export function parseWishlistCount(profileHtml, wishlistHtml) {
	if (profileHtml) {
		const fromProfile = parseCountMatch(WISHLIST_REGEX, profileHtml);
		if (fromProfile !== undefined) {
			return fromProfile;
		}
	}
	if (!wishlistHtml || isBotChallengeHtml(wishlistHtml)) {
		return undefined;
	}
	return (
		parseSubtitleGamesCount(wishlistHtml) ??
		parseBackloggdGameList(wishlistHtml).length
	);
}

export function hasNextBackloggdPage(html, nextPage) {
	for (const match of html.matchAll(PAGE_PARAM_REGEX)) {
		if (Number.parseInt(match[1], 10) === nextPage) {
			return true;
		}
	}
	return false;
}

export class CookieJar {
	cookies = new Map();

	#applyPair(rawPair) {
		const parts = rawPair.split("=");
		const name = parts[0].trim();
		const val = parts.slice(1).join("=").trim();
		if (!name) return;
		if (!val) {
			this.cookies.delete(name);
		} else {
			this.cookies.set(name, val);
		}
	}

	setCookieString(cookieStr) {
		if (!cookieStr) return;
		for (const item of cookieStr.split(";")) {
			this.#applyPair(item);
		}
	}

	setCookies(cookieHeaders) {
		for (const header of cookieHeaders) {
			this.#applyPair(header.split(";")[0]);
		}
	}

	toHeader() {
		return Array.from(this.cookies.entries())
			.map(([k, v]) => `${k}=${v}`)
			.join("; ");
	}

	clear() {
		this.cookies.clear();
	}
}

export const sharedBackloggdCookieJar = new CookieJar();

export function solveAnubisPoW(
	randomData,
	difficulty,
	maxIterations = 2_500_000,
) {
	if (difficulty > 6) {
		return null;
	}

	const requiredZeroBytes = Math.floor(difficulty / 2);
	const isDifficultyOdd = difficulty % 2 !== 0;
	let nonce = 0;

	while (nonce < maxIterations) {
		const hashBuffer = crypto
			.createHash("sha256")
			.update(randomData + nonce)
			.digest();

		let isValid = true;
		for (let i = 0; i < requiredZeroBytes; i++) {
			if (hashBuffer[i] !== 0) {
				isValid = false;
				break;
			}
		}

		if (
			isValid &&
			isDifficultyOdd &&
			hashBuffer[requiredZeroBytes] >> 4 !== 0
		) {
			isValid = false;
		}

		if (isValid) {
			return {
				nonce,
				hash: hashBuffer.toString("hex"),
			};
		}
		nonce++;
	}

	return null;
}

export function parseAnubisChallenge(html) {
	const match = ANUBIS_CHALLENGE_REGEX.exec(html);
	if (!match) return null;

	try {
		const data = JSON.parse(match[1]);
		const { rules, challenge } = data ?? {};
		if (rules?.algorithm !== "fast" || typeof rules?.difficulty !== "number") {
			return null;
		}
		if (!challenge?.id || !challenge?.randomData) {
			return null;
		}
		return {
			id: challenge.id,
			randomData: challenge.randomData,
			difficulty: rules.difficulty,
		};
	} catch {
		return null;
	}
}

function syncResponseCookies(res) {
	const setCookies =
		typeof res.headers?.getSetCookie === "function"
			? res.headers.getSetCookie()
			: [];
	sharedBackloggdCookieJar.setCookies(setCookies);
}

async function solveAndPassAnubisChallenge(url, html, headers) {
	const challenge = parseAnubisChallenge(html);
	if (!challenge) return null;

	const t0 = Date.now();
	const solution = solveAnubisPoW(challenge.randomData, challenge.difficulty);
	if (!solution) return null;

	const t1 = Date.now();
	const passUrl = new URL(
		"/.within.website/x/cmd/anubis/api/pass-challenge",
		url,
	);
	passUrl.searchParams.set("id", challenge.id);
	passUrl.searchParams.set("response", solution.hash);
	passUrl.searchParams.set("nonce", String(solution.nonce));
	passUrl.searchParams.set("redir", url);
	passUrl.searchParams.set("elapsedTime", String(t1 - t0));

	const passRes = await fetch(passUrl.toString(), {
		method: "GET",
		headers: {
			...headers,
			Cookie: sharedBackloggdCookieJar.toHeader(),
			Referer: url,
		},
		redirect: "manual",
	});
	syncResponseCookies(passRes);

	headers.Cookie = sharedBackloggdCookieJar.toHeader();
	const finalRes = await fetch(url, { method: "GET", headers });
	syncResponseCookies(finalRes);

	if (!finalRes.ok) return null;
	const finalHtml = await finalRes.text();
	if (isBotChallengeHtml(finalHtml)) {
		return null;
	}
	return finalHtml;
}

let pendingAnubisSolve = null;

async function retryAfterAnubis(url, headers) {
	const retryHeaders = { ...headers };
	const cookieHeader = sharedBackloggdCookieJar.toHeader();
	if (cookieHeader) {
		retryHeaders.Cookie = cookieHeader;
	}

	const retryRes = await fetch(url, { method: "GET", headers: retryHeaders });
	syncResponseCookies(retryRes);

	if (!retryRes.ok) return null;
	const retryHtml = await retryRes.text();
	return isBotChallengeHtml(retryHtml) ? null : retryHtml;
}

async function handleAnubisChallenge(url, html, res, headers) {
	if (pendingAnubisSolve) {
		await pendingAnubisSolve;
		return retryAfterAnubis(url, headers);
	}

	syncResponseCookies(res);
	const solvePromise = solveAndPassAnubisChallenge(url, html, headers);
	pendingAnubisSolve = solvePromise;
	try {
		return await solvePromise;
	} finally {
		pendingAnubisSolve = null;
	}
}

export async function fetchBackloggdHtml(url) {
	const envCookie = getBackloggdCookie();
	if (envCookie) {
		sharedBackloggdCookieJar.setCookieString(envCookie);
	}

	const headers = {
		"User-Agent": DEFAULT_BROWSER_UA,
		Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
	};

	const cookieHeader = sharedBackloggdCookieJar.toHeader();
	if (cookieHeader) {
		headers.Cookie = cookieHeader;
	}

	try {
		const res = await fetch(url, { method: "GET", headers });
		const html = await res.text();

		if (isBotChallengeHtml(html)) {
			return await handleAnubisChallenge(url, html, res, headers);
		}

		syncResponseCookies(res);
		if (!res.ok) return null;
		return html;
	} catch {
		return null;
	}
}

export async function collectBackloggdGamePagesFromFirst(
	baseUrl,
	firstHtml,
	maxPages = DEFAULT_MAX_GAME_PAGES,
) {
	const items = [];
	const seen = new Set();
	let html = firstHtml;

	for (let page = 1; page <= maxPages; page++) {
		const beforeCount = items.length;
		for (const item of parseBackloggdGameList(html)) {
			pushUniqueGameByTitle(items, seen, item);
		}
		if (
			items.length === beforeCount ||
			page === maxPages ||
			!hasNextBackloggdPage(html, page + 1)
		) {
			break;
		}
		html = await fetchBackloggdHtml(`${baseUrl}?page=${page + 1}`);
		if (!html) {
			break;
		}
	}

	return { firstHtml, items };
}

export async function collectBackloggdGamePages(
	baseUrl,
	maxPages = DEFAULT_MAX_GAME_PAGES,
) {
	const firstHtml = await fetchBackloggdHtml(baseUrl);
	if (!firstHtml) {
		return { firstHtml: null, items: [] };
	}

	return collectBackloggdGamePagesFromFirst(baseUrl, firstHtml, maxPages);
}

export async function resolveBackloggdWishlistCount(
	wishlistUrl,
	profileHtml,
	wishlistFirstHtml,
	maxPages = DEFAULT_MAX_GAME_PAGES,
) {
	if (profileHtml) {
		const fromProfile = parseCountMatch(WISHLIST_REGEX, profileHtml);
		if (fromProfile !== undefined) {
			return fromProfile;
		}
	}

	if (!wishlistFirstHtml || isBotChallengeHtml(wishlistFirstHtml)) {
		return undefined;
	}

	const subtitleCount = parseSubtitleGamesCount(wishlistFirstHtml);
	if (subtitleCount !== undefined) {
		return subtitleCount;
	}

	const { items } = await collectBackloggdGamePagesFromFirst(
		wishlistUrl,
		wishlistFirstHtml,
		maxPages,
	);
	return items.length;
}
