import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Optional cloud sandbox target for automations that provision a remote sandbox on each run.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN cloud_sandbox_json TEXT`;
});
