import { HocuspocusProvider } from "@hocuspocus/provider";
import WebSocket from "ws";
import * as Y from "yjs";
// Rooms are persisted, so use a new one for each run.
const url = `ws://localhost:8788/rooms/verify-${Date.now()}`;
const mk = (doc, label) => new HocuspocusProvider({ url, name: "verify", document: doc, WebSocketPolyfill: WebSocket, onStatus: ({status}) => console.log(`[${label}] ${status}`) });
const a = new Y.Doc(), b = new Y.Doc();
const pa = mk(a, "A"), pb = mk(b, "B");
await new Promise(r => setTimeout(r, 1500));
// Simulate TipTap editing a shared XmlFragment (what prosemirror uses)
a.getText("content").insert(0, "Hello from the editor");
await new Promise(r => setTimeout(r, 800));
const seen = b.getText("content").toString();
console.log("[B] sees:", JSON.stringify(seen));
const ok = seen === "Hello from the editor";
console.log(ok ? "✅ WS sync via /rooms/<room> OK" : "❌ FAILED");
pa.destroy(); pb.destroy(); process.exit(ok ? 0 : 1);
