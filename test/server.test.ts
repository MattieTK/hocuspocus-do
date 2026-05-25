import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  cleanupProviders,
  newHocuspocus,
  newHocuspocusProvider,
  retryableAssertion,
} from "./helpers.ts";

afterEach(() => cleanupProviders());

/**
 * Ported from @hocuspocus/server `tests/server`, adapted to run the server as a
 * Durable Object. The test bodies are deliberately close to upstream so the
 * port's behavioural compatibility is easy to audit.
 */

describe("sync", () => {
  it("syncs a document change from one client to another", async () => {
    const server = await newHocuspocus();

    const docA = new Y.Doc();
    const docB = new Y.Doc();
    const providerA = newHocuspocusProvider(server, { document: docA });
    const providerB = newHocuspocusProvider(server, { document: docB });

    await new Promise<void>((resolve) => {
      providerA.on("synced", () => {
        docA.getArray("foo").insert(0, ["bar"]);
        resolve();
      });
    });

    await retryableAssertion(() => {
      expect(docB.getArray("foo").get(0)).toBe("bar");
    });

    providerA.destroy();
    providerB.destroy();
  });
});

describe("onChange", () => {
  it("onChange callback receives updates and context", async () => {
    const mockContext = { user: 123 };

    await new Promise<void>(async (resolve) => {
      let resolved = false;
      const server = await newHocuspocus({
        async onConnect() {
          return mockContext;
        },
        async onChange({ document, context }) {
          if (resolved) return;
          resolved = true;
          expect(context).toEqual(mockContext);
          expect(document.getArray("foo").get(0)).toBe("bar");
          resolve();
        },
      });

      const provider = newHocuspocusProvider(server, {
        onSynced() {
          provider.document.getArray("foo").insert(0, ["bar"]);
        },
      });
    });
  });
});

describe("onConnect", () => {
  it("executes the onConnect callback", async () => {
    await new Promise<void>(async (resolve) => {
      const server = await newHocuspocus({
        async onConnect() {
          resolve();
        },
      });
      newHocuspocusProvider(server);
    });
  });
});

describe("onAuthenticate", () => {
  it("executes the onAuthenticate callback when a token is provided", async () => {
    await new Promise<void>(async (resolve) => {
      const server = await newHocuspocus({
        async onAuthenticate() {
          resolve();
        },
      });
      newHocuspocusProvider(server, { token: "SUPER-SECRET-TOKEN" });
    });
  });

  it("confirms a valid token with an Authenticated message", async () => {
    await new Promise<void>(async (resolve) => {
      const server = await newHocuspocus({
        async onAuthenticate() {
          return true;
        },
      });
      newHocuspocusProvider(server, {
        token: "SUPER-SECRET-TOKEN",
        onAuthenticated() {
          resolve();
        },
      });
    });
  });

  it("rejects a connection when onAuthenticate throws", async () => {
    await new Promise<void>(async (resolve) => {
      const server = await newHocuspocus({
        async onAuthenticate() {
          throw new Error("Not authorized!");
        },
      });
      newHocuspocusProvider(server, {
        token: "WRONG",
        onAuthenticationFailed() {
          resolve();
        },
      });
    });
  });
});

describe("onLoadDocument", () => {
  it("loads initial state from onLoadDocument into the client", async () => {
    const server = await newHocuspocus({
      async onLoadDocument({ document }) {
        document.getArray("seed").insert(0, ["preloaded"]);
        return document;
      },
    });

    const provider = newHocuspocusProvider(server);

    await retryableAssertion(() => {
      expect(provider.document.getArray("seed").get(0)).toBe("preloaded");
    });

    provider.destroy();
  });
});
