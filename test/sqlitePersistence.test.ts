import type { HocuspocusProvider } from "@hocuspocus/provider";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { HocuspocusDurableObject } from "../src/HocuspocusDurableObject.ts";
import {
  cleanupProviders,
  inspectServer,
  inspectStorage,
  newHocuspocus,
  newHocuspocusProvider,
  restartHocuspocus,
} from "./helpers.ts";

/**
 * Every "fresh client" below has an empty Y.Doc, so anything it sees came from
 * the server.
 */

afterEach(() => cleanupProviders());

type TestServer = Awaited<ReturnType<typeof newHocuspocus>>;

const NAME = "hocuspocus-test";
// Long enough that a store during the test cannot be the debounce timer firing.
const NEVER = { debounce: 60_000, maxDebounce: 60_000 };

const eventually = (assertion: () => void | Promise<void>) =>
  vi.waitFor(assertion, { timeout: 4000, interval: 25 });

const synced = (provider: HocuspocusProvider) =>
  eventually(() => expect(provider.synced).toBe(true));

const connect = async (server: TestServer, name = NAME, document = new Y.Doc()) => {
  const provider = newHocuspocusProvider(server, { name, document });
  await synced(provider);
  return provider;
};

const text = (provider: HocuspocusProvider) =>
  provider.document.getText("body").toString();

const storedState = (server: TestServer, name = NAME) =>
  inspectStorage(server, (storage) => {
    const chunks = storage.sql
      .exec<{ data: ArrayBuffer }>(
        "SELECT data FROM hocuspocus_documents WHERE name = ? ORDER BY chunk",
        name,
      )
      .toArray()
      .map((row) => new Uint8Array(row.data));
    return Uint8Array.from(chunks.flatMap((chunk) => [...chunk]));
  });

/** Wait until SQLite holds exactly what this client has. */
const stored = (server: TestServer, { document }: HocuspocusProvider, name = NAME) =>
  eventually(async () =>
    expect(await storedState(server, name)).toEqual(Y.encodeStateAsUpdate(document)),
  );

/** SQLite's own count of rows changed since the database was opened. */
const rowsWritten = (storage: DurableObjectStorage) =>
  storage.sql.exec<{ n: number }>("SELECT total_changes() AS n").one().n;

const unloaded = (server: TestServer) =>
  eventually(async () =>
    expect(await inspectServer(server, (h) => h.getDocumentsCount())).toBe(0),
  );

