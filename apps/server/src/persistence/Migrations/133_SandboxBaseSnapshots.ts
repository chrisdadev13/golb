import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE sandbox_base_snapshots (
      provider_id TEXT NOT NULL,
      scope_key TEXT NOT NULL,
      project_id TEXT,
      project_title TEXT,
      repo_url TEXT,
      branch TEXT,
      snapshot_id TEXT NOT NULL,
      install_command TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (provider_id, scope_key)
    )
  `;
  yield* sql`
    CREATE INDEX idx_managed_sandboxes_thread_status
      ON managed_sandboxes (thread_id, status)
  `;
});
