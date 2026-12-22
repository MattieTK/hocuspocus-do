import { Hocuspocus } from "@hocuspocus/server";
import type { Configuration, WebSocketLike } from "@hocuspocus/server";
import * as Y from "yjs";
import { sqlitePersistence } from "./sqlitePersistence.ts";

/**
 * Durable Object transport for Hocuspocus.
 *
 * This replaces the Node-specific `Server.ts` from `@hocuspocus/server`.
 * Everything below the transport (the `Hocuspocus` orchestrator, the
 * `ClientConnection`/`Connection`/`Document` classes, the Yjs sync/awareness
 * protocol and the full hook system) is reused unchanged from the upstream
 * package. The only thing we provide here is the bridge between a Cloudflare
 * WebSocket and Hocuspocus' transport-agnostic `handleConnection` entry point.
 *
 * One DO instance hosts one `Hocuspocus` instance. Because Hocuspocus itself
 * multiplexes multiple documents over a single connection (the document name
 * is carried in-band in each message), a single DO can serve several documents.
 * In production you would typically route one room per DO via the URL path; see
 * the Worker entry in `index.ts`.
 *
 * Documents are saved to the DO's own SQLite database, so a room survives the
 * DO being evicted or restarted.
 */
export class HocuspocusDurableObject {
  private hocuspocus: Hocuspocus;

  /**
   * Map from the accepted server-side WebSocket to the ClientConnection that
   * Hocuspocus created for it, so we can forward `message`/`close` events.
   */
  private connections = new WeakMap<
    WebSocket,
    ReturnType<Hocuspocus["handleConnection"]>
  >();

  constructor(
    state: DurableObjectState,
    _env: unknown,
    configuration?: Partial<Configuration>,
  ) {
    this.hocuspocus = new Hocuspocus({
      // Silence the Node startup screen path; irrelevant in a Worker.
      quiet: true,
      ...configuration,
      // Added to the caller's extensions rather than overridable by them, so
      // adding an unrelated extension can't silently turn persistence off.
      extensions: [
        sqlitePersistence(state.storage),
        ...(configuration?.extensions ?? []),
      ],
    });
  }

  /** Expose the underlying instance for advanced use / direct connections. */
  get instance(): Hocuspocus {
    return this.hocuspocus;
  }

  /**
   * A JSON snapshot of everything this DO currently holds: each loaded
   * document, how many clients are connected to it, the Yjs document content as
   * the server sees it, and the live awareness (presence) states. Used by the
   * demo's "Durable Object contents" inspector.
   */
  inspect() {
    const documents = [];
    for (const [name, doc] of this.hocuspocus.documents) {
      // doc.toJSON() renders top-level Array/Map/Text fine, but a type that
      // arrived purely via applyUpdate and was never materialised with a
      // concrete constructor (e.g. the XmlFragment "default" that ProseMirror/
      // TipTap use — the server never calls doc.getXmlFragment itself) stays
      // generic and serialises to {}. doc.toJSON() and reading doc.share are
      // both non-mutating, so use them for the base view; then for any empty
      // key, render its XML from a *throwaway snapshot* so the coercion to
      // XmlFragment never touches the live document (which would risk
      // corrupting sync).
      let content: Record<string, unknown> = {};
      try {
        content = { ...(doc.toJSON() as Record<string, unknown>) };
        const keys = new Set<string>([
          ...doc.share.keys(),
          ...Object.keys(content),
        ]);
        let snapshot: Y.Doc | undefined;
        for (const key of keys) {
          const value = content[key];
          const isEmpty =
            value === undefined ||
            value === "" ||
            (value !== null &&
              typeof value === "object" &&
              Object.keys(value as object).length === 0);
          if (!isEmpty) continue;
          if (!snapshot) {
            snapshot = new Y.Doc();
            Y.applyUpdate(snapshot, Y.encodeStateAsUpdate(doc));
          }
          try {
            const xml = snapshot.getXmlFragment(key).toString();
            if (xml !== "") content[key] = xml;
          } catch {
            // not an XmlFragment; leave the generic value as-is
          }
        }
      } catch (error) {
        content = { _error: String(error) };
      }

      const awareness: Array<{ clientId: number; state: unknown }> = [];
      try {
        for (const [clientId, state] of doc.awareness.getStates()) {
          awareness.push({ clientId, state });
        }
      } catch {
        // awareness may be unavailable mid-teardown
      }

      documents.push({
        name,
        connections: doc.getConnectionsCount(),
        content,
        awareness,
      });
    }

    return {
      documentCount: this.hocuspocus.getDocumentsCount(),
      connectionCount: this.hocuspocus.getConnectionsCount(),
      documents,
    };
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (request.headers.get("Upgrade") !== "websocket") {
      // Inspector endpoint: a live view of the DO's server-side state.
      if (url.searchParams.has("inspect")) {
        return Response.json(this.inspect(), {
          headers: { "Cache-Control": "no-store" },
        });
      }

      // Mirror Hocuspocus' default HTTP response for other non-WS requests.
      return new Response("Welcome to Hocuspocus!", {
        status: 200,
        headers: { "Content-Type": "text/plain" },
      });
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    // Accept the server end so we can listen for events on this side.
    server.accept();

    // Hhand the socket to Hocuspocus. A Cloudflare WebSocket already
    // satisfies WebSocketLike ({ send, close, readyState }).
    const clientConnection = this.hocuspocus.handleConnection(
      server as unknown as WebSocketLike,
      request,
    );
    this.connections.set(server, clientConnection);

    server.addEventListener("message", (event) => {
      const data = event.data;
      // Hocuspocus speaks binary (Yjs/lib0). Normalise to Uint8Array.
      const bytes =
        typeof data === "string"
          ? new TextEncoder().encode(data)
          : new Uint8Array(data as ArrayBuffer);
      clientConnection.handleMessage(bytes);
    });

    server.addEventListener("close", (event) => {
      clientConnection.handleClose({
        code: event.code,
        reason: event.reason,
      } as CloseEvent);
      this.connections.delete(server);
    });

    server.addEventListener("error", () => {
      clientConnection.handleClose();
      this.connections.delete(server);
    });

    return new Response(null, {
      status: 101,
      webSocket: client,
    });
  }
}