describe("SQLite persistence", () => {
  it("restores concurrent edits into a fresh client after a restart", async () => {
    const server = await newHocuspocus({ debounce: 50 });
    const otherRoom = await newHocuspocus({ debounce: 50 });

    const a = await connect(server);
    const b = await connect(server);
    const other = await connect(otherRoom);

    // Both clients edit the same position before either sees the other's edit.
    a.document.getText("body").insert(0, "from A. ");
    b.document.getText("body").insert(0, "from B, deleted. ");
    b.document.getText("body").delete(6, 9);
    b.document.getMap("meta").set("editor", "B");
    expect(text(a)).not.toBe(text(b));
    other.document.getText("body").insert(0, "other room");

    await eventually(() => {
      expect(text(a)).toContain("from A. ");
      expect(text(a)).toContain("from B. ");
      expect(text(b)).toBe(text(a));
    });
    await stored(server, a);
    await stored(otherRoom, other);

    const expected = {
      json: a.document.toJSON(),
      vector: Y.encodeStateVector(a.document),
      state: Y.encodeStateAsUpdate(a.document),
    };
    a.destroy();
    b.destroy();
    other.destroy();
    await unloaded(server);

    const restarted = await restartHocuspocus(server);
    const c = await connect(restarted);
    expect(c.document.getText("body").toString()).toBe(expected.json.body);
    expect(c.document.getMap("meta").toJSON()).toEqual({ editor: "B" });
    expect(Y.encodeStateVector(c.document)).toEqual(expected.vector);
    expect(Y.encodeStateAsUpdate(c.document)).toEqual(expected.state);

    // Same document name, different room.
    const otherAgain = await connect(await restartHocuspocus(otherRoom));
    expect(text(otherAgain)).toBe("other room");
    expect(otherAgain.document.getMap("meta").size).toBe(0);
  });

  it("does not change the state when it is loaded and saved again", async () => {
    let server = await newHocuspocus();
    const author = await connect(server);
    author.document.getText("body").insert(0, "once");
    author.destroy();
    await unloaded(server);
    const original = await storedState(server);
    expect(original.byteLength).toBeGreaterThan(0);

    for (let round = 0; round < 2; round++) {
      server = await restartHocuspocus(server);
      const reader = await connect(server);
      expect(text(reader)).toBe("once");

      // Closing a direct connection always saves, even without an edit.
      const written = await inspectStorage(server, rowsWritten);
      await inspectServer(server, async (h) => {
        const direct = await h.openDirectConnection(NAME);
        await direct.disconnect();
      });
      expect(
        await inspectStorage(server, rowsWritten),
      ).toBeGreaterThan(written);
      expect(await storedState(server)).toEqual(original);
    }
  });

  it("keeps documents in the same room separate", async () => {
    const server = await newHocuspocus();
    for (const name of ["one", "two"]) {
      const provider = await connect(server, name);
      provider.document.getText("body").insert(0, name);
      provider.destroy();
    }
    await unloaded(server);

    const restarted = await restartHocuspocus(server);
    expect(text(await connect(restarted, "one"))).toBe("one");
    expect(text(await connect(restarted, "two"))).toBe("two");
    expect(text(await connect(restarted, "three"))).toBe("");
  });

  it("restores a document larger than one row", async () => {
    const server = await newHocuspocus();
    const author = await connect(server);
    const body = Array.from({ length: 250_000 }, (_, i) => `${i},`).join("");
    author.document.getText("body").insert(0, body);
    author.destroy();
    await eventually(async () =>
      expect(
        await inspectStorage(
          server,
          (storage) =>
            storage.sql.exec("SELECT chunk FROM hocuspocus_documents").toArray().length,
        ),
      ).toBe(2),
    );
    await unloaded(server);

    const reader = await connect(await restartHocuspocus(server));
    expect(text(reader) === body).toBe(true);
  });

  it("runs custom load and store hooks alongside persistence", async () => {
    const seen: string[] = [];
    const hooks = {
      async onLoadDocument({ document }: { document: Y.Doc }) {
        const body = document.getText("body");
        seen.push(`load:${body}`);
        // Persisted state is applied first, so seeding only when empty is safe.
        if (body.length === 0) body.insert(0, "seed");
      },
      async onStoreDocument({ document }: { document: Y.Doc }) {
        seen.push(`store:${document.getText("body")}`);
      },
    };
    const server = await newHocuspocus(hooks);
    const author = await connect(server);
    author.document.getText("body").insert(4, " + edit");
    author.destroy();
    await unloaded(server);

    const restarted = await restartHocuspocus(server);
    await inspectServer(restarted, (h) => void h.configure(hooks));
    expect(text(await connect(restarted))).toBe("seed + edit");
    expect(seen).toEqual(["load:", "store:seed + edit", "load:seed + edit"]);
  });

  it("stays on when a subclass passes its own extensions", async () => {
    const server = await newHocuspocus();
    const onStoreDocument = vi.fn(async () => {});

    await inspectStorage(server, async (storage) => {
      const { instance } = new HocuspocusDurableObject(
        { storage } as DurableObjectState,
        {},
        { extensions: [{ onStoreDocument }] },
      );
      const direct = await instance.openDirectConnection(NAME);
      await direct.transact((doc) => doc.getText("body").insert(0, "kept"));
      await direct.disconnect();
    });

    expect(onStoreDocument).toHaveBeenCalled();
    expect(text(await connect(await restartHocuspocus(server)))).toBe("kept");
  });
});

describe("SQLite persistence durability boundary", () => {
  it("stores an edit made immediately before the last client disconnects", async () => {
    const server = await newHocuspocus(NEVER);
    const author = await connect(server);
    author.document.getText("body").insert(0, "last words");
    author.destroy();
    await unloaded(server);

    const reader = await connect(await restartHocuspocus(server));
    expect(text(reader)).toBe("last words");
  });

  it("loses an acknowledged edit if the DO dies before the debounced store", async () => {
    const server = await newHocuspocus(NEVER);
    const author = await connect(server);
    author.document.getText("body").insert(0, "acknowledged");
    // The server's ack means "applied in memory", not "stored".
    await eventually(() => expect(author.hasUnsyncedChanges).toBe(false));

    const restarted = await restartHocuspocus(server);
    const empty = await connect(restarted);
    expect(text(empty)).toBe("");
    empty.destroy();

    // A client that still holds the edit restores it by reconnecting.
    const returning = await connect(restarted, NAME, author.document);
    returning.destroy();
    await unloaded(restarted);

    const reader = await connect(await restartHocuspocus(restarted));
    expect(text(reader)).toBe("acknowledged");
  });
});
