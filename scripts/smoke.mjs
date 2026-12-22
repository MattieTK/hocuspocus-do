// End-to-end smoke test: two real @hocuspocus/provider clients sync a Yjs
// document through the Durable Object running under `wrangler dev`.
import { HocuspocusProvider } from "@hocuspocus/provider";
import WebSocket from "ws";
import * as Y from "yjs";

const URL = "ws://localhost:8787";
// Documents are persisted, so use a new one for each run.
const NAME = `smoke-doc-${Date.now()}`;

const mkProvider = (doc, label) =>
  new HocuspocusProvider({
    url: URL,
    name: NAME,
    document: doc,
    WebSocketPolyfill: WebSocket,
    onSynced: () => console.log(`[${label}] synced`),
    onStatus: ({ status }) => console.log(`[${label}] status: ${status}`),
  });

const docA = new Y.Doc();
const docB = new Y.Doc();

const a = mkProvider(docA, "A");
const b = mkProvider(docB, "B");

// Wait for both to connect + sync, then mutate on A and read on B.
await new Promise((r) => setTimeout(r, 1500));

docA.getArray("items").insert(0, ["hello", "from", "A"]);
console.log("[A] wrote:", docA.getArray("items").toArray());

await new Promise((r) => setTimeout(r, 1000));

const seenByB = docB.getArray("items").toArray();
console.log("[B] sees:", seenByB);

const ok = JSON.stringify(seenByB) === JSON.stringify(["hello", "from", "A"]);
console.log(ok ? "\n✅ SYNC OK — change propagated A -> DO -> B" : "\n❌ SYNC FAILED");

a.destroy();
b.destroy();
process.exit(ok ? 0 : 1);
