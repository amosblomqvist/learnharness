"use strict";

/** OpenCode Console device sign-in for the Go subscription.
 *
 * The flow mirrors the OpenCode client: start a device authorization, show the
 * public code and verification URL, poll the token endpoint, then read the
 * account and workspace so the saved credential carries display metadata.
 * Pi sends the access token using each Go transport’s native auth header.
 */
const DEFAULT_SERVER = "https://opencode.ai/console";
const CLIENT_ID = "opencode-cli";
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const USER_AGENT = "learnharness";

const signInFailed = (message) => new Error(message);
function nonempty(value, name) {
	if (typeof value !== "string" || !value || value.length > 4096) throw signInFailed(`Invalid OpenCode ${name}`);
	return value;
}
function normalizeServer(input = DEFAULT_SERVER) {
	let url;
	try { url = new URL(input); } catch { throw signInFailed("Invalid OpenCode Console URL"); }
	if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) throw signInFailed("Invalid OpenCode Console URL");
	return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}
function verificationUrl(server, value) {
	let url;
	try { url = new URL(value, `${server}/`); } catch { throw signInFailed("Invalid OpenCode verification URL"); }
	if (url.protocol !== "https:" || url.username || url.password || url.origin !== new URL(server).origin) throw signInFailed("Untrusted OpenCode verification URL");
	return url.href;
}
function sleep(milliseconds, signal) {
	if (signal?.aborted) return Promise.reject(signal.reason ?? signInFailed("OpenCode sign-in cancelled"));
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => { cleanup(); resolve(); }, Math.max(0, milliseconds));
		const stop = () => { cleanup(); reject(signal.reason ?? signInFailed("OpenCode sign-in cancelled")); };
		const cleanup = () => { clearTimeout(timer); signal?.removeEventListener("abort", stop); };
		signal?.addEventListener("abort", stop, { once: true });
	});
}
async function responseJson(response) {
	try { return await response.json(); } catch { return undefined; }
}
async function post(fetchImpl, url, body, signal) {
	const response = await fetchImpl(url, {
		method: "POST", redirect: "error",
		headers: { accept: "application/json", "content-type": "application/json", "user-agent": USER_AGENT },
		body: JSON.stringify(body),
		signal,
	});
	return { response, value: await responseJson(response) };
}
async function getJson(fetchImpl, url, access, signal) {
	const response = await fetchImpl(url, {
		redirect: "error",
		headers: { accept: "application/json", authorization: `Bearer ${access}`, "user-agent": USER_AGENT },
		signal,
	});
	if (!response.ok) throw signInFailed("OpenCode account lookup failed");
	const value = await responseJson(response);
	if (value === undefined) throw signInFailed("Invalid OpenCode account response");
	return value;
}
function parseDevice(value) {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw signInFailed("Invalid OpenCode device response");
	const expiresIn = Number.isFinite(value.expires_in) && value.expires_in > 0 ? Math.min(value.expires_in, 3600) : 600;
	const interval = Number.isFinite(value.interval) && value.interval >= 0 ? value.interval : 5;
	return {
		deviceCode: nonempty(value.device_code, "device code"),
		userCode: nonempty(value.user_code, "user code"),
		verification: nonempty(value.verification_uri_complete ?? value.verification_uri, "verification URL"),
		expiresIn,
		interval,
	};
}
function parseToken(value) {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw signInFailed("Invalid OpenCode token response");
	const expiresIn = Number.isFinite(value.expires_in) && value.expires_in > 0 ? value.expires_in : 600;
	return {
		access: nonempty(value.access_token, "access token"),
		refresh: nonempty(value.refresh_token, "refresh token"),
		expires: Date.now() + expiresIn * 1000,
		orgId: typeof value.org_id === "string" && value.org_id ? value.org_id : undefined,
	};
}
function parseUser(value) {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw signInFailed("Invalid OpenCode user response");
	return { id: nonempty(value.id, "account id"), email: nonempty(value.email, "account email") };
}
function parseOrganizations(value) {
	if (!Array.isArray(value)) throw signInFailed("Invalid OpenCode organization response");
	return value.flatMap((entry) => {
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
		if (typeof entry.id !== "string" || !entry.id || typeof entry.name !== "string" || entry.name.length > 256) return [];
		return [{ id: entry.id, name: entry.name }];
	});
}
async function credentialFor(fetchImpl, server, token, signal) {
	const [userValue, organizationsValue] = await Promise.all([
		getJson(fetchImpl, `${server}/api/user`, token.access, signal),
		getJson(fetchImpl, `${server}/api/orgs`, token.access, signal),
	]);
	const user = parseUser(userValue), organizations = parseOrganizations(organizationsValue);
	const organization = token.orgId != null
		? organizations.find((entry) => entry.id === token.orgId)
		: organizations.toSorted((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))[0];
	if (token.orgId != null && !organization) throw signInFailed("OpenCode organization not found");
	return {
		type: "oauth",
		access: token.access,
		refresh: token.refresh,
		expires: token.expires,
		metadata: {
			server,
			accountID: user.id,
			email: user.email,
			...(organization ? { orgID: organization.id, orgName: organization.name } : {}),
		},
	};
}
function createOpenCodeOAuth(options = {}) {
	const fetchImpl = options.fetch ?? globalThis.fetch;
	const server = normalizeServer(options.server ?? DEFAULT_SERVER);
	return {
		name: "OpenCode account",
		isSubscription: true,
		loginLabel: "Sign in with your OpenCode account",
		async login(interaction) {
			const signal = interaction.signal ?? new AbortController().signal;
			const started = await post(fetchImpl, `${server}/auth/device/code`, { client_id: CLIENT_ID, supports_org_scope: true }, signal);
			if (!started.response.ok) throw signInFailed("OpenCode sign-in could not start");
			const device = parseDevice(started.value);
			interaction.notify({
				type: "device_code",
				userCode: device.userCode,
				verificationUri: verificationUrl(server, device.verification),
				intervalSeconds: device.interval,
				expiresInSeconds: device.expiresIn,
			});
			const deadline = Date.now() + device.expiresIn * 1000;
			let interval = device.interval;
			for (;;) {
				await sleep(Math.min(interval * 1000, deadline - Date.now()), signal);
				if (Date.now() >= deadline) throw signInFailed("OpenCode sign-in expired");
				const result = await post(fetchImpl, `${server}/auth/device/token`, {
					grant_type: DEVICE_GRANT,
					device_code: device.deviceCode,
					client_id: CLIENT_ID,
				}, signal);
				if (Date.now() >= deadline) throw signInFailed("OpenCode sign-in expired");
				// Console can report a pending grant in a successful HTTP response.
				const error = result.value?.error;
				if (result.response.ok && !error) return credentialFor(fetchImpl, server, parseToken(result.value), signal);
				if (error === "authorization_pending") continue;
				if (error === "slow_down") { interval += 5; continue; }
				throw signInFailed("OpenCode sign-in was rejected");
			}
		},
		async refresh(credential, signal) {
			const metadata = credential.metadata && typeof credential.metadata === "object" && !Array.isArray(credential.metadata) ? credential.metadata : {};
			if (normalizeServer(metadata.server) !== server) throw signInFailed("Invalid OpenCode Console URL");
			const result = await post(fetchImpl, `${server}/auth/device/token`, {
				grant_type: "refresh_token",
				refresh_token: credential.refresh,
				client_id: CLIENT_ID,
			}, signal);
			if (!result.response.ok) throw signInFailed("OpenCode token refresh was rejected");
			const token = parseToken(result.value);
			return {
				...credential,
				access: token.access,
				refresh: token.refresh,
				expires: token.expires,
				metadata: token.orgId == null ? metadata : {
					...metadata,
					orgID: token.orgId,
					orgName: metadata.orgID === token.orgId && typeof metadata.orgName === "string" ? metadata.orgName : token.orgId,
				},
			};
		},
		async toAuth(credential) {
			return { apiKey: nonempty(credential.access, "access token") };
		},
	};
}
module.exports = { createOpenCodeOAuth };
