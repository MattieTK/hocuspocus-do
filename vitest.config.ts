import { defineWorkersProject } from "@cloudflare/vitest-pool-workers/config";
import { defineConfig } from "vitest/config";

const persistenceTests = "test/sqlitePersistence.test.ts";

export default defineConfig({
  test: {
    projects: [
      // The default Worker, exactly as `pnpm deploy` ships it.
      project("default", "./src/index.ts", { exclude: [persistenceTests] }),
      // The opt-in example. It runs the ported suite too, to show that
      // persistence leaves the existing behaviour and custom hooks alone.
      project("sqlite-persistence", "./examples/sqlite-persistence/index.ts"),
    ],
  },
});

function project(name: string, main: string, options: { exclude?: string[] } = {}) {
  return defineWorkersProject({
    test: {
      ...options,
      name,
      include: ["test/**/*.test.ts"],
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
          main,
          // Run tests inside workerd, in the same isolate as the Durable Object,
          // so test-defined hook closures share a heap with the Hocuspocus
          // instance (injected via runInDurableObject).
          singleWorker: true,
          // Every test uses its own room, so per-test isolated storage isn't
          // needed — and disabling it avoids the storage-stacking assertion
          // firing while connections are still open.
          isolatedStorage: false,
          wrangler: { configPath: "./wrangler.jsonc" },
          miniflare: {
            compatibilityFlags: ["nodejs_compat"],
          },
        },
      },
    },
  });
}
