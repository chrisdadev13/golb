import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    ALTER TABLE managed_sandboxes
      ADD COLUMN role TEXT NOT NULL DEFAULT 'environment'
  `;
  yield* sql`
    CREATE TABLE thread_ci_modes (
      thread_id TEXT PRIMARY KEY NOT NULL,
      enabled INTEGER NOT NULL,
      provider_id TEXT,
      spec_json TEXT,
      strict_local_guard INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    )
  `;
});
