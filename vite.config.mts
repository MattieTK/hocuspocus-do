import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

// Builds the Worker for `cf dev`, `cf build` and `cf deploy`. The demo frontend
// has its own Vite config (demo/vite.config.ts), which builds into ./public.
export default defineConfig(({ mode }) => ({
  plugins: [cloudflare()],
  // Only the demo (`--mode demo`) serves ./public as static assets. Vite would
  // otherwise pick up ./public by default and ship the demo with the backend.
  publicDir: mode === "demo" ? "public" : false,
  // Same port as `wrangler dev`, which scripts/smoke.mjs connects to.
  server: { port: 8787 },
}));
