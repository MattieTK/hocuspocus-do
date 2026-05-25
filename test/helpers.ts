import { env, runInDurableObject as runInDurableObjectTyped } from "cloudflare:test";

// The generic signature of runInDurableObject tries to resolve the DO class
// from the stub, which trips TS2589 (excessively deep) against the Hocuspocus
// types. We only ever poke `.instance`, so use a loosened signature.
const runInDurableObject: (
  stub: DurableObjectStub,
  cb: (instance: any, state: DurableObjectState) => unknown,
) => Promise<any> = runInDurableObjectTyped as any;
import {
  HocuspocusProvider,
  type HocuspocusProviderConfiguration,
} from "@hocuspocus/provider";
import type { Configuration } from "@hocuspocus/server";

/**
 * Test harness that mirrors Hocuspocus' own `tests/utils` helpers, but targets
 * a Durable Object instead of a Node HTTP server.
 *
 * Upstream, `newHocuspocus()` boots a `Server` and returns its `webSocketURL`,
 * and `newHocuspocusProvider()` connects a real provider to it. Here we do the
 * equivalent: pick a fresh DO per test, inject the test's hook configuration
 * into the live Hocuspocus instance via `runInDurableObject` (same isolate, so
 * closures work), and connect a real provider through a bridge WebSocket.
 */

interface Env {
  HOCUSPOCUS: DurableObjectNamespace;
}

const testEnv = env as Env;

let counter = 0;
const uniqueRoom = () => `test-room-${Date.now()}-${counter++}`;

/**
 * Boot a fresh DO-hosted Hocuspocus with the given configuration and return a
 * stub plus a bridged WebSocket class bound to it.
 */
export const newHocuspocus = async (
  configuration: Partial<Configuration> = {},
) => {
  const room = uniqueRoom();
  const id = testEnv.HOCUSPOCUS.idFromName(room);
  const stub = testEnv.HOCUSPOCUS.get(id);

  // Inject hooks into the live instance before any connection is opened.
  await runInDurableObject(stub, (doInstance: any): void => {
    doInstance.instance.configure(configuration);
  });

  return { stub, room, WebSocketPolyfill: createBridge(stub) };
};

/**
 * Read or assert against the live Hocuspocus instance inside the DO. Mirrors
 * upstream tests that call `server.getConnectionsCount()` etc. directly.
 */
export const inspectServer = <T>(
  server: Awaited<ReturnType<typeof newHocuspocus>>,
  fn: (hocuspocus: any) => T,
): Promise<T> => runInDurableObject(server.stub, (doInstance: any) => fn(doInstance.instance));

/**
 * Connect a real `@hocuspocus/provider` to a DO-hosted Hocuspocus.
 */
const openProviders = new Set<HocuspocusProvider>();

export const newHocuspocusProvider = (
  server: Awaited<ReturnType<typeof newHocuspocus>>,
  options: Partial<HocuspocusProviderConfiguration> = {},
): HocuspocusProvider => {
  const provider = new HocuspocusProvider({
    // Note: do NOT pass `websocketProvider: undefined` — the provider spreads
    // the config over the websocketProvider it just created, nulling it.
    url: `ws://test/${server.room}`,
    name: "hocuspocus-test",
    WebSocketPolyfill: server.WebSocketPolyfill,
    quiet: true,
    ...options,
    // WebSocketPolyfill is accepted at runtime (forwarded to the internal
    // websocket provider) but isn't on the HocuspocusProvider config type.
  } as unknown as HocuspocusProviderConfiguration);
  openProviders.add(provider);
  return provider;
};

/**
 * Destroy every provider opened during a test. Call from `afterEach` so ping
 * timers and WebSockets don't leak into the next test.
 */
export const cleanupProviders = () => {
  for (const provider of openProviders) {
    try {
      provider.destroy();
    } catch {
      // already destroyed
    }
  }
  openProviders.clear();
};

/**
 * A WebSocket-compatible class the provider can `new` up, bridging to the DO's
 * `fetch()` WebSocket upgrade within the same workerd isolate.
 */
function createBridge(stub: DurableObjectStub) {
  return class BridgedWebSocket {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;

    url: string;
    binaryType = "arraybuffer";
    identifier?: number;
    readyState = 0;

    private socket: WebSocket | null = null;
    private listeners: Record<string, Set<(event: any) => void>> = {
      message: new Set(),
      open: new Set(),
      close: new Set(),
      error: new Set(),
    };
    private sendQueue: Array<string | ArrayBufferLike | ArrayBufferView> = [];

    constructor(url: string) {
      this.url = url;
      void this.connect(url);
    }

    private async connect(url: string) {
      try {
        const httpUrl = url.replace(/^ws/, "http");
        const res = await stub.fetch(httpUrl, {
          headers: { Upgrade: "websocket" },
        });
        const ws = res.webSocket;
        if (!ws) {
          throw new Error(
            `Expected a WebSocket in the 101 response, got status ${res.status}`,
          );
        }
        ws.accept();
        this.socket = ws;
        this.readyState = 1;

        ws.addEventListener("message", (e) => this.emit("message", e));
        ws.addEventListener("close", (e) => {
          this.readyState = 3;
          this.emit("close", e);
        });
        ws.addEventListener("error", (e) => this.emit("error", e));

        for (const m of this.sendQueue) ws.send(m as any);
        this.sendQueue = [];

        this.emit("open", { type: "open" });
      } catch (error) {
        this.readyState = 3;
        this.emit("error", { type: "error", error, message: String(error) });
      }
    }

    addEventListener(name: string, handler: (event: any) => void) {
      (this.listeners[name] ??= new Set()).add(handler);
    }

    removeEventListener(name: string, handler: (event: any) => void) {
      this.listeners[name]?.delete(handler);
    }

    private emit(name: string, event: any) {
      this.listeners[name]?.forEach((h) => h(event));
    }

    send(data: string | ArrayBufferLike | ArrayBufferView) {
      if (this.socket && this.readyState === 1) {
        this.socket.send(data as any);
      } else {
        this.sendQueue.push(data);
      }
    }

    close(code?: number, reason?: string) {
      this.readyState = 2;
      try {
        this.socket?.close(code, reason);
      } catch {
        // socket may already be closing
      }
    }
  };
}

/** Poll an assertion until it passes or times out (mirrors upstream util). */
export const retryableAssertion = async (
  fn: () => void,
  { timeout = 5000, interval = 25 }: { timeout?: number; interval?: number } = {},
) => {
  const start = Date.now();
  let lastError: unknown;
  while (Date.now() - start < timeout) {
    try {
      fn();
      return;
    } catch (e) {
      lastError = e;
      await new Promise((r) => setTimeout(r, interval));
    }
  }
  throw lastError;
};

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
