import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import {
	DEFAULT_TRAKT_KV_KEY,
	getKvConfig,
	getTraktAccessToken,
	getTraktClientId,
	getTraktClientSecret,
	isTokenUsable,
	normalizeTokenRecord,
	readTokensFromKv,
	REFRESH_BUFFER_MS,
	resetTraktAuthState,
	writeTokensToKv,
} from "../../src/lib/trakt-auth.js";

describe("src/lib/trakt-auth", () => {
	const savedEnv = { ...process.env };
	const originalFetch = globalThis.fetch;

	function clearAuthEnv() {
		for (const key of [
			"TRAKT_API_KEY",
			"NEXT_PUBLIC_TRAKT_API_KEY",
			"TRAKT_CLIENT_SECRET",
			"TRAKT_ACCESS_TOKEN",
			"TRAKT_REFRESH_TOKEN",
			"UPSTASH_REDIS_REST_URL",
			"UPSTASH_REDIS_REST_TOKEN",
			"KV_REST_API_URL",
			"KV_REST_API_TOKEN",
			"TRAKT_KV_KEY",
		]) {
			delete process.env[key];
		}
	}

	beforeEach(() => {
		process.env = { ...savedEnv };
		clearAuthEnv();
		resetTraktAuthState();
	});

	afterEach(() => {
		process.env = { ...savedEnv };
		globalThis.fetch = originalFetch;
		resetTraktAuthState();
	});

	it("resolves Trakt client credentials, KV config, token normalization, and usability checks", () => {
		assert.equal(getTraktClientId(), "");
		assert.equal(getTraktClientSecret(), "");
		assert.equal(getKvConfig(), null);

		process.env.NEXT_PUBLIC_TRAKT_API_KEY = "pub_id";
		assert.equal(getTraktClientId(), "pub_id");
		process.env.TRAKT_API_KEY = "srv_id";
		process.env.TRAKT_CLIENT_SECRET = "secret_123";
		assert.equal(getTraktClientId(), "srv_id");
		assert.equal(getTraktClientSecret(), "secret_123");

		process.env.KV_REST_API_URL = "https://kv.example";
		assert.equal(getKvConfig(), null);
		process.env.KV_REST_API_TOKEN = "kv_tok";
		assert.deepEqual(getKvConfig(), {
			url: "https://kv.example",
			token: "kv_tok",
			key: DEFAULT_TRAKT_KV_KEY,
		});

		process.env.UPSTASH_REDIS_REST_URL = "https://upstash.example";
		process.env.UPSTASH_REDIS_REST_TOKEN = "up_tok";
		process.env.TRAKT_KV_KEY = "custom:trakt";
		assert.deepEqual(getKvConfig(), {
			url: "https://upstash.example",
			token: "up_tok",
			key: "custom:trakt",
		});

		assert.equal(normalizeTokenRecord(null), null);
		assert.equal(normalizeTokenRecord("bad"), null);
		assert.equal(normalizeTokenRecord({}), null);
		assert.deepEqual(normalizeTokenRecord({ access_token: "a" }), {
			access_token: "a",
			refresh_token: "",
			expires_at: null,
		});
		assert.deepEqual(
			normalizeTokenRecord({ refresh_token: "r", expires_at: 50_000 }),
			{
				access_token: "",
				refresh_token: "r",
				expires_at: 50_000,
			},
		);
		assert.deepEqual(
			normalizeTokenRecord({
				access_token: "a",
				refresh_token: "r",
				expires_at: 1_798_937_752,
			}),
			{
				access_token: "a",
				refresh_token: "r",
				expires_at: 1_798_937_752_000,
			},
		);
		assert.deepEqual(
			normalizeTokenRecord({
				access_token: "a",
				refresh_token: "r",
				expires_at: 1_798_937_752_000,
			}),
			{
				access_token: "a",
				refresh_token: "r",
				expires_at: 1_798_937_752_000,
			},
		);
		assert.deepEqual(
			normalizeTokenRecord({
				access_token: "a",
				expires_in: 604_800,
				created_at: 1_798_332_952,
				expires_at: 1_798_937_752,
			}),
			{
				access_token: "a",
				refresh_token: "",
				expires_at: 1_798_937_752_000,
			},
		);
		assert.deepEqual(
			normalizeTokenRecord(
				{ access_token: "a", expires_in: 3600, created_at: 1000 },
				0,
			),
			{
				access_token: "a",
				refresh_token: "",
				expires_at: 4_600_000,
			},
		);
		assert.deepEqual(
			normalizeTokenRecord({ access_token: "a", expires_in: 60 }, 10_000),
			{
				access_token: "a",
				refresh_token: "",
				expires_at: 70_000,
			},
		);

		assert.equal(isTokenUsable(null), false);
		assert.equal(isTokenUsable({ access_token: "", expires_at: null }), false);
		assert.equal(
			isTokenUsable({ access_token: "tok", expires_at: null }),
			true,
		);
		assert.equal(
			isTokenUsable({ access_token: "tok", expires_at: null }, 0, "tok"),
			false,
		);
		assert.equal(
			isTokenUsable(
				{ access_token: "tok", expires_at: 1000 + REFRESH_BUFFER_MS },
				1000,
			),
			false,
		);
		assert.equal(
			isTokenUsable(
				{ access_token: "tok", expires_at: 1001 + REFRESH_BUFFER_MS },
				1000,
			),
			true,
		);
	});

	it("reads and writes tokens via Upstash/Vercel KV REST API and handles errors", async () => {
		const warnSpy = mock.method(console, "warn", () => {});
		try {
			assert.equal(await readTokensFromKv(), null);
			assert.equal(await writeTokensToKv({ access_token: "a" }), false);

			process.env.UPSTASH_REDIS_REST_URL = "https://upstash.example";
			process.env.UPSTASH_REDIS_REST_TOKEN = "up_tok";

			const record = {
				access_token: "acc1",
				refresh_token: "ref1",
				expires_at: 9_999_999,
			};
			globalThis.fetch = mock.fn(async (_url, init) => {
				const cmd = JSON.parse(init.body);
				if (cmd[0] === "SET") {
					return Response.json({ result: "OK" });
				}
				return Response.json({ result: JSON.stringify(record) });
			});
			assert.equal(await writeTokensToKv(record), true);
			assert.deepEqual(await readTokensFromKv(), record);

			// Empty/missing KV result
			globalThis.fetch = mock.fn(async () => Response.json({}));
			assert.equal(await readTokensFromKv(), null);

			globalThis.fetch = mock.fn(async () => Response.json({ result: "" }));
			assert.equal(await readTokensFromKv(), null);

			// Non-ok KV response and invalid JSON
			globalThis.fetch = mock.fn(
				async () => new Response("error", { status: 500 }),
			);
			assert.equal(await readTokensFromKv(), null);
			assert.equal(await writeTokensToKv(record), false);

			globalThis.fetch = mock.fn(async () =>
				Response.json({ result: "{bad-json" }),
			);
			assert.equal(await readTokensFromKv(), null);
		} finally {
			warnSpy.mock.restore();
		}
	});

	it("resolves env seed tokens, caches in memory, and refreshes without KV", async () => {
		const warnSpy = mock.method(console, "warn", () => {});
		try {
			assert.equal(await getTraktAccessToken(), null);

			// Static access token from env -> cached in memory
			process.env.TRAKT_ACCESS_TOKEN = "env_access";
			assert.equal(await getTraktAccessToken(), "env_access");
			delete process.env.TRAKT_ACCESS_TOKEN;
			assert.equal(await getTraktAccessToken(), "env_access");

			// Force refresh with no refresh_token -> null
			assert.equal(
				await getTraktAccessToken({
					forceRefresh: true,
					failedToken: "env_access",
				}),
				null,
			);

			// Seed refresh_token without client secret -> null
			resetTraktAuthState();
			process.env.TRAKT_API_KEY = "cid";
			process.env.TRAKT_REFRESH_TOKEN = "seed_ref";
			assert.equal(await getTraktAccessToken(), null);

			// Refresh fails with HTTP 400 -> warns and returns null
			process.env.TRAKT_CLIENT_SECRET = "csec";
			globalThis.fetch = mock.fn(
				async () => new Response("invalid_grant", { status: 400 }),
			);
			assert.equal(await getTraktAccessToken(), null);

			// Refresh succeeds without KV -> caches new token
			globalThis.fetch = mock.fn(async () =>
				Response.json({
					access_token: "fresh_no_kv",
					refresh_token: "fresh_ref",
					expires_in: 86400,
					created_at: 1000,
				}),
			);
			assert.equal(
				await getTraktAccessToken({ now: () => 1_000_000 }),
				"fresh_no_kv",
			);
			assert.equal(
				await getTraktAccessToken({ now: () => 1_000_000 }),
				"fresh_no_kv",
			);
		} finally {
			warnSpy.mock.restore();
		}
	});

	it("coordinates KV-backed refresh locking, deduplication, peer waits, and error recovery", async () => {
		const warnSpy = mock.method(console, "warn", () => {});
		try {
			process.env.TRAKT_API_KEY = "cid";
			process.env.TRAKT_CLIENT_SECRET = "csec";
			process.env.UPSTASH_REDIS_REST_URL = "https://upstash.example";
			process.env.UPSTASH_REDIS_REST_TOKEN = "up_tok";

			const now = () => 10_000_000;
			let kvValue = JSON.stringify({
				access_token: "valid_kv",
				refresh_token: "ref_1",
				expires_at: now() + 3_600_000,
			});

			// 1. Fresh token read from KV
			globalThis.fetch = mock.fn(async () =>
				Response.json({ result: kvValue }),
			);
			assert.equal(await getTraktAccessToken({ now }), "valid_kv");

			// 2. Expired KV token + concurrent calls deduplicated via inFlightRefresh + lock + persist
			resetTraktAuthState();
			kvValue = JSON.stringify({
				access_token: "expired_kv",
				refresh_token: "ref_old",
				expires_at: now() - 1000,
			});
			let oauthCalls = 0;
			let delCalls = 0;
			globalThis.fetch = mock.fn(async (url, init) => {
				if (String(url).includes("/oauth/token")) {
					oauthCalls++;
					return Response.json({
						access_token: "rotated_acc",
						refresh_token: "rotated_ref",
						expires_in: 86400,
						created_at: 1_798_332_952,
						expires_at: 1_798_419_352,
					});
				}
				const cmd = JSON.parse(init.body);
				if (cmd[0] === "GET") return Response.json({ result: kvValue });
				if (cmd[0] === "SET" && cmd[3] === "NX") {
					return Response.json({ result: "OK" });
				}
				if (cmd[0] === "SET") {
					kvValue = cmd[2];
					return Response.json({ result: "OK" });
				}
				if (cmd[0] === "DEL") {
					delCalls++;
					return Response.json({ result: 1 });
				}
				return Response.json({ result: null });
			});

			const [t1, t2] = await Promise.all([
				getTraktAccessToken({ now }),
				getTraktAccessToken({ now }),
			]);
			assert.equal(t1, "rotated_acc");
			assert.equal(t2, "rotated_acc");
			assert.equal(oauthCalls, 1);
			assert.equal(delCalls, 1);
			assert.equal(JSON.parse(kvValue).refresh_token, "rotated_ref");
			assert.equal(JSON.parse(kvValue).expires_at, 1_798_419_352_000);

			// 3. Double-checked locking: peer refreshes right before lock is acquired + DEL failure ignored
			resetTraktAuthState();
			let getCount = 0;
			oauthCalls = 0;
			globalThis.fetch = mock.fn(async (url, init) => {
				if (String(url).includes("/oauth/token")) {
					oauthCalls++;
					return new Response("should not call", { status: 500 });
				}
				const cmd = JSON.parse(init.body);
				if (cmd[0] === "GET") {
					getCount++;
					if (getCount === 1) {
						return Response.json({
							result: JSON.stringify({
								access_token: "stale",
								refresh_token: "ref_old",
								expires_at: now() - 1000,
							}),
						});
					}
					return Response.json({
						result: JSON.stringify({
							access_token: "peer_fresh",
							refresh_token: "peer_ref",
							expires_at: now() + 3_600_000,
						}),
					});
				}
				if (cmd[0] === "SET" && cmd[3] === "NX") {
					return Response.json({ result: "OK" });
				}
				if (cmd[0] === "DEL") {
					throw new Error("del failed");
				}
				return Response.json({ result: null });
			});
			assert.equal(await getTraktAccessToken({ now }), "peer_fresh");
			assert.equal(oauthCalls, 0);

			// 4. Lock held by another instance -> waitForPeerRefresh succeeds on retry
			resetTraktAuthState();
			let pollCount = 0;
			globalThis.fetch = mock.fn(async (_url, init) => {
				const cmd = JSON.parse(init.body);
				if (cmd[0] === "SET" && cmd[3] === "NX") {
					return Response.json({ result: null });
				}
				if (cmd[0] === "GET") {
					pollCount++;
					if (pollCount < 3) {
						return Response.json({
							result: JSON.stringify({
								access_token: "old_tok",
								refresh_token: "old_ref",
								expires_at: now() - 1000,
							}),
						});
					}
					return Response.json({
						result: JSON.stringify({
							access_token: "peer_written",
							refresh_token: "peer_ref",
							expires_at: now() + 3_600_000,
						}),
					});
				}
				return Response.json({ result: null });
			});
			assert.equal(
				await getTraktAccessToken({
					now,
					sleep: async () => {},
				}),
				"peer_written",
			);

			// 5. Lock acquisition error + peer wait timeout using defaultSleep -> null
			resetTraktAuthState();
			process.env.TRAKT_REFRESH_TOKEN = "seed_ref";
			globalThis.fetch = mock.fn(async (_url, init) => {
				const cmd = JSON.parse(init.body);
				if (cmd[0] === "SET" && cmd[3] === "NX") {
					throw new Error("kv lock error");
				}
				return Response.json({ result: null });
			});
			assert.equal(
				await getTraktAccessToken({
					now,
					lockWaitAttempts: 1,
					lockWaitMs: 1,
				}),
				null,
			);

			// 6. Lock acquired with empty KV (falls back to seedTokens) + OAuth failure -> null
			resetTraktAuthState();
			globalThis.fetch = mock.fn(async (url, init) => {
				if (String(url).includes("/oauth/token")) {
					return new Response("err", { status: 400 });
				}
				const cmd = JSON.parse(init.body);
				if (cmd[0] === "SET" && cmd[3] === "NX") {
					return Response.json({ result: "OK" });
				}
				if (cmd[0] === "DEL") {
					return Response.json({ result: 1 });
				}
				return Response.json({ result: null });
			});
			assert.equal(await getTraktAccessToken({ now }), null);
		} finally {
			warnSpy.mock.restore();
		}
	});
});
