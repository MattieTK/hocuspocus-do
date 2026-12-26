import { bindings, defineConfig, exports } from "cf/config";

// Two Workers share this config:
// - the collaboration backend (`hocuspocus-do`), the default;
// - the TipTap editor demo (`hocuspocus-do-demo`), selected with `--mode demo`.
//   It serves the frontend built into ./public as static assets (see
//   vite.config.mts); other requests, including the /rooms/* WebSocket
//   upgrades, reach the Worker.
export default defineConfig((ctx) => {
  const name = ctx.mode === "demo" ? "hocuspocus-do-demo" : "hocuspocus-do";

  return {
    worker: {
      name,
      compatibilityDate: "2025-05-01",
      compatibilityFlags: ["nodejs_compat"],
      entrypoint: "src/index.ts",
      env: {
        HOCUSPOCUS: bindings.durableObject({
          worker: name,
          exportName: "HocuspocusDurableObject",
        }),
      },
      exports: {
        // SQLite-backed Durable Object (created with `new_sqlite_classes` under
        // Wrangler), available on the free plan. Documents are saved to its
        // database.
        HocuspocusDurableObject: exports.durableObject({
          storage: "sqlite",
        }),
      },
    },
  };
});
