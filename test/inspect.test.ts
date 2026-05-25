import { afterEach, describe, expect, it } from "vitest";
import {
  cleanupProviders,
  newHocuspocus,
  newHocuspocusProvider,
  retryableAssertion,
} from "./helpers.ts";

afterEach(() => cleanupProviders());

const inspect = (server: Awaited<ReturnType<typeof newHocuspocus>>) =>
  server.stub
    .fetch("http://do/?inspect")
    .then((res) => res.json() as Promise<any>);

describe("DO inspector endpoint", () => {
  it("reports an empty DO before anyone connects", async () => {
    const server = await newHocuspocus();
    const state = await inspect(server);
    expect(state.documentCount).toBe(0);
    expect(state.connectionCount).toBe(0);
    expect(state.documents).toEqual([]);
  });

  it("reflects connected clients and document content", async () => {
    const server = await newHocuspocus();
    const provider = newHocuspocusProvider(server);

    await new Promise<void>((resolve) => provider.on("synced", () => resolve()));
    provider.document.getArray("items").insert(0, ["alpha", "beta"]);

    await retryableAssertion(async () => {
      const state = await inspect(server);
      expect(state.documentCount).toBe(1);
      expect(state.connectionCount).toBe(1);
      const doc = state.documents[0];
      expect(doc.name).toBe("hocuspocus-test");
      expect(doc.content.items).toEqual(["alpha", "beta"]);
    });
  });

  it("exposes awareness/presence state", async () => {
    const server = await newHocuspocus();
    const provider = newHocuspocusProvider(server);

    await new Promise<void>((resolve) => provider.on("synced", () => resolve()));
    provider.setAwarenessField("user", { name: "Ada" });

    await retryableAssertion(async () => {
      const state = await inspect(server);
      const present = state.documents[0]?.awareness ?? [];
      expect(
        present.some((a: any) => a.state?.user?.name === "Ada"),
      ).toBe(true);
    });
  });
});
