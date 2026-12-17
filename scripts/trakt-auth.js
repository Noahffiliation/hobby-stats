import { DEFAULT_BROWSER_UA } from "../src/lib/mal-utils.js";
import {
	getKvConfig,
	getTraktClientId,
	getTraktClientSecret,
	normalizeTokenRecord,
	TRAKT_AUTH_BASE_URL,
	writeTokensToKv,
} from "../src/lib/trakt-auth.js";
import { loadEnvFiles } from "../src/server/env.js";

const TERMINAL_POLL_ERRORS = new Map([
	[404, "Invalid device code."],
	[409, "Device code was already used."],
	[410, "Device code expired before authorization completed."],
	[418, "Authorization was denied on Trakt."],
]);

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function requestDeviceCode(clientId) {
	const response = await fetch(`${TRAKT_AUTH_BASE_URL}/oauth/device/code`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			"User-Agent": DEFAULT_BROWSER_UA,
		},
		body: JSON.stringify({ client_id: clientId }),
	});
	if (!response.ok) {
		throw new Error(
			`Failed to request Trakt device code (HTTP ${response.status}).`,
		);
	}
	return response.json();
}

async function pollForToken(deviceCode, clientId, clientSecret, config) {
	const deadline = Date.now() + config.expiresIn * 1000;
	let intervalMs = Math.max(config.interval, 1) * 1000;

	while (Date.now() < deadline) {
		await sleep(intervalMs);
		const response = await fetch(`${TRAKT_AUTH_BASE_URL}/oauth/device/token`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"User-Agent": DEFAULT_BROWSER_UA,
			},
			body: JSON.stringify({
				code: deviceCode,
				client_id: clientId,
				client_secret: clientSecret,
			}),
		});

		if (response.status === 200) {
			return normalizeTokenRecord(await response.json());
		}
		if (response.status === 429) {
			intervalMs += 5000;
			continue;
		}
		if (response.status !== 400) {
			const message =
				TERMINAL_POLL_ERRORS.get(response.status) ??
				`Unexpected Trakt response (HTTP ${response.status}).`;
			throw new Error(message);
		}
	}

	throw new Error("Timed out waiting for Trakt authorization.");
}

function findMissingEnvVars(clientId, clientSecret, kv) {
	const missing = [];
	if (!clientId) {
		missing.push("TRAKT_API_KEY (Trakt Client ID)");
	}
	if (!clientSecret) {
		missing.push("TRAKT_CLIENT_SECRET (Trakt Client Secret)");
	}
	if (!kv) {
		missing.push(
			"UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN (or KV_REST_API_URL + KV_REST_API_TOKEN)",
		);
	}
	return missing;
}

async function main() {
	loadEnvFiles();

	const clientId = getTraktClientId();
	const clientSecret = getTraktClientSecret();
	const kv = getKvConfig();

	const missing = findMissingEnvVars(clientId, clientSecret, kv);
	if (missing.length > 0) {
		console.error(
			"Missing required environment variables in .env / .env.local:",
		);
		for (const entry of missing) {
			console.error(`  - ${entry}`);
		}
		process.exitCode = 1;
		return;
	}

	const device = await requestDeviceCode(clientId);
	console.log(`\nOpen: ${device.verification_url}`);
	console.log(`Code: ${device.user_code}`);
	console.log(
		`Waiting up to ${device.expires_in}s for Trakt authorization...\n`,
	);

	const tokens = await pollForToken(
		device.device_code,
		clientId,
		clientSecret,
		{
			expiresIn: device.expires_in,
			interval: device.interval,
		},
	);

	if (!tokens?.access_token || !tokens?.refresh_token) {
		throw new Error("Trakt returned an incomplete OAuth token payload.");
	}

	const saved = await writeTokensToKv(tokens, kv);
	if (!saved) {
		throw new Error("Failed to save Trakt OAuth tokens to Upstash/Vercel KV.");
	}

	const expiresIso = tokens.expires_at
		? new Date(tokens.expires_at).toISOString()
		: "unknown";
	console.log(
		`Saved Trakt OAuth tokens to KV key "${kv.key}" (access token expires at ${expiresIso}).`,
	);
}

try {
	await main();
} catch (err) {
	console.error(err.message);
	process.exitCode = 1;
}
