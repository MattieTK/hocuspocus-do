import { defineConfig } from "vite";

// Builds the demo SPA into ../public, which the demo Worker (`--mode demo`)
// serves as static assets. WebSocket requests (/rooms/*) fall through to the
// Worker → DO.
export default defineConfig({
  root: import.meta.dirname,
  base: "/",
  build: {
    outDir: new URL("../public/", import.meta.url).pathname,
    emptyOutDir: true,
  },
  resolve: {
    // Ensure a single instance of Yjs/ProseMirror across TipTap, y-prosemirror
    // and the provider — duplicates break collaboration ("Yjs was already
    // imported") and ProseMirror plugin identity.
    dedupe: [
      "yjs",
      "y-prosemirror",
      "@tiptap/pm",
      "prosemirror-state",
      "prosemirror-view",
      "prosemirror-model",
    ],
  },
});
