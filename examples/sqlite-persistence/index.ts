import { HocuspocusDurableObject as InMemoryHocuspocus } from "../../src/HocuspocusDurableObject.ts";
import { sqlitePersistence } from "./sqlitePersistence.ts";

// Same room-per-path routing as the default Worker.
export { default } from "../../src/index.ts";

/**
 * Keeps the default class name, so this entry point works with the existing
 * wrangler.jsonc binding and migration.
 */
export class HocuspocusDurableObject extends InMemoryHocuspocus {
  constructor(state: DurableObjectState, env: unknown) {
    super(state, env, { extensions: [sqlitePersistence(state.storage)] });
  }
}
