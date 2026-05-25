/// <reference types="@cloudflare/vitest-pool-workers" />

// Bindings available to tests via `import { env } from "cloudflare:test"`.
declare module "cloudflare:test" {
  interface ProvidedEnv {
    HOCUSPOCUS: DurableObjectNamespace;
  }
}
