import { defineWorkersConfig } from "@cloudflare/vitest-pool-workers/config";

export default defineWorkersConfig({
  test: {
    // The @hocuspocus/provider client runs inside workerd during tests. Some of
    // its deps (e.g. @lifeomic/attempt) ship as ESM that workerd can't resolve
    // directly, so have Vite pre-bundle the provider and its dependencies.
    deps: {
      optimizer: {
        ssr: {
          enabled: true,
          // Pre-bundle the provider so its nested ESM deps (e.g.
          // @lifeomic/attempt) get inlined and resolve under workerd.
          include: ["@hocuspocus/provider"],
          // ...but keep yjs/y-protocols/lib0 external so the provider and the
          // worker share a single instance. Otherwise Yjs is loaded twice and
          // its constructor/instanceof checks break ("Yjs was already imported").
          exclude: ["yjs", "y-protocols", "lib0"],
        },
      },
    },
    poolOptions: {
      workers: {
        // Run tests inside workerd, in the same isolate as the Durable Object,
        // so test-defined hook closures share a heap with the Hocuspocus
        // instance (injected via runInDurableObject).
        singleWorker: true,
        // Our DO keeps document state in memory (no DO storage), so per-test
        // isolated storage isn't needed — and disabling it avoids the
        // storage-stacking assertion firing while connections are still open.
        isolatedStorage: false,
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          compatibilityFlags: ["nodejs_compat"],
        },
      },
    },
  },
});
