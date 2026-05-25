import { HocuspocusDurableObject } from "./HocuspocusDurableObject.ts";

export { HocuspocusDurableObject };

export interface Env {
  HOCUSPOCUS: DurableObjectNamespace;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    // Route one room per DO via the URL path. Connections to the root path
    // ("/") all share a single default DO, which mirrors the Hocuspocus
    // provider's default of connecting to the base URL and carrying the
    // document name in-band.
    const room = url.pathname.replace(/^\/+/, "") || "default";
    const id = env.HOCUSPOCUS.idFromName(room);
    const stub = env.HOCUSPOCUS.get(id);

    return stub.fetch(request);
  },
};
