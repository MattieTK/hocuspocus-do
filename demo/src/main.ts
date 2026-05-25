import { HocuspocusProvider } from "@hocuspocus/provider";
import { Editor } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import CollaborationCursor from "@tiptap/extension-collaboration-cursor";
import Placeholder from "@tiptap/extension-placeholder";
import StarterKit from "@tiptap/starter-kit";

// Room is taken from ?room=, defaulting to "demo". The WebSocket path
// (/rooms/<room>) is routed by the Worker to a dedicated Durable Object, so two
// tabs on the same room share a DO and sync; different rooms are isolated.
const room = new URLSearchParams(location.search).get("room") || "demo";
const wsProtocol = location.protocol === "https:" ? "wss" : "ws";
const url = `${wsProtocol}://${location.host}/rooms/${encodeURIComponent(room)}`;

document.getElementById("room")!.textContent = room;

const provider = new HocuspocusProvider({ url, name: room });

// A random identity so collaboration cursors are distinguishable.
const palette = ["#2d6cdf", "#2f9e44", "#e8590c", "#9c36b5", "#0c8599", "#e03131"];
const user = {
  name: `User ${Math.floor(Math.random() * 1000)}`,
  color: palette[Math.floor(Math.random() * palette.length)],
};

const editor = new Editor({
  element: document.getElementById("editor")!,
  extensions: [
    // Collaboration provides undo/redo via Yjs, so disable StarterKit history.
    StarterKit.configure({ history: false }),
    Collaboration.configure({ document: provider.document }),
    CollaborationCursor.configure({ provider, user }),
    Placeholder.configure({
      placeholder: "Start typing — open this page in another tab to collaborate…",
    }),
  ],
  autofocus: "end",
});

// --- Connection status UI -------------------------------------------------
const dot = document.getElementById("dot")!;
const statusEl = document.getElementById("status")!;
const peersEl = document.getElementById("peers")!;

provider.on("status", ({ status }: { status: string }) => {
  statusEl.textContent = status;
  dot.className = status === "connected" ? "dot connected" : "dot";
});

provider.on("synced", () => {
  statusEl.textContent = "synced";
  dot.className = "dot synced";
});

const updatePeers = () => {
  const count = provider.awareness?.getStates().size ?? 0;
  peersEl.textContent = count > 0 ? `· ${count} editing` : "";
};
provider.awareness?.on("change", updatePeers);
updatePeers();

// --- Room actions ---------------------------------------------------------
// Generate a short, readable, shareable room name (adjective-noun-number).
const adjectives = ["brisk", "calm", "lush", "bold", "swift", "keen", "warm", "vivid"];
const nouns = ["otter", "maple", "harbour", "comet", "willow", "falcon", "ember", "delta"];
const pick = <T>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)];
const generateRoom = () =>
  `${pick(adjectives)}-${pick(nouns)}-${Math.floor(Math.random() * 1000)}`;

document.getElementById("new-room")!.addEventListener("click", () => {
  location.href = `${location.pathname}?room=${generateRoom()}`;
});

const copyBtn = document.getElementById("copy-link") as HTMLButtonElement;
copyBtn.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(location.href);
    const original = copyBtn.textContent;
    copyBtn.textContent = "Copied!";
    setTimeout(() => {
      copyBtn.textContent = original;
    }, 1200);
  } catch {
    // Clipboard API may be unavailable (e.g. non-secure context); ignore.
  }
});

// --- Durable Object inspector ---------------------------------------------
// Fetches the DO's own server-side state (its loaded documents, connection
// counts, the Yjs content as the DO holds it, and awareness) and renders it as
// a nested accordion that refreshes whenever the app changes.
interface InspectDoc {
  name: string;
  connections: number;
  content: unknown;
  awareness: Array<{ clientId: number; state: unknown }>;
}
interface InspectState {
  documentCount: number;
  connectionCount: number;
  documents: InspectDoc[];
}

const inspectorEl = document.getElementById("inspector")!;
const inspectUrl = `/rooms/${encodeURIComponent(room)}?inspect`;

// Remember which <details> the user has opened so refreshes don't collapse them.
const openKeys = new Set<string>(["__root__"]);
inspectorEl.addEventListener(
  "toggle",
  (event) => {
    const target = event.target as HTMLDetailsElement;
    const key = target.dataset?.key;
    if (!key) return;
    if (target.open) openKeys.add(key);
    else openKeys.delete(key);
  },
  true,
);

const field = (label: string, value: unknown): HTMLElement => {
  const wrap = document.createElement("div");
  wrap.className = "field";
  const head = document.createElement("div");
  head.className = "field-label";
  head.textContent = label;
  const pre = document.createElement("pre");
  pre.textContent =
    typeof value === "string" ? value : JSON.stringify(value, null, 2);
  wrap.append(head, pre);
  return wrap;
};

const renderInspector = (state: InspectState) => {
  const root = document.createElement("details");
  root.className = "ins-root";
  root.dataset.key = "__root__";
  root.open = openKeys.has("__root__");
  const summary = document.createElement("summary");
  summary.innerHTML = `Durable Object contents <span class="badge">${state.documentCount} doc${state.documentCount === 1 ? "" : "s"} · ${state.connectionCount} connection${state.connectionCount === 1 ? "" : "s"}</span>`;
  root.append(summary);

  if (state.documents.length === 0) {
    const empty = document.createElement("p");
    empty.className = "ins-empty";
    empty.textContent = "No documents loaded yet.";
    root.append(empty);
  }

  for (const doc of state.documents) {
    const dd = document.createElement("details");
    dd.className = "ins-doc";
    dd.dataset.key = `doc:${doc.name}`;
    dd.open = openKeys.has(dd.dataset.key);
    const ds = document.createElement("summary");
    ds.innerHTML = `document <code>${doc.name}</code> <span class="badge">${doc.connections} client${doc.connections === 1 ? "" : "s"} · ${doc.awareness.length} present</span>`;
    dd.append(
      ds,
      field("content (Yjs → JSON)", doc.content),
      field("awareness", doc.awareness),
    );
    root.append(dd);
  }

  inspectorEl.replaceChildren(root);
};

let inspectTimer: ReturnType<typeof setTimeout> | undefined;
const refreshInspector = async () => {
  try {
    const res = await fetch(inspectUrl, { cache: "no-store" });
    if (res.ok) renderInspector(await res.json());
  } catch {
    // transient; the next trigger will retry
  }
};
const scheduleInspect = () => {
  clearTimeout(inspectTimer);
  inspectTimer = setTimeout(refreshInspector, 200);
};

// Refresh on anything that changes the DO: sync, document edits (local or
// remote, both arrive as Yjs updates), and presence changes. A slow interval
// catches anything that slips through (e.g. a peer disconnecting).
provider.on("synced", scheduleInspect);
provider.document.on("update", scheduleInspect);
provider.awareness?.on("change", scheduleInspect);
setInterval(scheduleInspect, 3000);
scheduleInspect();

// Expose for quick console poking during manual testing.
Object.assign(window as unknown as Record<string, unknown>, { editor, provider });
