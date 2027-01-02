import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Stroke } from "./strokes.ts";
import { TABLET_DEFAULT_PORT, parseOp, parsePort, parsePublish, windowOf,
  type SheetMeta, type TabletAddress, type TabletEvent, type TabletPairing, type TabletStatus } from "./tablet-protocol.ts";

export interface TabletAssets { html: string; js: string; manifest: string }
export interface TabletOptions {
  dataDirectory: string;
  emit(topic: string, data?: unknown): void;
  assets: TabletAssets;
  /** Tests bind loopback and an ephemeral port; the app binds every interface. */
  host?: string;
  allowEphemeralPort?: boolean;
}
interface DeviceRecord { id: string; name: string; hash: string; createdAt: number; lastSeen: number }
interface Persisted { enabled: boolean; port: number; devices: DeviceRecord[] }
interface Mirror { meta: SheetMeta; revision: number; strokes: Stroke[]; background?: { hash: string; mime: string; data: Buffer }; metaKey: string }

const PAIRING_LIFETIME_MS = 10 * 60_000;
/** A pen reports up to 240 points a second, so a minute of unbroken shading is over a megabyte. */
const MAX_BODY_BYTES = 4 * 1024 * 1024;
/** How long a window has to answer before the tablet is told that no pad is open. */
const CHECK_MS = 1500, OP_ANSWER_MS = 4000;
const FAILURE_WINDOW_MS = 60_000, FAILURE_LIMIT = 20;
const HEARTBEAT_MS = 15_000;
const REMEMBERED_OPS = 500;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const SECURITY_HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };
const PAGE_CSP = "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** Decides only the label and order of an address. */
function isTailscale(name: string, address: string): boolean {
  if (/^tailscale/i.test(name)) return true;
  const [a, b] = address.split(".").map(Number);
  return a === 100 && b !== undefined && b >= 64 && b <= 127;
}
/** Addresses of virtual machines, containers and tunnels, or without a router: a tablet can rarely open them. */
const isVirtual = (name: string, address: string) => address.startsWith("169.254.") ||
  /^(docker|br-|veth|virbr|vmnet|vboxnet|podman|cni|flannel|utun|tun|tap|wg|zt|ppp)|vEthernet|VirtualBox|VMware|Hyper-V|WSL/i.test(name);
/** The first one is offered first. An IP address comes before the `.local` name: when another device
 * holds the same name, the system quietly answers to a different one and the link goes nowhere. */
