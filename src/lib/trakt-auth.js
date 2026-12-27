import crypto from "node:crypto";
import { DEFAULT_BROWSER_UA } from "./mal-utils.js";

export const TRAKT_AUTH_BASE_URL = "https://auth.trakt.tv";
export const DEFAULT_TRAKT_KV_KEY = "hobby-stats:trakt:tokens";
export const REFRESH_BUFFER_MS = 5 * 60 * 1000;
const LOCK_TTL_SECONDS = 30;
const DEFAULT_LOCK_WAIT_ATTEMPTS = 15;
const DEFAULT_LOCK_WAIT_MS = 300;
const MIN_UNIX_SECONDS_TIMESTAMP = 1_000_000_000;
const MAX_UNIX_SECONDS_TIMESTAMP = 1_000_000_000_000;

let cachedTokens = null;
let inFlightRefresh = null;

export function resetTraktAuthState() {
	cachedTokens = null;
	inFlightRefresh = null;
}

export function getTraktClientId() {
	return (
		process.env.TRAKT_API_KEY || process.env.NEXT_PUBLIC_TRAKT_API_KEY || ""
	);
}

export function getTraktClientSecret() {
	return process.env.TRAKT_CLIENT_SECRET || "";
}

export function getKvConfig() {
	const url =
		process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || "";
	const token =
		process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || "";
	if (!url || !token) {
		return null;
	}
	const key = process.env.TRAKT_KV_KEY || DEFAULT_TRAKT_KV_KEY;
	return { url, token, key };
}

function normalizeExpiresAtMs(expiresAt) {
	if (
		expiresAt >= MIN_UNIX_SECONDS_TIMESTAMP &&
		expiresAt < MAX_UNIX_SECONDS_TIMESTAMP
	) {
		return expiresAt * 1000;
	}
	return expiresAt;
}

function resolveExpiresAt(raw, now) {
	if (typeof raw.expires_in === "number" && Number.isFinite(raw.expires_in)) {
		const createdAtMs =
			typeof raw.created_at === "number" && Number.isFinite(raw.created_at)
				? raw.created_at * 1000
				: now;
		return createdAtMs + raw.expires_in * 1000;
	}
	if (typeof raw.expires_at === "number" && Number.isFinite(raw.expires_at)) {
		return normalizeExpiresAtMs(raw.expires_at);
	}
	return null;
}

export function normalizeTokenRecord(raw, now = Date.now()) {
	if (!raw || typeof raw !== "object") {
		return null;
	}
	const accessToken =
		typeof raw.access_token === "string" ? raw.access_token : "";
	const refreshToken =
		typeof raw.refresh_token === "string" ? raw.refresh_token : "";
	if (!accessToken && !refreshToken) {
		return null;
	}
	return {
		access_token: accessToken,
		refresh_token: refreshToken,
		expires_at: resolveExpiresAt(raw, now),
	};
}

export function isTokenUsable(tokens, now = Date.now(), failedToken = null) {
	if (!tokens?.access_token) {
		return false;
	}
	if (failedToken && tokens.access_token === failedToken) {
		return false;
	}
	if (tokens.expires_at === null) {
		return true;
	}
	return tokens.expires_at - REFRESH_BUFFER_MS > now;
}

function getEnvSeedTokens() {
	return normalizeTokenRecord({
		access_token: process.env.TRAKT_ACCESS_TOKEN || "",
		refresh_token: process.env.TRAKT_REFRESH_TOKEN || "",
	});
}

async function runKvCommand(kv, command) {
	const response = await fetch(kv.url, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${kv.token}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify(command),
	});
	if (!response.ok) {
		throw new Error(`KV command ${command[0]} failed (${response.status})`);
	}
	const payload = await response.json();
	return payload?.result ?? null;
}

export async function readTokensFromKv(kv = getKvConfig()) {
	if (!kv) {
		return null;
	}
	try {
		const raw = await runKvCommand(kv, ["GET", kv.key]);
		if (typeof raw !== "string" || !raw) {
			return null;
		}
		return normalizeTokenRecord(JSON.parse(raw));
	} catch (err) {
		console.warn("[trakt-auth] Failed to read tokens from KV:", err.message);
		return null;
	}
}

export async function writeTokensToKv(tokens, kv = getKvConfig()) {
	if (!kv) {
		return false;
	}
	try {
		await runKvCommand(kv, ["SET", kv.key, JSON.stringify(tokens)]);
		return true;
	} catch (err) {
		console.warn("[trakt-auth] Failed to write tokens to KV:", err.message);
		return false;
	}
}

