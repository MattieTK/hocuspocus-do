# Design decisions

## Wrapper vs. own implementation

The brief asked, once something worked, to decide whether to build this as a
**wrapper** around Hocuspocus or as its **own implementation** that stays
permanently compatible. Having built a working version, the recommendation is a
**thin wrapper**: depend on `@hocuspocus/server`, reuse its core unchanged, and
replace only the transport.

### Why a wrapper

Hocuspocus separates transport from logic at exactly one seam. Everything except
`Server.ts` is transport-agnostic:

- `Hocuspocus` – orchestration, document map, debouncing, the entire hook system
- `ClientConnection` / `Connection` / `Document` – per-socket and per-document state
- `MessageReceiver`, `IncomingMessage`, `OutgoingMessage` – the binary protocol
- The Yjs sync and y-protocols awareness wiring

The single coupling point is `handleConnection(ws: WebSocketLike, request)`, and
`WebSocketLike` is just `{ send, close, readyState }` – a shape a Durable Object
WebSocket already has. So the port is one file (`HocuspocusDurableObject.ts`).
Reimplementing any of the above would mean re-deriving the sync protocol, the
hook ordering, the awareness rewrite logic, and the debounced store semantics –
and then tracking them as upstream evolves. The protocol is exactly where
"permanently compatible" is hard to maintain by hand, and exactly what the
wrapper gets for free.

### What this cost in practice

Two concrete frictions surfaced, both small and both informative:

1. **`node:url` named import.** `DirectConnection.ts` does
   `import { URLSearchParams } from "node:url"`. `URLSearchParams` is a global in
   Workers, but workerd's ESM `node:url` doesn't expose it as a *named* export.
   Under `wrangler` this is invisible because esbuild rewrites it via CJS
   interop; under stricter bundlers (the Vitest pool's workerd loader) it fails.

2. **Barrel coupling to the Node transport.** The package's entry re-exports
   `Server.ts`, which top-level-imports `node:http` (`createServer`) and
   `crossws/adapters/node`. `wrangler`'s esbuild tree-shakes these away because
   the `Server` class is unused (verified: 0 references in the deploy bundle).
   The Vitest pool's loader does **not** tree-shake the prebuilt dist, so those
   dead imports are evaluated and fail.

Both are addressed with a minimal patch (`patches/@hocuspocus__server@4.1.0.patch`,
via `pnpm patch`) that:

- replaces the `node:url` import with `globalThis.URLSearchParams`, and
- neutralises the `createServer`/`crossws` imports (the `Server` class stays
  defined but is never instantiated in a DO deployment).

The patch is ~3 lines and touches only transport plumbing, never protocol logic.

### The trade-off, stated plainly

- **Wrapper (chosen).** Zero protocol drift; upstream fixes and features flow
  through a version bump. Cost: a tiny patch to sever Node-transport imports,
  and the patch must be re-checked when bumping `@hocuspocus/server`.
- **Own implementation / vendored fork.** Copy the ~10 transport-agnostic source
  files and ship a barrel without `Server.ts`. No patch, bundler-agnostic, fully
  decoupled. Cost: we own the core and must port every upstream change to the
  protocol and hooks by hand – the expensive, drift-prone path.

If upstream were to publish a transport-only entry point (a subpath export that
omits `Server.ts`), the patch would disappear and the wrapper would be
friction-free. That is the cleanest long-term resolution and worth raising
upstream. Until then, the wrapper with a 3-line patch is the lower-risk option:
it keeps us byte-for-byte compatible with Hocuspocus' protocol while we own only
the transport.

## Standard WebSockets vs. Hibernation

The DO uses standard (non-hibernating) WebSockets. Hocuspocus keeps each
`Y.Doc` and its awareness state in memory in the `Document` map. DO Hibernation
evicts in-memory state between events, so adopting it would require serialising
and rehydrating the document (and re-establishing awareness) on every wake –
changing correctness assumptions the core relies on. That is a worthwhile
cost/scale optimisation but a separate piece of work, deliberately deferred.

## Persistence: on by default

`src/sqlitePersistence.ts` is a Hocuspocus extension built on the existing
`onLoadDocument` and `onStoreDocument` hooks. The transport and the protocol
don't change.

- **It is on by default.** Durable Objects are evicted when idle, so without it a
  room is lost soon after everyone leaves. The DO is already SQLite-backed, so it
  needs no extra setup. The constructor adds it alongside any extensions you
  pass, so adding one can't silently turn it off.
- **The full Yjs state is stored, not JSON.** `encodeStateAsUpdate` keeps client
  IDs, clocks and deletions, so a returning client merges with the restored
  document instead of duplicating its content.
- **Each save replaces the document's rows.** An append-only update log would
  write less per save, but needs compaction. A replaced snapshot can't grow
  without bound, and saving it again changes nothing.
- **Save timing is left to Hocuspocus.** That means there is a window in which an
  acknowledged edit is not yet durable. The README describes it.

## Routing: one room per DO

The Worker routes by URL path to a DO (`idFromName(pathname)`), while the full
multi-document Hocuspocus instance runs inside each DO. This reconciles two
models: Hocuspocus multiplexes many documents over one socket (document name
in-band), whereas the idiomatic DO model is one room per instance. Routing by
path lets production shard per room (`wss://host/<room>`) without giving up any
Hocuspocus semantics inside the DO. Clients that connect to the root path share
a single default DO.
