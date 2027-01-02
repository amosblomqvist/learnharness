import http from "node:http";
import { randomBytes } from "node:crypto";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import type { CredentialStore } from "./credentials.ts";

/** The SDK's OAuthClientProvider, backed by credentials.json. The SDK owns the flow
 * (discovery, registration, PKCE, refresh on 401, dropping tokens on invalid_grant).
 * `redirectToAuthorization` never opens a browser: it records the URL so the learner
 * can start sign-in from Settings or the in-chat card. */
export class ServerOAuthProvider implements OAuthClientProvider {
  pendingUrl: URL | undefined;
  private verifier: string | undefined;
  private lastState: string | undefined;

  constructor(private readonly key: string, private readonly store: CredentialStore, private readonly onAuthorizationNeeded: () => void) {}

  /** Chosen once and stored, so the registered redirect URI stays valid. */
  get redirectPort(): number {
    const stored = this.store.get(this.key).oauth?.redirectPort;
    if (stored) return stored;
    const port = 20_000 + randomBytes(2).readUInt16BE() % 40_000;
    this.store.updateOAuth(this.key, oauth => ({ ...oauth, redirectPort: port }));
    return port;
  }
  get redirectUrl(): string { return `http://127.0.0.1:${this.redirectPort}/callback`; }
  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: "LearnHarness MCP servers",
      redirect_uris: [this.redirectUrl],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    };
  }
  state(): string { return this.lastState = randomBytes(24).toString("base64url"); }
  get expectedState(): string | undefined { return this.lastState; }

  clientInformation(): OAuthClientInformationMixed | undefined { return this.store.get(this.key).oauth?.client; }
  saveClientInformation(client: OAuthClientInformationMixed): void { this.store.updateOAuth(this.key, oauth => ({ ...oauth, client })); }
  tokens(): OAuthTokens | undefined { return this.store.get(this.key).oauth?.tokens; }
  saveTokens(tokens: OAuthTokens): void { this.store.updateOAuth(this.key, oauth => ({ ...oauth, tokens })); }
  redirectToAuthorization(url: URL): void { this.pendingUrl = url; this.onAuthorizationNeeded(); }
  saveCodeVerifier(verifier: string): void { this.verifier = verifier; }
  codeVerifier(): string {
    if (!this.verifier) throw new Error("No sign-in is in progress for this server.");
    return this.verifier;
  }
  invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier" | "discovery"): void {
    if (scope === "verifier" || scope === "discovery") { if (scope === "verifier") this.verifier = undefined; return; }
    this.store.updateOAuth(this.key, ({ client, tokens, ...oauth }) => ({
      ...oauth, ...(scope === "tokens" && client ? { client } : {}), ...(scope === "client" && tokens ? { tokens } : {}),
    }));
  }
  signOut(): void {
    this.pendingUrl = undefined;
    this.store.updateOAuth(this.key, ({ tokens: _tokens, ...oauth }) => oauth);
  }
}

const page = (title: string, body: string) => `<!doctype html><meta charset="utf-8"><title>${title}</title>
<body style="font:16px system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem"><h1 style="font-size:1.3rem">${title}</h1><p>${body}</p></body>`;
const escape = (text: string) => text.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);

/** Listen on 127.0.0.1 for one OAuth redirect with the expected state, hand the code
 * to `finish` (the transport's `finishAuth`), then close. */
export async function listenForCallback(provider: ServerOAuthProvider, finish: (code: string) => Promise<void>): Promise<{ close(): void }> {
  let handled = false;
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/callback") { response.writeHead(404).end(); return; }
    const reply = (status: number, title: string, body: string) =>
      response.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(page(title, body));
    if (handled) { reply(410, "Sign-in already finished", "You can close this tab."); return; }
    if (url.searchParams.get("state") !== provider.expectedState) { reply(400, "Sign-in failed", "This response does not match the current sign-in. Start again from LearnHarness."); return; }
    const code = url.searchParams.get("code");
    if (!code) { reply(400, "Sign-in failed", escape(url.searchParams.get("error_description") ?? url.searchParams.get("error") ?? "No authorisation code was returned.")); return; }
    handled = true;
    try {
      await finish(code);
      reply(200, "Signed in", "You can close this tab and return to LearnHarness.");
    } catch (error) {
      handled = false;
      reply(500, "Sign-in failed", escape((error as Error).message));
    } finally { if (handled) server.close(); }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", error => reject((error as NodeJS.ErrnoException).code === "EADDRINUSE"
      ? new Error(`Port ${provider.redirectPort} for the sign-in callback is in use. Close the program using it and try again.`) : error));
    server.listen(provider.redirectPort, "127.0.0.1", () => resolve());
  });
  return { close: () => { server.close(); server.closeAllConnections(); } };
}