async function exchangeRefreshToken(refreshToken, now) {
	const clientId = getTraktClientId();
	const clientSecret = getTraktClientSecret();
	if (!clientId || !clientSecret || !refreshToken) {
		return null;
	}

	const response = await fetch(`${TRAKT_AUTH_BASE_URL}/oauth/token`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			"User-Agent": DEFAULT_BROWSER_UA,
		},
		body: JSON.stringify({
			refresh_token: refreshToken,
			client_id: clientId,
			client_secret: clientSecret,
			grant_type: "refresh_token",
		}),
	});

	if (!response.ok) {
		console.warn(
			`[trakt-auth] Failed to refresh Trakt token (HTTP ${response.status}).`,
		);
		return null;
	}

	return normalizeTokenRecord(await response.json(), now);
}

function defaultSleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForPeerRefresh(kv, failedToken, options) {
	const attempts = options.lockWaitAttempts ?? DEFAULT_LOCK_WAIT_ATTEMPTS;
	const delayMs = options.lockWaitMs ?? DEFAULT_LOCK_WAIT_MS;
	const sleepFn = options.sleep ?? defaultSleep;

	for (let i = 0; i < attempts; i++) {
		await sleepFn(delayMs);
		const kvTokens = await readTokensFromKv(kv);
		if (isTokenUsable(kvTokens, options.now(), failedToken)) {
			cachedTokens = kvTokens;
			return kvTokens.access_token;
		}
	}
	return null;
}

async function acquireKvLock(kv) {
	const lockKey = `${kv.key}:lock`;
	const lockValue = crypto.randomUUID();
	try {
		const result = await runKvCommand(kv, [
			"SET",
			lockKey,
			lockValue,
			"NX",
			"EX",
			String(LOCK_TTL_SECONDS),
		]);
		return { acquired: result === "OK", lockKey };
	} catch {
		return { acquired: false, lockKey };
	}
}

async function releaseKvLock(kv, lockKey) {
	try {
		await runKvCommand(kv, ["DEL", lockKey]);
	} catch {
		// Lock expires automatically via TTL
	}
}

async function performRefreshWithLock(kv, seedTokens, failedToken, options) {
	const { acquired, lockKey } = await acquireKvLock(kv);
	if (!acquired) {
		return waitForPeerRefresh(kv, failedToken, options);
	}

	try {
		const latest = (await readTokensFromKv(kv)) ?? seedTokens;
		if (isTokenUsable(latest, options.now(), failedToken)) {
			cachedTokens = latest;
			return latest.access_token;
		}
		const refreshed = await exchangeRefreshToken(
			latest.refresh_token,
			options.now(),
		);
		if (!refreshed) {
			return null;
		}
		cachedTokens = refreshed;
		await writeTokensToKv(refreshed, kv);
		return refreshed.access_token;
	} finally {
		await releaseKvLock(kv, lockKey);
	}
}

async function performRefresh(kv, seedTokens, failedToken, options) {
	if (kv) {
		return performRefreshWithLock(kv, seedTokens, failedToken, options);
	}
	const refreshed = await exchangeRefreshToken(
		seedTokens.refresh_token,
		options.now(),
	);
	if (!refreshed) {
		return null;
	}
	cachedTokens = refreshed;
	return refreshed.access_token;
}

export async function getTraktAccessToken(options = {}) {
	const now = options.now ?? (() => Date.now());
	const forceRefresh = Boolean(options.forceRefresh);
	const failedToken = options.failedToken ?? null;

	if (!forceRefresh && isTokenUsable(cachedTokens, now(), failedToken)) {
		return cachedTokens.access_token;
	}

	const kv = getKvConfig();
	const storedTokens = (await readTokensFromKv(kv)) ?? getEnvSeedTokens();
	if (!forceRefresh && isTokenUsable(storedTokens, now(), failedToken)) {
		cachedTokens = storedTokens;
		return storedTokens.access_token;
	}

	if (!storedTokens?.refresh_token) {
		return null;
	}

	if (!inFlightRefresh) {
		inFlightRefresh = performRefresh(kv, storedTokens, failedToken, {
			...options,
			now,
		}).finally(() => {
			inFlightRefresh = null;
		});
	}

	return inFlightRefresh;
}
