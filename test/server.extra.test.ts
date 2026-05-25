import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  cleanupProviders,
  inspectServer,
  newHocuspocus,
  newHocuspocusProvider,
  retryableAssertion,
} from "./helpers.ts";

afterEach(() => cleanupProviders());

describe("awareness", () => {
  it("propagates awareness state between clients", async () => {
    const server = await newHocuspocus();

    const providerA = newHocuspocusProvider(server);
    const providerB = newHocuspocusProvider(server);

    await new Promise<void>((resolve) => {
      providerA.on("synced", () => {
        providerA.setAwarenessField("name", "Alice");
        resolve();
      });
    });

    await retryableAssertion(() => {
      const states = Array.from(providerB.awareness!.getStates().values());
      expect(states.some((s: any) => s.name === "Alice")).toBe(true);
    });
  });

  it("fires onAwarenessUpdate on the server", async () => {
    await new Promise<void>(async (resolve) => {
      let resolved = false;
      const server = await newHocuspocus({
        async onAwarenessUpdate({ states }) {
          if (resolved) return;
          if (states.some((s: any) => s.status === "online")) {
            resolved = true;
            resolve();
          }
        },
      });
      const provider = newHocuspocusProvider(server, {
        onConnect() {
          provider.setAwarenessField("status", "online");
        },
      });
    });
  });
});

describe("stateless", () => {
  it("broadcasts a stateless message to all connections", async () => {
    const payload = "STATELESS-MESSAGE";
    await new Promise<void>(async (resolve) => {
      const server = await newHocuspocus({
        onStateless: async ({ document }) => {
          await document.broadcastStateless(payload);
        },
      });

      let remaining = 2;
      const onStateless = (received: string) => {
        expect(received).toBe(payload);
        remaining -= 1;
        if (remaining === 0) resolve();
      };

      newHocuspocusProvider(server, {
        onStateless: ({ payload }) => onStateless(payload),
      });
      const provider = newHocuspocusProvider(server, {
        onStateless: ({ payload }) => onStateless(payload),
        onSynced: () => provider.sendStateless(payload),
      });
    });
  });
});

describe("connection + document counts", () => {
  it("reports 0 connections with no one connected", async () => {
    const server = await newHocuspocus();
    expect(await inspectServer(server, (h) => h.getConnectionsCount())).toBe(0);
    expect(await inspectServer(server, (h) => h.getDocumentsCount())).toBe(0);
  });

  it("tracks an active connection and document", async () => {
    const server = await newHocuspocus();
    const provider = newHocuspocusProvider(server);

    await new Promise<void>((resolve) => provider.on("synced", () => resolve()));

    await retryableAssertion(async () => {
      expect(await inspectServer(server, (h) => h.getConnectionsCount())).toBe(1);
      expect(await inspectServer(server, (h) => h.getDocumentsCount())).toBe(1);
    });
  });
});

describe("onDisconnect", () => {
  it("executes onDisconnect when a client leaves", async () => {
    await new Promise<void>(async (resolve) => {
      const server = await newHocuspocus({
        async onDisconnect() {
          resolve();
        },
      });
      const provider = newHocuspocusProvider(server, {
        onSynced() {
          provider.destroy();
        },
      });
    });
  });
});

describe("onStoreDocument", () => {
  it("calls onStoreDocument after a change", async () => {
    await new Promise<void>(async (resolve) => {
      let resolved = false;
      const server = await newHocuspocus({
        debounce: 50,
        async onStoreDocument({ document }) {
          if (resolved) return;
          resolved = true;
          expect(document.getArray("foo").get(0)).toBe("stored");
          resolve();
        },
      });

      const provider = newHocuspocusProvider(server, {
        onSynced() {
          provider.document.getArray("foo").insert(0, ["stored"]);
        },
      });
    });
  });
});

describe("multiple documents", () => {
  it("keeps separate documents independent on one DO", async () => {
    const server = await newHocuspocus();

    const docOne = new Y.Doc();
    const docTwo = new Y.Doc();
    const p1 = newHocuspocusProvider(server, { name: "doc-one", document: docOne });
    const p2 = newHocuspocusProvider(server, { name: "doc-two", document: docTwo });

    await Promise.all([
      new Promise<void>((r) => p1.on("synced", () => r())),
      new Promise<void>((r) => p2.on("synced", () => r())),
    ]);

    docOne.getText("body").insert(0, "one");
    docTwo.getText("body").insert(0, "two");

    await retryableAssertion(async () => {
      expect(await inspectServer(server, (h) => h.getDocumentsCount())).toBe(2);
    });

    expect(docOne.getText("body").toString()).toBe("one");
    expect(docTwo.getText("body").toString()).toBe("two");
  });
});
