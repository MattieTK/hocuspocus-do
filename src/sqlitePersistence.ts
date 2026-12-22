import type { Extension } from "@hocuspocus/server";
import * as Y from "yjs";

// SQLite-backed Durable Objects cap the size of a single row, so a large
// document is split across several.
const CHUNK_BYTES = 1024 * 1024;

/**
 * Hocuspocus extension that keeps each document's Yjs state in the Durable
 * Object's own SQLite database. Rows are keyed by document name, because one DO
 * can serve several documents.
 */
export function sqlitePersistence(storage: DurableObjectStorage): Extension {
  storage.sql.exec(`
    CREATE TABLE IF NOT EXISTS hocuspocus_documents (
      name TEXT NOT NULL,
      chunk INTEGER NOT NULL,
      data BLOB NOT NULL,
      PRIMARY KEY (name, chunk)
    )
  `);

  return {
    async onLoadDocument({ documentName }) {
      const rows = storage.sql
        .exec<{ data: ArrayBuffer }>(
          "SELECT data FROM hocuspocus_documents WHERE name = ? ORDER BY chunk",
          documentName,
        )
        .toArray();
      if (rows.length === 0) return;

      // Hocuspocus applies a returned Uint8Array to the document.
      const state = new Blob(rows.map((row) => row.data));
      return new Uint8Array(await state.arrayBuffer());
    },

    async onStoreDocument({ documentName, document }) {
      const state = Y.encodeStateAsUpdate(document);

      // Roll back to the previous state if any chunk fails to write.
      storage.transactionSync(() => {
        storage.sql.exec(
          "DELETE FROM hocuspocus_documents WHERE name = ?",
          documentName,
        );
        for (let chunk = 0; chunk * CHUNK_BYTES < state.byteLength; chunk++) {
          storage.sql.exec(
            "INSERT INTO hocuspocus_documents (name, chunk, data) VALUES (?, ?, ?)",
            documentName,
            chunk,
            state.subarray(chunk * CHUNK_BYTES, (chunk + 1) * CHUNK_BYTES),
          );
        }
      });

      // Wait for the disk, so afterStoreDocument means "durable".
      await storage.sync();
    },
  };
}