export function listAddresses(interfaces = os.networkInterfaces()): TabletAddress[] {
  const named: TabletAddress[] = [];
  const name = os.hostname().split(".")[0]?.replace(/[^A-Za-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  if (name) named.push({ label: "Home network name", host: `${name}.local` });
  const lan: TabletAddress[] = [], tailscale: TabletAddress[] = [], other: TabletAddress[] = [];
  for (const [iface, entries] of Object.entries(interfaces)) for (const entry of entries ?? []) {
    if (entry.family !== "IPv4" || entry.internal) continue;
    if (isTailscale(iface, entry.address)) tailscale.push({ label: "Tailscale", host: entry.address });
    else (isVirtual(iface, entry.address) ? other : lan).push({ label: "Wi-Fi / LAN", host: entry.address });
  }
  return [...lan, ...tailscale, ...named, ...other];
}
function deviceName(userAgent: string | undefined, at: number): string {
  const agent = userAgent ?? "";
  // iPadOS Safari calls itself a Mac unless the site asks for the mobile page.
  const kind = /iPad|Macintosh/i.test(agent) ? "iPad" : /iPhone/i.test(agent) ? "iPhone" : /Android/i.test(agent) ? /Mobile/i.test(agent) ? "Android phone" : "Android tablet"
    : /Windows/i.test(agent) ? "Windows tablet" : "Tablet";
  return `${kind} · ${new Date(at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`;
}

/** The tablet companion: a LAN listener that serves one page and relays ink between
 * paired tablets and the desktop pad. It exposes no other app API. The desktop sheet
 * stays the only writer; this class mirrors it so a tablet that connects later sees
 * the current drawing. Off until explicitly enabled. */
export class TabletServer {
  private persisted: Persisted;
  private server?: http.Server;
  private listening = false;
  private error?: string;
  private mirror?: Mirror;
  private readonly clients = new Map<string, Set<http.ServerResponse>>();
  private readonly codes = new Map<string, number>();
  private failures: number[] = [];
  /** Ids of operations already handed to the desktop: a tablet repeats a request whose answer got lost. */
  private readonly applied = new Set<string>();
  private heartbeat?: NodeJS.Timeout;
  private unanswered?: NodeJS.Timeout;
  private operation: Promise<void> = Promise.resolve();
  private disposed = false;
  private readonly file: string;

  constructor(private readonly options: TabletOptions) {
    this.file = path.join(options.dataDirectory, "tablet.json");
    this.persisted = this.load();
  }

  private load(): Persisted {
    const fallback: Persisted = { enabled: false, port: TABLET_DEFAULT_PORT, devices: [] };
    let raw: unknown;
    // A missing or unreadable file leaves the companion off rather than failing the whole plugin.
    try { raw = JSON.parse(fs.readFileSync(this.file, "utf8")); } catch { return fallback; }
    if (!raw || typeof raw !== "object") return fallback;
    const input = raw as Record<string, unknown>;
    const devices = Array.isArray(input.devices) ? input.devices.filter((entry): entry is DeviceRecord => !!entry && typeof entry === "object" &&
      typeof (entry as DeviceRecord).id === "string" && typeof (entry as DeviceRecord).hash === "string" && typeof (entry as DeviceRecord).name === "string" &&
      Number.isFinite((entry as DeviceRecord).createdAt) && Number.isFinite((entry as DeviceRecord).lastSeen)) : [];
    let port = TABLET_DEFAULT_PORT;
    try { port = parsePort(input.port); } catch { /* keep the default */ }
    return { enabled: input.enabled === true, port, devices };
  }
  private save(): void {
    fs.mkdirSync(this.options.dataDirectory, { recursive: true });
    const temporary = path.join(this.options.dataDirectory, `.tablet-${randomBytes(6).toString("hex")}.tmp`);
    try {
      fs.writeFileSync(temporary, JSON.stringify(this.persisted) + "\n", { flag: "wx", mode: 0o600 });
      fs.renameSync(temporary, this.file);
    } finally { fs.rmSync(temporary, { force: true }); }
  }

  // ---- control surface used by the plugin backend handlers ----

  /** Resolves once the listener matches the saved setting. Never rejects: failures land in status().error. */
  start(): Promise<void> { return this.queue(() => this.reconcile()); }
  private queue(task: () => Promise<void>): Promise<void> {
    this.operation = this.operation.then(task, task).catch(() => {});
    return this.operation;
  }
  status(): TabletStatus {
    return { enabled: this.persisted.enabled, port: this.persisted.port, listening: this.listening, ...(this.error ? { error: this.error } : {}),
      addresses: this.listening ? listAddresses() : [],
      devices: this.persisted.devices.map(device => ({ id: device.id, name: device.name, createdAt: device.createdAt, lastSeen: device.lastSeen,
        connected: (this.clients.get(device.id)?.size ?? 0) > 0 })) };
  }
  async configure(change: { enabled?: boolean; port?: number }): Promise<TabletStatus> {
    const port = change.port === undefined ? this.persisted.port : this.options.allowEphemeralPort && change.port === 0 ? 0 : parsePort(change.port);
    if (change.enabled !== undefined && typeof change.enabled !== "boolean") throw new Error("enabled must be a boolean.");
    const enabled = change.enabled ?? this.persisted.enabled;
    if (enabled === this.persisted.enabled && port === this.persisted.port) return this.status();
    this.persisted = { ...this.persisted, enabled, port };
    this.save();
    await this.queue(() => this.reconcile());
    this.notify();
    return this.status();
  }
  pair(): TabletPairing {
    if (!this.listening) throw new Error("The tablet companion is not running.");
    const code = randomBytes(24).toString("base64url");
    const now = Date.now();
    for (const [existing, expiry] of this.codes) if (expiry <= now) this.codes.delete(existing);
    this.codes.set(sha256(code), now + PAIRING_LIFETIME_MS);
    const port = (this.server?.address() as { port: number } | null)?.port ?? this.persisted.port;
    return { code, expiresAt: now + PAIRING_LIFETIME_MS,
      urls: listAddresses().map(address => ({ label: address.label, url: `http://${address.host}:${port}/pair/${code}` })) };
  }
  revoke(id: string): TabletStatus {
    const before = this.persisted.devices.length;
    this.persisted = { ...this.persisted, devices: this.persisted.devices.filter(device => device.id !== id) };
    if (this.persisted.devices.length !== before) this.save();
    for (const response of this.clients.get(id) ?? []) response.end();
    this.clients.delete(id);
    this.notify();
    return this.status();
  }
  /** Desktop pad -> mirror -> tablets. Returns resync when the splice cannot be applied to the mirror. */
  publish(raw: unknown): { resync: boolean } {
    const message = parsePublish(raw);
    if (message.kind === "none") {
      if (!this.mirror) return { resync: false };
      // A window without a pad says so when it starts. That must not take the tablet from the window that has one,
      // unless that window is gone (closed or reloaded) and no longer answers.
      if (windowOf(this.mirror.meta.draftId) === message.window) this.drop(); else this.expectAnswer(CHECK_MS);
      this.options.emit("tablet-check", {});
      return { resync: false };
    }
    this.answered();
    const metaKey = JSON.stringify(message.meta);
    const fresh = !this.mirror || this.mirror.meta.draftId !== message.meta.draftId || message.background !== undefined;
    if (fresh) {
      if (message.from !== 0 || message.background === undefined) { this.mirror = undefined; return { resync: true }; }
      let background: Mirror["background"];
      if (message.background) {
        const match = /^data:image\/(png|jpeg|webp);base64,(.*)$/s.exec(message.background)!;
        const data = Buffer.from(match[2]!, "base64");
        background = { hash: createHash("sha1").update(data).digest("hex").slice(0, 20), mime: `image/${match[1]}`, data };
      }
      this.mirror = { meta: message.meta, revision: message.revision, strokes: message.tail.slice(), background, metaKey };
      if (this.mirror.strokes.length !== message.total) { this.mirror = undefined; return { resync: true }; }
      this.broadcast(this.snapshot(this.mirror));
      return { resync: false };
    }
    const mirror = this.mirror!;
    if (message.from > mirror.strokes.length) { this.mirror = undefined; return { resync: true }; }
    mirror.strokes.length = message.from;
    for (const stroke of message.tail) mirror.strokes.push(stroke);
    if (mirror.strokes.length !== message.total) { this.mirror = undefined; return { resync: true }; }
    mirror.revision = message.revision;
    if (metaKey !== mirror.metaKey) { mirror.meta = message.meta; mirror.metaKey = metaKey; this.broadcast(this.snapshot(mirror)); }
    else this.broadcast({ type: "strokes", draftId: message.meta.draftId, revision: message.revision, from: message.from, tail: message.tail,
      total: message.total, acks: message.acks });
    return { resync: false };
  }
  /** No pad is open any more. */
  private drop(): void { this.answered(); this.mirror = undefined; this.broadcast({ type: "none" }); }
  private answered(): void { clearTimeout(this.unanswered); this.unanswered = undefined; }
  /** Without this, a tablet could go on writing on the pad of a window that crashed or was closed. */
  private expectAnswer(ms: number): void {
    this.unanswered ??= setTimeout(() => this.drop(), ms);
    this.unanswered.unref();
  }
  dispose(): void {
    this.disposed = true;
    void this.queue(() => this.shutdown());
  }

  // ---- listener lifecycle ----

  private async reconcile(): Promise<void> {
    if (this.disposed) { await this.shutdown(); return; }
    const wanted = this.persisted.enabled;
    const boundPort = (this.server?.address() as { port: number } | null)?.port;
    if (this.server && wanted && (this.persisted.port === boundPort || this.persisted.port === 0 && boundPort !== undefined)) return;
    await this.shutdown();
    if (!wanted) { this.error = undefined; return; }
    try {
      this.server = await this.listen();
      this.listening = true; this.error = undefined;
      this.heartbeat = setInterval(() => { for (const set of this.clients.values()) for (const response of set) response.write(": ping\n\n"); }, HEARTBEAT_MS);
      this.heartbeat.unref();
    } catch (error) {
      this.server = undefined; this.listening = false;
      const code = (error as NodeJS.ErrnoException).code;
      this.error = code === "EADDRINUSE" ? `Port ${this.persisted.port} is already in use. Choose another port.`
        : code === "EACCES" ? `Not allowed to listen on port ${this.persisted.port}.` : `Could not start the tablet companion: ${(error as Error).message}`;
    }
    this.notify();
  }
  private listen(): Promise<http.Server> {
    const attempt = (host: string, dual: boolean) => new Promise<http.Server>((resolve, reject) => {
      const server = http.createServer((request, response) => this.route(request, response));
      server.requestTimeout = 30_000; server.headersTimeout = 15_000;
      // Pauses between strokes are longer than the 5 s default; closing then races the next stroke.
      server.keepAliveTimeout = 120_000;
      server.once("error", reject);
      server.listen({ port: this.persisted.port, host, ...(dual ? { ipv6Only: false } : {}) }, () => { server.off("error", reject); resolve(server); });
    });
    if (this.options.host) return attempt(this.options.host, false);
    // Dual-stack first so both IPv4 and IPv6 .local lookups work; fall back where IPv6 is off.
    return attempt("::", true).catch(error => {
      if (["EAFNOSUPPORT", "EADDRNOTAVAIL", "EINVAL"].includes((error as NodeJS.ErrnoException).code ?? "")) return attempt("0.0.0.0", false);
      throw error;
    });
  }
  private async shutdown(): Promise<void> {
    if (this.heartbeat) { clearInterval(this.heartbeat); this.heartbeat = undefined; }
    for (const set of this.clients.values()) for (const response of set) response.end();
    this.clients.clear();
    this.answered();
    const server = this.server;
    this.server = undefined; this.listening = false; this.mirror = undefined; this.codes.clear();
    if (server) await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
  }
  private notify(): void { if (!this.disposed) this.options.emit("tablet-state", this.status()); }

  // ---- HTTP ----

  private snapshot(mirror: Mirror): TabletEvent {
    return { type: "sheet", meta: mirror.meta, revision: mirror.revision, strokes: mirror.strokes,
      ...(mirror.background ? { background: mirror.background.hash } : {}) };
  }
  private broadcast(event: TabletEvent): void {
    const text = `data: ${JSON.stringify(event)}\n\n`;
    for (const set of this.clients.values()) for (const response of set) response.write(text);
  }
  private tooManyFailures(): boolean {
    const now = Date.now();
    this.failures = this.failures.filter(time => now - time < FAILURE_WINDOW_MS);
    return this.failures.length >= FAILURE_LIMIT;
  }
  private reply(response: http.ServerResponse, status: number, body = "", type = "text/plain; charset=utf-8", extra: http.OutgoingHttpHeaders = {}): void {
    response.writeHead(status, { ...SECURITY_HEADERS, "Content-Type": type, ...extra });
    response.end(body);
  }
  private authenticate(token: string): DeviceRecord | undefined {
    if (!TOKEN.test(token)) return undefined;
    const hash = sha256(token);
    let found: DeviceRecord | undefined;
    for (const device of this.persisted.devices) if (same(device.hash, hash)) found = device;
    return found;
  }
  private route(request: http.IncomingMessage, response: http.ServerResponse): void {
    try {
      let pathname: string;
      try { pathname = new URL(request.url ?? "/", "http://localhost").pathname; } catch { return this.reply(response, 400, "Bad request"); }
      const method = request.method ?? "GET";
      if (pathname === "/") {
        if (method !== "GET") return this.reply(response, 405);
        return this.reply(response, 200, "LearnHarness Drawing Pad. To connect a tablet, open Settings → Drawing Pad → Set up on your computer.\n");
      }
      const pair = /^\/pair\/([A-Za-z0-9_-]{16,64})$/.exec(pathname);
      if (pair) {
        if (method !== "GET") return this.reply(response, 405);
        return this.pairDevice(pair[1]!, request, response);
      }
      const device = /^\/t\/([A-Za-z0-9_-]{43})\/(.*)$/.exec(pathname);
      if (!device) return this.reply(response, 404, "Not found");
      // Only wrong keys are limited: a stranger's guesses must not lock out a paired tablet.
      const known = this.authenticate(device[1]!);
      if (!known && this.tooManyFailures()) return this.reply(response, 429, "Too many attempts");
      if (!known) { this.failures.push(Date.now()); return this.reply(response, 404, "Not found"); }
      this.device(known, device[2]!, method, request, response);
    } catch (error) { if (!response.headersSent) this.reply(response, 500, "Server error"); else response.end(); void error; }
  }
  private pairDevice(code: string, request: http.IncomingMessage, response: http.ServerResponse): void {
    const key = sha256(code), expiry = this.codes.get(key);
    this.codes.delete(key);
    if (expiry === undefined || expiry <= Date.now()) {
      if (this.tooManyFailures()) return this.reply(response, 429, "Too many attempts");
      this.failures.push(Date.now());
      return this.reply(response, 403, "This pairing link has expired or was already used. For a new code, open Settings → Drawing Pad → Set up on your computer.\n");
    }
    const token = randomBytes(32).toString("base64url"), now = Date.now();
    const record: DeviceRecord = { id: randomBytes(8).toString("hex"), name: deviceName(request.headers["user-agent"], now), hash: sha256(token), createdAt: now, lastSeen: now };
    this.persisted = { ...this.persisted, devices: [...this.persisted.devices, record] };
    this.save();
    this.notify();
    this.reply(response, 302, "", "text/plain; charset=utf-8", { Location: `/t/${token}/` });
  }
  private device(device: DeviceRecord, rest: string, method: string, request: http.IncomingMessage, response: http.ServerResponse): void {
    const { assets } = this.options;
    if (rest === "") {
      if (method !== "GET") return this.reply(response, 405);
      return this.reply(response, 200, assets.html, "text/html; charset=utf-8", { "Content-Security-Policy": PAGE_CSP });
    }
    if (rest === "app.js") return method === "GET" ? this.reply(response, 200, assets.js, "text/javascript; charset=utf-8") : this.reply(response, 405);
    if (rest === "manifest.webmanifest") return method === "GET" ? this.reply(response, 200, assets.manifest, "application/manifest+json") : this.reply(response, 405);
    if (rest === "state") return method === "GET" ? this.reply(response, 204) : this.reply(response, 405);
    if (rest === "events") {
      if (method !== "GET") return this.reply(response, 405);
      response.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive" });
      response.write("retry: 1500\n\n");
      const set = this.clients.get(device.id) ?? new Set();
      set.add(response); this.clients.set(device.id, set);
      response.write(`data: ${JSON.stringify(this.mirror ? this.snapshot(this.mirror) : { type: "none" } satisfies TabletEvent)}\n\n`);
      device.lastSeen = Date.now();
      try { this.save(); } catch { /* only "Last seen" in Settings would be old after a restart */ }
      this.notify();
      request.on("close", () => { set.delete(response); if (!set.size && this.clients.get(device.id) === set) this.clients.delete(device.id); this.notify(); });
      return;
    }
    const background = /^bg\/([a-f0-9]{20})$/.exec(rest);
    if (background) {
      const current = this.mirror?.background;
      if (method !== "GET" || !current || current.hash !== background[1]) return this.reply(response, 404, "Not found");
      response.writeHead(200, { ...SECURITY_HEADERS, "Cache-Control": "private, max-age=3600", "Content-Type": current.mime, "Content-Length": current.data.length });
      return void response.end(current.data);
    }
    if (rest === "op") {
      if (method !== "POST") return this.reply(response, 405);
      return this.readOp(request, response);
    }
    this.reply(response, 404, "Not found");
  }
  private readOp(request: http.IncomingMessage, response: http.ServerResponse): void {
    const chunks: Buffer[] = [];
    let size = 0, finished = false;
    request.on("data", (chunk: Buffer) => {
      if (finished) return;
      size += chunk.length;
      // Answer now, then keep discarding the rest (bounded by requestTimeout) so the client sees the 413 rather than a reset.
      if (size > MAX_BODY_BYTES) { finished = true; chunks.length = 0; this.reply(response, 413, "Too large", "text/plain; charset=utf-8", { Connection: "close" }); return; }
      chunks.push(chunk);
    });
    request.on("end", () => {
      if (finished) return;
      finished = true;
      try {
        const op = parseOp(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        if (!this.mirror || this.mirror.meta.draftId !== op.draftId) return this.reply(response, 409, "Stale drawing");
        if (op.kind === "stroke" || op.kind === "undo" || op.kind === "clear") {
          if (this.applied.has(op.id)) return this.reply(response, 204);
          this.applied.add(op.id);
          if (this.applied.size > REMEMBERED_OPS) this.applied.delete(this.applied.values().next().value!);
          this.expectAnswer(OP_ANSWER_MS);
        }
        this.options.emit("tablet-op", op);
        this.reply(response, 204);
      } catch { this.reply(response, 400, "Invalid operation"); }
    });
  }
}
