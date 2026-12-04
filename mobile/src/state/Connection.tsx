import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AppState } from "react-native";
import * as SecureStore from "expo-secure-store";
import * as Crypto from "expo-crypto";
import { MobileTransport, type ConnectionStatus } from "../lib/transport";
import type { PairingCode, SavedComputer } from "../lib/pairing";

const STORAGE_KEY = "learnharness.computer.v1";
interface ConnectionValue {
  computer: SavedComputer | null;
  status: ConnectionStatus;
  error: string | null;
  loading: boolean;
  pair: (code: PairingCode) => Promise<void>;
  reconnect: () => Promise<void>;
  forget: () => Promise<void>;
  request: <T>(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
  ) => Promise<T>;
}
const Context = createContext<ConnectionValue | null>(null);
export function ConnectionProvider({ children }: { children: ReactNode }) {
  const [computer, setComputer] = useState<SavedComputer | null>(null);
  const [status, setStatus] = useState<ConnectionStatus>("disconnected");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const client = useRef<MobileTransport | null>(null);
  const saved = useRef<SavedComputer | null>(null);
  const generation = useRef(0);
  const [active, setActive] = useState(AppState.currentState === "active");

  const connect = useCallback(
    async (target: SavedComputer | PairingCode, persist: boolean) => {
      const attempt = ++generation.current;
      client.current?.disconnect();
      const transport = new MobileTransport(
        Crypto.getRandomBytes,
        undefined,
        (next, message) => {
          if (attempt !== generation.current) return;
          setStatus(next);
          setError(message ?? null);
        },
      );
      client.current = transport;
      try {
        const confirmed = await transport.connect(target);
        if (attempt !== generation.current) {
          transport.disconnect();
          return;
        }
        if (persist)
          await SecureStore.setItemAsync(
            STORAGE_KEY,
            JSON.stringify(confirmed),
            { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY },
          );
        saved.current = confirmed;
        setComputer(confirmed);
      } catch (e) {
        if (attempt === generation.current) {
          transport.disconnect();
          setStatus("disconnected");
          setError(e instanceof Error ? e.message : "Connection failed.");
        }
        throw e;
      }
    },
    [],
  );
  useEffect(() => {
    let cancelled = false;
    SecureStore.getItemAsync(STORAGE_KEY)
      .then((raw) => {
        if (cancelled || !raw) return;
        const value = JSON.parse(raw) as SavedComputer;
        if (
          !value.endpoint ||
          !value.publicKey ||
          !value.token ||
          !value.deviceId
        )
          throw new Error("Pair your computer again.");
        saved.current = value;
        setComputer(value);
        void connect(value, false).catch(() => {});
      })
      .catch((e) => setError(e.message))
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      // Invalidate whichever asynchronous handshake is current at unmount.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      generation.current++;
      client.current?.disconnect();
    };
  }, [connect]);
  useEffect(() => {
    const listener = AppState.addEventListener("change", (state) => {
      const foreground = state === "active";
      setActive(foreground);
      if (!foreground) {
        generation.current++;
        client.current?.disconnect();
        setStatus("disconnected");
      }
    });
    return () => listener.remove();
  }, []);
  useEffect(() => {
    if (!active || !computer || status !== "disconnected") return;
    const timer = setTimeout(() => {
      if (saved.current) void connect(saved.current, false).catch(() => {});
    }, 5000);
    return () => clearTimeout(timer);
  }, [active, computer, status, connect]);
  const reconnect = useCallback(async () => {
    if (saved.current) await connect(saved.current, false);
  }, [connect]);
  const pair = useCallback(
    (code: PairingCode) => connect(code, true),
    [connect],
  );
  const forget = useCallback(async () => {
    // Removing locally never sends an unauthenticated revoke request to a different host.
    await SecureStore.deleteItemAsync(STORAGE_KEY);
    generation.current++;
    client.current?.disconnect();
    client.current = null;
    saved.current = null;
    setComputer(null);
    setStatus("disconnected");
    setError(null);
  }, []);
  const request = useCallback(
    <T,>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> => {
      if (!client.current)
        return Promise.reject(
          new Error("Connect to your computer in Settings."),
        );
      return client.current.request<T>(method, path, body);
    },
    [],
  );
  const value = useMemo(
    () => ({
      computer,
      status,
      error,
      loading,
      pair,
      reconnect,
      forget,
      request,
    }),
    [computer, status, error, loading, pair, reconnect, forget, request],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
export function useConnection() {
  const value = useContext(Context);
  if (!value) throw new Error("ConnectionProvider missing");
  return value;
}
