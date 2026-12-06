import nacl from "tweetnacl";
import { EncryptedChannel, type BoxFrame } from "./crypto";
import {
  decodeBase64,
  encodeBase64,
  validateEndpoint,
  type PairingCode,
  type SavedComputer,
} from "./pairing";

export type ConnectionStatus = "connecting" | "connected" | "disconnected";
type Socket = Pick<
  WebSocket,
  | "send"
  | "close"
  | "readyState"
  | "onopen"
  | "onmessage"
  | "onerror"
  | "onclose"
>;
type Payload = { type: string; [key: string]: unknown };
type Pending = {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};
export class RpcError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

/** Every reconnect gets fresh keys. Mutations are never replayed automatically. */
export class MobileTransport {
  private socket?: Socket;
  private channel?: EncryptedChannel;
  private requests = new Map<string, Pending>();
  private sequence = 0;
  private handshake?: Pending;
  private disposed = false;

  constructor(
    private randomBytes: (length: number) => Uint8Array,
    private socketFactory: (url: string) => Socket = (url) =>
      new (
        WebSocket as unknown as new (
          url: string,
          protocols: undefined,
          options: { headers: Record<string, string> },
        ) => WebSocket
      )(url, undefined, { headers: { Origin: "learnharness://mobile" } }),
    private onStatus: (
      status: ConnectionStatus,
      error?: string,
    ) => void = () => {},
  ) {}

  async connect(computer: SavedComputer | PairingCode): Promise<SavedComputer> {
    this.disconnect();
    this.disposed = false;
    this.onStatus("connecting");
    const endpoint = validateEndpoint(computer.endpoint);
    const secret = this.randomBytes(32);
    const pair = nacl.box.keyPair.fromSecretKey(secret);
    const clientNonce = this.randomBytes(32);
    const socket = this.socketFactory(endpoint);
    this.socket = socket;
    return new Promise<SavedComputer>((resolve, reject) => {
      const timer = setTimeout(
        () =>
          this.fail(
            new Error(
              "Cannot reach your computer. Keep LearnHarness open and connect both devices to the same Wi-Fi or Tailscale.",
            ),
          ),
        12000,
      );
      this.handshake = {
        timer,
        resolve: (value) => resolve(value as SavedComputer),
        reject,
      };
      socket.onopen = () => {
        if (this.socket !== socket || this.disposed) return;
        try {
          socket.send(
            JSON.stringify({
              type: "hello",
              publicKey: encodeBase64(pair.publicKey),
              nonce: encodeBase64(clientNonce),
            }),
          );
        } catch {
          this.fail(
            new Error("The connection closed before pairing completed."),
          );
        }
      };
      socket.onmessage = (event) => {
        if (this.socket !== socket || this.disposed) return;
        try {
          if (
            typeof event.data !== "string" ||
            event.data.length > 12 * 1024 * 1024
          )
            throw new Error("Invalid computer response.");
          const frame = JSON.parse(event.data) as Payload;
          if (!this.channel) {
            if (frame.type !== "ready" || typeof frame.nonce !== "string")
              throw new Error(
                "The computer did not complete a secure connection.",
              );
            this.channel = new EncryptedChannel(
              secret,
              decodeBase64(computer.publicKey, 32),
              clientNonce,
              decodeBase64(frame.nonce, 32),
            );
            secret.fill(0);
            this.send(
              "ticket" in computer
                ? {
                    type: "pair",
                    ticket: computer.ticket,
                    name: "LearnHarness on iPhone",
                  }
                : { type: "auth", token: computer.token },
            );
            return;
          }
          const message = this.channel.open(
            frame as unknown as BoxFrame,
          ) as Payload;
          if (message.type === "error")
            throw new Error(
              typeof message.message === "string"
                ? message.message
                : "The computer rejected this connection.",
            );
          if (this.handshake) {
            if (
              !["paired", "authenticated"].includes(message.type) ||
              typeof message.deviceId !== "string"
            )
              throw new Error("Invalid pairing confirmation.");
            const token =
              message.type === "paired"
                ? message.token
                : "token" in computer
                  ? computer.token
                  : undefined;
            if (typeof token !== "string" || !token)
              throw new Error("Invalid pairing credential.");
            const saved = {
              endpoint,
              publicKey: computer.publicKey,
              name: computer.name,
              token,
              deviceId: message.deviceId,
            };
            clearTimeout(this.handshake.timer);
            this.handshake.resolve(saved);
            this.handshake = undefined;
            this.onStatus("connected");
          } else if (
            message.type === "response" &&
            typeof message.id === "string"
          ) {
            const pending = this.requests.get(message.id);
            if (!pending) return;
            clearTimeout(pending.timer);
            this.requests.delete(message.id);
            const status = Number(message.status);
            if (status >= 200 && status < 300) pending.resolve(message.body);
            else {
              const body = message.body as { error?: string } | undefined;
              pending.reject(
                new RpcError(
                  body?.error || "The request could not be completed.",
                  status,
                ),
              );
            }
          }
        } catch (error) {
          this.fail(
            error instanceof Error
              ? error
              : new Error("Secure connection failed."),
          );
        }
      };
      socket.onerror = () => {
        if (this.socket === socket)
          this.fail(
            new Error(
              "Connection lost. Your unsent text is saved on this phone.",
            ),
          );
      };
      socket.onclose = () => {
        if (this.socket === socket)
          this.fail(
            new Error(
              "Computer disconnected. Reconnect when it is awake and LearnHarness is open.",
            ),
          );
      };
    });
  }

  private send(payload: unknown) {
    if (!this.channel || this.socket?.readyState !== 1)
      throw new Error("Connect to your computer first.");
    this.socket.send(JSON.stringify(this.channel.seal(payload)));
  }

  request<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    if (!/^\/api\/mobile\/chats(?:\/[A-Za-z0-9_-]+)?$/.test(path))
      return Promise.reject(new Error("Unsupported mobile request."));
    const id = String(++this.sequence);
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.requests.delete(id);
        reject(
          new Error(
            method === "POST"
              ? "No confirmation received. Your draft is saved. Refresh the session before sending again."
              : "The computer took too long to respond.",
          ),
        );
      }, 20000);
      this.requests.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      });
      try {
        this.send({
          type: "request",
          id,
          method,
          path,
          ...(body === undefined ? {} : { body }),
        });
      } catch (error) {
        clearTimeout(timer);
        this.requests.delete(id);
        reject(error);
      }
    });
  }

  private fail(error: Error) {
    const socket = this.socket;
    this.socket = undefined;
    this.channel = undefined;
    if (this.handshake) {
      clearTimeout(this.handshake.timer);
      this.handshake.reject(error);
      this.handshake = undefined;
    }
    for (const pending of this.requests.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.requests.clear();
    socket?.close();
    if (!this.disposed) this.onStatus("disconnected", error.message);
  }
  disconnect() {
    this.disposed = true;
    this.fail(new Error("Connection closed."));
  }
}
