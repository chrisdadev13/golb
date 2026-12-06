import {
  type CommandSandboxProviderConfig,
  EnvironmentId,
  SandboxError,
  SandboxStatus,
} from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HostProcess from "@t3tools/shared/HostProcess";

import * as ProcessRunner from "../../processRunner.ts";
import type {
  SandboxDriver,
  SandboxDriverCreateInput,
  SandboxDriverExecInput,
  SandboxDriverExecResult,
  SandboxDriverListItem,
  SandboxDriverResumeInput,
} from "../SandboxDriver.ts";

const COMMAND_TIMEOUT = Duration.minutes(3);
const encodeJsonPayload = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const CommandCreateOutput = Schema.Struct({
  externalId: Schema.String,
  status: Schema.optionalKey(SandboxStatus),
  endpointUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
  snapshotId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  environmentId: Schema.optionalKey(Schema.NullOr(EnvironmentId)),
  sessionToken: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const CommandStatusOutput = Schema.Struct({
  externalId: Schema.optionalKey(Schema.String),
  status: SandboxStatus,
  endpointUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
  snapshotId: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const CommandSnapshotOutput = Schema.Struct({
  snapshotId: Schema.String,
  status: Schema.optionalKey(SandboxStatus),
});

const CommandListOutput = Schema.Struct({
  sandboxes: Schema.Array(
    Schema.Struct({
      externalId: Schema.String,
      name: Schema.optionalKey(Schema.NullOr(Schema.String)),
      status: SandboxStatus,
      endpointUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
});

const CommandTestOutput = Schema.Struct({
  ok: Schema.Boolean,
  accountLabel: Schema.optionalKey(Schema.NullOr(Schema.String)),
  detail: Schema.optionalKey(Schema.String),
});

const CommandExecOutput = Schema.Struct({
  exitCode: Schema.optionalKey(Schema.Number),
  stdout: Schema.optionalKey(Schema.String),
  stderr: Schema.optionalKey(Schema.String),
  timedOut: Schema.optionalKey(Schema.Boolean),
});

export const makeCommandSandboxDriver = Effect.fn("CommandSandboxDriver.make")(function* (
  config: CommandSandboxProviderConfig,
) {
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const platform = yield* HostProcess.Platform;

  // Shares the enclosing driver operation's span.
  const invoke = Effect.fnUntraced(function* <A>(
    operation: SandboxError["operation"],
    payload: Record<string, unknown>,
    schema: Schema.Top & { readonly Type: A },
  ): Effect.fn.Return<A, SandboxError> {
    const isWin = platform === "win32";
    const encodedPayload = yield* encodeJsonPayload(payload).pipe(
      Effect.mapError(
        () =>
          new SandboxError({
            operation,
            code: "provider_request_failed",
            detail: `Failed to encode payload for sandbox command provider "${config.label}".`,
          }),
      ),
    );
    const result = yield* processRunner
      .run({
        command: isWin ? "cmd.exe" : "/bin/sh",
        args: isWin ? ["/d", "/s", "/c", config.command] : ["-lc", config.command],
        ...(config.workingDirectory ? { cwd: config.workingDirectory } : {}),
        stdin: `${encodedPayload}\n`,
        timeout: COMMAND_TIMEOUT,
        maxOutputBytes: 256 * 1024,
        outputMode: "truncate",
      })
      .pipe(
        Effect.mapError(
          () =>
            new SandboxError({
              operation,
              code: "provider_request_failed",
              detail: `Failed to spawn sandbox command provider "${config.label}".`,
            }),
        ),
      );

    if (result.timedOut) {
      return yield* new SandboxError({
        operation,
        code: "provider_request_failed",
        detail: `Sandbox command provider "${config.label}" timed out during ${operation}.`,
      });
    }

    if (result.code !== 0) {
      const stderrSummary = result.stderr.trim().slice(0, 300);
      return yield* new SandboxError({
        operation,
        code: "provider_request_failed",
        detail:
          stderrSummary.length > 0
            ? `Sandbox command exited with ${result.code}: ${stderrSummary}`
            : `Sandbox command "${config.label}" exited with code ${result.code ?? "unknown"}.`,
      });
    }

    const trimmed = result.stdout.trim();
    if (trimmed.length === 0) {
      const decodedEmpty = Schema.decodeUnknownOption(schema as Schema.Codec<A>)({});
      if (Option.isSome(decodedEmpty)) return decodedEmpty.value;
      return yield* new SandboxError({
        operation,
        code: "provider_request_failed",
        detail: `Sandbox command "${config.label}" returned empty stdout for ${operation}.`,
      });
    }

    // Accept either a single JSON document or the last JSON line so scripts can log earlier lines.
    const lines = trimmed.split(/\r?\n/);
    const candidate = trimmed.startsWith("{") ? trimmed : (lines[lines.length - 1] ?? trimmed);
    const parsed = Schema.decodeOption(Schema.fromJsonString(schema as Schema.Codec<A>))(candidate);
    if (Option.isNone(parsed)) {
      return yield* new SandboxError({
        operation,
        code: "provider_request_failed",
        detail: `Sandbox command "${config.label}" returned invalid JSON for ${operation}.`,
      });
    }
    return parsed.value;
  });

  const create = Effect.fn("CommandSandboxDriver.create")(function* (
    input: SandboxDriverCreateInput,
  ) {
    const out = yield* invoke(
      "create",
      {
        action: "create",
        providerId: config.id,
        sandboxId: input.sandboxId,
        label: input.label,
        spec: input.spec,
        repoUrl: input.repoUrl ?? null,
        branch: input.branch ?? null,
        t3Port: input.t3Port,
        bootstrapScript: input.bootstrapScript,
        bootstrapToken: input.bootstrapToken,
        skipBootstrap: input.skipBootstrap ?? false,
        handoff: input.handoff ?? null,
      },
      CommandCreateOutput,
    );
    return {
      externalId: out.externalId,
      status: out.status ?? "running",
      endpointUrl: out.endpointUrl ?? null,
      snapshotId: out.snapshotId ?? input.spec.snapshotId ?? null,
      environmentId: out.environmentId ?? null,
      sessionToken: out.sessionToken ?? null,
    };
  });

  const status = Effect.fn("CommandSandboxDriver.status")(function* (externalId: string) {
    const out = yield* invoke(
      "status",
      { action: "status", providerId: config.id, externalId },
      CommandStatusOutput,
    );
    return {
      externalId: out.externalId ?? externalId,
      status: out.status,
      endpointUrl: out.endpointUrl ?? null,
      snapshotId: out.snapshotId ?? null,
    };
  });

  const pause = Effect.fn("CommandSandboxDriver.pause")(function* (externalId: string) {
    const out = yield* invoke(
      "pause",
      { action: "pause", providerId: config.id, externalId },
      CommandStatusOutput,
    );
    return {
      externalId: out.externalId ?? externalId,
      status: out.status,
      endpointUrl: out.endpointUrl ?? null,
      snapshotId: out.snapshotId ?? null,
    };
  });

  const resume = Effect.fn("CommandSandboxDriver.resume")(function* (
    externalId: string,
    input?: SandboxDriverResumeInput,
  ) {
    const out = yield* invoke(
      "resume",
      {
        action: "resume",
        providerId: config.id,
        externalId,
        t3Port: input?.t3Port ?? 3773,
        bootstrapScript: input?.bootstrapScript ?? null,
        bootstrapToken: input?.bootstrapToken ?? null,
        label: input?.label ?? null,
      },
      CommandCreateOutput,
    );
    return {
      externalId: out.externalId,
      status: out.status ?? "running",
      endpointUrl: out.endpointUrl ?? null,
      snapshotId: out.snapshotId ?? null,
      environmentId: out.environmentId ?? null,
      sessionToken: out.sessionToken ?? null,
    };
  });

  const snapshot = Effect.fn("CommandSandboxDriver.snapshot")(function* (
    externalId: string,
    name?: string,
  ) {
    const out = yield* invoke(
      "snapshot",
      { action: "snapshot", providerId: config.id, externalId, name: name ?? null },
      CommandSnapshotOutput,
    );
    return {
      snapshotId: out.snapshotId,
      ...(out.status ? { status: out.status } : {}),
    };
  });

  const destroy = Effect.fn("CommandSandboxDriver.destroy")(function* (externalId: string) {
    yield* invoke(
      "destroy",
      { action: "destroy", providerId: config.id, externalId },
      Schema.Unknown,
    );
  });

  const list = Effect.fn("CommandSandboxDriver.list")(function* () {
    const out = yield* invoke("list", { action: "list", providerId: config.id }, CommandListOutput);
    return out.sandboxes.map((box): SandboxDriverListItem => ({
      externalId: box.externalId,
      name: box.name ?? null,
      status: box.status,
      endpointUrl: box.endpointUrl ?? null,
    }));
  });

  const test = Effect.fn("CommandSandboxDriver.test")(function* () {
    const out = yield* invoke("test", { action: "test", providerId: config.id }, CommandTestOutput);
    return {
      ok: out.ok,
      accountLabel: out.accountLabel ?? null,
      detail:
        out.detail ??
        (out.ok
          ? `Sandbox command "${config.label}" responded OK.`
          : `Sandbox command "${config.label}" reported failure.`),
    };
  });

  const runCommand = Effect.fn("CommandSandboxDriver.runCommand")(function* (
    externalId: string,
    script: string,
  ) {
    yield* invoke(
      "bakeBaseSnapshot",
      { action: "exec", providerId: config.id, externalId, script },
      Schema.Unknown,
    );
  });

  const exec = Effect.fn("CommandSandboxDriver.exec")(function* (
    externalId: string,
    input: SandboxDriverExecInput,
  ): Effect.fn.Return<SandboxDriverExecResult, SandboxError> {
    const out = yield* invoke(
      "exec",
      {
        action: "exec",
        providerId: config.id,
        externalId,
        script: input.script,
        ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      },
      CommandExecOutput,
    );
    return {
      exitCode: out.exitCode ?? 0,
      stdout: out.stdout ?? "",
      stderr: out.stderr ?? "",
      timedOut: out.timedOut ?? false,
    };
  });

  return {
    create,
    status,
    pause,
    resume,
    snapshot,
    destroy,
    list,
    test,
    runCommand,
    exec,
  } satisfies SandboxDriver;
});
