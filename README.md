# hocuspocus-do

[Hocuspocus](https://github.com/ueberdosis/hocuspocus) – the collaboration
backend for [Yjs](https://github.com/yjs/yjs) – running on Cloudflare
[Durable Objects](https://developers.cloudflare.com/durable-objects/).

It reuses the upstream `@hocuspocus/server` core **unchanged** and replaces only
its transport layer: the Node-specific `Server` class (HTTP + `crossws`) is
swapped for a Durable Object that bridges Cloudflare WebSockets to Hocuspocus'
transport-agnostic `handleConnection` entry point. The protocol, hook system and
Yjs sync/awareness handling are exactly upstream's, so it stays compatible as
Hocuspocus evolves.

There's a live collaborative-editor demo with a built-in Durable Object
inspector — deploy your own copy in a couple of minutes (see below).

## How it works

Hocuspocus is already cleanly layered. The `Hocuspocus` orchestrator – document
lifecycle, the `Connection`/`ClientConnection`/`Document` classes, the Yjs
sync/awareness protocol and the full hook system – knows nothing about the
transport. The only coupling point is:

```ts
hocuspocus.handleConnection(ws: WebSocketLike, request: Request): ClientConnection
```

`WebSocketLike` is intentionally minimal (`{ send, close, readyState }`), which a
Cloudflare Durable Object server WebSocket satisfies directly. So the port is a
single file:

- **`src/HocuspocusDurableObject.ts`** – on a WebSocket upgrade, creates a
  `WebSocketPair`, accepts the server end, hands it to `handleConnection`, and
  forwards `message`/`close` events to the returned `ClientConnection`. Also
  exposes a JSON inspector at `?inspect`.
- **`src/index.ts`** – Worker entry. Routes one room per DO by URL path and
  forwards the request to the DO stub.

Because Hocuspocus multiplexes documents over a single connection (the document
name travels in-band), a single DO can serve multiple documents. In production
you typically shard by putting the room in the path: `wss://host/<room>`.

The design trade-offs (why a wrapper rather than a fork, why SQLite-backed DOs,
why standard WebSockets over Hibernation) are written up in
[`DECISIONS.md`](./DECISIONS.md).

## Deploy to your own Cloudflare account

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/MattieTK/hocuspocus-do)

The button deploys the **collaboration backend** to your
account — a WebSocket Yjs server with no UI. The Durable Object is SQLite-backed,
so it works on the **free plan**.

Or do it manually:

```bash
git clone https://github.com/MattieTK/hocuspocus-do
cd hocuspocus-do
pnpm install
pnpm cf auth login      # authenticate against your own account
pnpm deploy             # deploys the backend (cloudflare.config.ts)
pnpm demo:deploy        # builds + deploys the full editor demo (--mode demo)
```

`pnpm deploy` gives you a backend at `https://hocuspocus-do.<your-subdomain>.workers.dev`.
`pnpm demo:deploy` gives you the editor demo at
`https://hocuspocus-do-demo.<your-subdomain>.workers.dev`. Rename the workers in
`cloudflare.config.ts` if you like; nothing is tied to a specific account.

## Use it as a backend

Connect with any Yjs/Hocuspocus client:

```ts
import { HocuspocusProvider } from "@hocuspocus/provider";

const provider = new HocuspocusProvider({
  url: "wss://hocuspocus-do.<your-subdomain>.workers.dev/my-room",
  name: "my-document",
});
```

## Persistence

Each document is saved to its Durable Object's own SQLite database, so an idle
room comes back after the object is evicted or restarted. This is on by default
and needs no setup.

To add your own hooks or extensions, subclass the Durable Object and export your
class from the Worker in its place. Persistence stays on:

```ts
import { HocuspocusDurableObject as Base } from "./HocuspocusDurableObject.ts";

export class HocuspocusDurableObject extends Base {
  constructor(state: DurableObjectState, env: unknown) {
    super(state, env, {
      // Runs after the saved document has loaded.
      async onLoadDocument({ document }) {
        const body = document.getText("body");
        if (body.length === 0) body.insert(0, "Welcome!");
      },
    });
  }
}
```

If you seed documents in `onLoadDocument`, only do it when they are empty, as
above. The saved state is already there, and would otherwise be seeded again on
every load.

Saved documents are kept until you delete them; nothing expires them. To keep
documents in memory only, or to use a different store, remove
`sqlitePersistence(state.storage)` from `src/HocuspocusDurableObject.ts`.

### What is durable, and when

An edit is durable once `afterStoreDocument` runs. Hocuspocus decides when to
save:

- **When the last client disconnects**, it saves pending edits straight away.
- **While anyone is connected**, it saves 2 seconds after the last edit
  (`debounce`). During continuous editing it saves at least every 12 seconds
  (`maxDebounce` + `debounce`). A crash or deploy in that window loses the
  unsaved edits on the server.

Clients are not told when an edit is saved. `hasUnsyncedChanges === false` only
means the server has applied it in memory. A client that still has the document
open sends any missing edits when it reconnects.

If a save fails, Hocuspocus logs the error and doesn't retry until the next edit.
If the last client leaves before then, the unsaved edits are lost.

Lower `debounce` and `maxDebounce` to shorten the window. Each save rewrites the
whole document, so this writes more rows.

## The TipTap demo

A browser-based collaborative editor that runs against this backend:

```bash
pnpm demo        # builds the frontend and starts cf dev on :8787
```

Open <http://localhost:8787>, click **New room**, then open the link in another
tab and type — edits sync live through a Durable Object, with collaboration
cursors. Each room is its own DO (`/rooms/<room>`).

Expand **Durable Object contents** to watch the DO's own server-side state — its
loaded documents, connection counts, the Yjs content and live awareness —
update as you edit. That panel is backed by the DO's `?inspect` endpoint.

The demo (`demo/`) is a Vite-built [TipTap](https://tiptap.dev) editor using the
`Collaboration` and `CollaborationCursor` extensions over a `HocuspocusProvider`,
served as static assets by the Worker (the `demo` mode of `cloudflare.config.ts`);
WebSocket upgrades fall through to the DO.

## Project structure

```
src/
  index.ts                    Worker entry — routes a room per DO
  HocuspocusDurableObject.ts  the DO transport + ?inspect endpoint
  sqlitePersistence.ts        saves documents to the DO's SQLite database
demo/                         Vite + TipTap collaborative editor
test/                         Hocuspocus test suite, ported to run on the DO
patches/                      a 3-line patch to @hocuspocus/server (see below)
cloudflare.config.ts          Worker config for cf: the backend, or the demo
                              with `--mode demo` (static assets + DO)
vite.config.mts               builds the Worker for `cf dev`/`cf build`/`cf deploy`
wrangler.jsonc                Wrangler config, read by the test suite
```

## Testing

```bash
pnpm test       # vitest, runs inside workerd
```

The suite (`test/`) is ported from Hocuspocus' own `tests/server`. It runs
inside `workerd` via `@cloudflare/vitest-pool-workers`, connecting the real
`@hocuspocus/provider` client through a bridge WebSocket to the Durable Object.
Per-test hooks are injected into the live instance with `runInDurableObject`,
which works because the test and the DO share an isolate. See `test/helpers.ts`.

`test/sqlitePersistence.test.ts` is specific to this repo: it restarts the
Durable Object between clients to check that documents survive.

## A note on the dependency patch

`@hocuspocus/server`'s package barrel re-exports its Node `Server` class, which
imports `node:http`/`crossws`, and `DirectConnection` imports `URLSearchParams`
from `node:url` (not a named ESM export under workerd). Bundlers like `wrangler`
tree-shake the dead Node transport away, but stricter loaders don't. A small
`pnpm` patch (`patches/`) neutralises those transport-only imports — it never
touches protocol or hook logic. Rationale in [`DECISIONS.md`](./DECISIONS.md).

## Status and limitations

- Standard (non-hibernating) WebSockets. The DO stays in memory while
  connections are open; WebSocket Hibernation is not yet used.
- A crash can lose the last few seconds of edits while clients are connected. See
  [what is durable, and when](#what-is-durable-and-when).
- The demo's `?inspect` endpoint is unauthenticated by design (it's a demo).
  Gate it before exposing real data.

## Acknowledgements

Built on [Hocuspocus](https://github.com/ueberdosis/hocuspocus) by ueberdosis,
[Yjs](https://github.com/yjs/yjs), and [TipTap](https://tiptap.dev).

## License

[MIT](./LICENSE)
