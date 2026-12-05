import path from "node:path";
import type { OAuthClientInformationMixed, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { readJson, writeJsonAtomic } from "./storage.ts";

/** Secrets live in `credentials.json` at the top of the plugin data directory.
 * Agent file tools refuse that file and its atomic-write temps only once the host
 * guard from PR #768 is merged; this plugin depends on it. Plain text with
 * owner-only permissions, like the host's own auth.json. */
export const CREDENTIALS_FILE = "credentials.json";

export interface StoredOAuth {
  client?: OAuthClientInformationMixed;
  tokens?: OAuthTokens;
  /** Loopback port registered in the client's redirect URI. */
  redirectPort?: number;
}
export interface ServerCredentials {
  env: Record<string, string>;
  headers: Record<string, string>;
  oauth?: StoredOAuth;
}
interface File { version: 1; servers: Record<string, ServerCredentials> }

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

export class CredentialStore {
  private readonly file: string;
  private data: File;

  constructor(dataDirectory: string) {
    this.file = path.join(dataDirectory, CREDENTIALS_FILE);
    const raw = readJson(this.file);
    if (raw === undefined) this.data = { version: 1, servers: {} };
    else if (object(raw) && raw.version === 1 && object(raw.servers)) this.data = raw as unknown as File;
    else throw new Error(`${CREDENTIALS_FILE} is not in the expected format`);
  }

  get(key: string): ServerCredentials {
    const entry = Object.hasOwn(this.data.servers, key) ? this.data.servers[key] : undefined;
    return { env: { ...entry?.env }, headers: { ...entry?.headers }, ...(entry?.oauth ? { oauth: structuredClone(entry.oauth) } : {}) };
  }

  private write(servers: Record<string, ServerCredentials>): void {
    writeJsonAtomic(this.file, { version: 1, servers });
    this.data = { version: 1, servers };
  }

  update(key: string, change: (current: ServerCredentials) => ServerCredentials): void {
    this.updateMany({ [key]: change });
  }

  /** Change several servers in one write, so the changes land together or not at all. */
  updateMany(changes: Record<string, (current: ServerCredentials) => ServerCredentials>): void {
    const servers = { ...this.data.servers };
    for (const [key, change] of Object.entries(changes)) servers[key] = change(this.get(key));
    this.write(servers);
  }

  updateOAuth(key: string, change: (current: StoredOAuth) => StoredOAuth): void {
    this.update(key, current => ({ ...current, oauth: change(current.oauth ?? {}) }));
  }

  remove(...keys: string[]): void {
    const servers = Object.fromEntries(Object.entries(this.data.servers).filter(([key]) => !keys.includes(key)));
    if (Object.keys(servers).length !== Object.keys(this.data.servers).length) this.write(servers);
  }
}
