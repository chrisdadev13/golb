import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE managed_sandboxes (
      sandbox_id TEXT PRIMARY KEY NOT NULL,
      provider_id TEXT NOT NULL,
      provider_kind TEXT NOT NULL,
      provider_label TEXT NOT NULL,
      external_id TEXT,
      environment_id TEXT,
      project_id TEXT,
      project_title TEXT,
      repo_url TEXT,
      branch TEXT,
      thread_id TEXT,
      status TEXT NOT NULL,
      endpoint_url TEXT,
      spec_json TEXT NOT NULL,
      snapshot_id TEXT,
      error_message TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_active_at TEXT
    )
  `;
  yield* sql`
    CREATE INDEX idx_managed_sandboxes_provider_status
      ON managed_sandboxes (provider_id, status)
  `;
});
