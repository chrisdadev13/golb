import {
  SandboxError,
  type SandboxStatus,
  type VercelSandboxProviderConfig,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest } from "effect/http";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";

import { requireSettingsSecret } from "../../secrets/settingsSecretValue.ts";
import { pairSandboxEndpoint } from "../sandboxBootstrap.ts";
import type {
  SandboxDriver,
  SandboxDriverCreateInput,
  SandboxDriverExecInput,
  SandboxDriverExecResult,
  SandboxDriverListItem,
  SandboxDriverResumeInput,
} from "../SandboxDriver.ts";

const DEFAULT_VERCEL_API_BASE_URL = "https://api.vercel.com";

const VercelRouteSchema = Schema.Struct({
  port: Schema.Number,
  url: Schema.optionalKey(Schema.String),
  subdomain: Schema.optionalKey(Schema.String),
});

const VercelSandboxPayload = Schema.Struct({
  id: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(Schema.String),
  routes: Schema.optionalKey(Schema.Array(VercelRouteSchema)),
  snapshotId: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const VercelCreateResponse = Schema.Struct({
  sandbox: Schema.optionalKey(VercelSandboxPayload),
  id: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(Schema.String),
  routes: Schema.optionalKey(Schema.Array(VercelRouteSchema)),
  snapshotId: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const VercelListResponse = Schema.Struct({
  sandboxes: Schema.optionalKey(Schema.Array(VercelSandboxPayload)),
});

const VercelSnapshotResponse = Schema.Struct({
  snapshot: Schema.optionalKey(Schema.Struct({ id: Schema.String })),
  snapshotId: Schema.optionalKey(Schema.String),
  id: Schema.optionalKey(Schema.String),
});

const VercelUserResponse = Schema.Struct({
  user: Schema.optionalKey(
    Schema.Struct({
      username: Schema.optionalKey(Schema.String),
      email: Schema.optionalKey(Schema.String),
      name: Schema.optionalKey(Schema.String),
    }),
  ),
});

function normalizeVercelVcpus(vcpus: number): number {
  if (vcpus <= 1) return 1;
  const clamped = Math.min(32, Math.max(2, vcpus));
  return clamped % 2 === 0 ? clamped : clamped + 1;
}

function mapVercelStatus(raw: string | undefined): SandboxStatus {
  switch (raw?.toLowerCase()) {
    case "pending":
    case "creating":
    case "starting":
    case "provisioning":
      return "creating";
    case "running":
    case "ready":
      return "running";
    case "stopping":
    case "stopped":
    case "paused":
    case "sleeping":
    case "aborted":
      return "sleeping";
    case "deleted":
    case "destroyed":
      return "destroyed";
    case "failed":
    case "error":
      return "error";
    default:
      return "running";
  }
}

function extractRouteUrl(
  routes: ReadonlyArray<typeof VercelRouteSchema.Type> | undefined,
  port: number,
): string | null {
  if (!routes) return null;
  const match = routes.find((route) => route.port === port) ?? routes[0];
  if (!match) return null;
  if (match.url) return match.url.replace(/\/+$/, "");
  if (match.subdomain) return `https://${match.subdomain}.vercel.run`;
  return null;
}

export const makeVercelSandboxDriver = Effect.fn("VercelSandboxDriver.make")(function* (
  config: VercelSandboxProviderConfig,
) {
  const http = yield* HttpClient.HttpClient;
  const secrets = yield* SecretResolver.SecretResolver;
  const env = yield* HostProcess.Environment;
  const baseUrl = (config.apiBaseUrl ?? DEFAULT_VERCEL_API_BASE_URL).replace(/\/+$/, "");

  // Helpers share the enclosing driver operation's span.
  const resolveToken = Effect.fnUntraced(function* (operation: SandboxError["operation"]) {
    const saved = yield* requireSettingsSecret(secrets, config.apiToken).pipe(
      Effect.map((value) => value.trim()),
      Effect.mapError(
        () =>
          new SandboxError({
            operation,
            code: "missing_credentials",
            detail: `Could not resolve Vercel API token for provider "${config.label}".`,
          }),
      ),
    );
    const token = saved.length > 0 ? saved : (env["VERCEL_TOKEN"]?.trim() ?? "");
    if (token.length === 0) {
      return yield* new SandboxError({
        operation,
        code: "missing_credentials",
        detail: `No Vercel API token configured for "${config.label}". Add one in Settings → Cloud Machines or set VERCEL_TOKEN.`,
      });
    }
    return token;
  });

  const withTeamQuery = (url: string, extra?: Record<string, string>) => {
    const parsed = new URL(url);
    if (config.teamId) {
      parsed.searchParams.set("teamId", config.teamId);
    }
    if (config.projectId && !parsed.searchParams.has("projectId")) {
      parsed.searchParams.set("projectId", config.projectId);
    }
    if (extra) {
      for (const [key, value] of Object.entries(extra)) {
        parsed.searchParams.set(key, value);
      }
    }
    return parsed.toString();
  };

  const requestJson = Effect.fnUntraced(function* <A>(
    operation: SandboxError["operation"],
    method: "GET" | "POST" | "DELETE",
    path: string,
    schema: Schema.Top & { readonly Type: A },
    options?: {
      readonly query?: Record<string, string>;
      readonly body?: unknown;
    },
  ): Effect.fn.Return<A, SandboxError> {
    const token = yield* resolveToken(operation);
    const url = withTeamQuery(`${baseUrl}${path}`, options?.query);
    let req = HttpClientRequest.make(method)(url).pipe(
      HttpClientRequest.bearerToken(token),
      HttpClientRequest.acceptJson,
    );
    if (options?.body !== undefined) {
      req = yield* HttpClientRequest.bodyJson(req, options.body).pipe(
        Effect.mapError(
          () =>
            new SandboxError({
              operation,
              code: "provider_request_failed",
              detail: `Failed to encode Vercel request body for ${operation}.`,
            }),
        ),
      );
    }
    const response = yield* http.execute(req).pipe(
      Effect.mapError(
        () =>
          new SandboxError({
            operation,
            code: "provider_request_failed",
            detail: `Could not reach Vercel Sandbox API (${new URL(baseUrl).host}).`,
          }),
      ),
    );
    if (response.status >= 400) {
      return yield* new SandboxError({
        operation,
        code:
          response.status === 401 || response.status === 403
            ? "missing_credentials"
            : "provider_request_failed",
        detail: `Vercel Sandbox API returned HTTP ${response.status} during ${operation}.`,
      });
    }
    const json = yield* response.json.pipe(
      Effect.mapError(
        () =>
          new SandboxError({
            operation,
            code: "provider_request_failed",
            detail: `Vercel Sandbox API returned invalid JSON during ${operation}.`,
          }),
      ),
    );
    const decoded = Schema.decodeUnknownOption(schema as Schema.Codec<A>)(json);
    if (Option.isNone(decoded)) {
      return yield* new SandboxError({
        operation,
        code: "provider_request_failed",
        detail: `Unexpected Vercel Sandbox API payload shape during ${operation}.`,
      });
    }
    return decoded.value;
  });

  const create = Effect.fn("VercelSandboxDriver.create")(function* (
    input: SandboxDriverCreateInput,
  ) {
    const payload = {
      name: input.sandboxId,
      ...(config.projectId ? { projectId: config.projectId } : {}),
      resources: { vcpus: normalizeVercelVcpus(input.spec.vcpus) },
      ports: [input.t3Port],
      persistent: input.spec.persistent,
      timeout: input.spec.maxLifetimeMinutes * 60_000,
      ...(input.spec.snapshotId
        ? { source: { type: "snapshot", snapshotId: input.spec.snapshotId } }
        : {}),
    };
    const created = yield* requestJson("create", "POST", "/v2/sandboxes", VercelCreateResponse, {
      body: payload,
    });
    const box = created.sandbox ?? created;
    const externalId = box.id ?? box.name ?? input.sandboxId;
    const endpointUrl = extractRouteUrl(box.routes, input.t3Port);

    if (input.skipBootstrap) {
      return {
        externalId,
        status: mapVercelStatus(box.status),
        endpointUrl,
        snapshotId: box.snapshotId ?? input.spec.snapshotId ?? null,
      };
    }

    // Launch bootstrap detached inside the microVM so `t3 serve` comes up on `t3Port`.
    const bootstrapLaunch = yield* requestJson(
      "create",
      "POST",
      `/v2/sandboxes/sessions/${encodeURIComponent(externalId)}/cmd`,
      Schema.Unknown,
      {
        body: {
          cmd: "sh",
          args: ["-lc", input.bootstrapScript],
          detached: true,
        },
      },
    ).pipe(
      Effect.as({ _tag: "ok" as const }),
      Effect.catch((error) => Effect.succeed({ _tag: "err" as const, error })),
    );

    const paired =
      bootstrapLaunch._tag === "err"
        ? {
            environmentId: null,
            sessionToken: null,
            failureDetail: `Failed to start sandbox bootstrap: ${bootstrapLaunch.error.detail}`,
          }
        : endpointUrl
          ? yield* pairSandboxEndpoint({
              endpointUrl,
              bootstrapToken: input.bootstrapToken,
              label: input.label,
            }).pipe(Effect.provideService(HttpClient.HttpClient, http))
          : {
              environmentId: null,
              sessionToken: null,
              failureDetail: `Vercel Sandbox did not return a route URL for port ${input.t3Port}.`,
            };

    return {
      externalId,
      status: mapVercelStatus(box.status),
      endpointUrl,
      snapshotId: box.snapshotId ?? input.spec.snapshotId ?? null,
      environmentId: paired.environmentId,
      sessionToken: paired.sessionToken,
      ...(paired.failureDetail ? { pairingError: paired.failureDetail } : {}),
    };
  });

  const status = Effect.fn("VercelSandboxDriver.status")(function* (externalId: string) {
    const res = yield* requestJson(
      "status",
      "GET",
      `/v2/sandboxes/${encodeURIComponent(externalId)}`,
      VercelCreateResponse,
    );
    const box = res.sandbox ?? res;
    return {
      externalId: box.id ?? externalId,
      status: mapVercelStatus(box.status),
      endpointUrl: extractRouteUrl(box.routes, 3773),
      snapshotId: box.snapshotId ?? null,
    };
  });

  const pause = Effect.fn("VercelSandboxDriver.pause")(function* (externalId: string) {
    const res = yield* requestJson(
      "pause",
      "POST",
      `/v2/sandboxes/sessions/${encodeURIComponent(externalId)}/stop`,
      VercelCreateResponse,
      { body: {} },
    );
    const box = res.sandbox ?? res;
    return {
      externalId: box.id ?? externalId,
      status: "sleeping" as const,
      endpointUrl: extractRouteUrl(box.routes, 3773),
      snapshotId: box.snapshotId ?? null,
    };
  });

  const resume = Effect.fn("VercelSandboxDriver.resume")(function* (
    externalId: string,
    input?: SandboxDriverResumeInput,
  ) {
    const res = yield* requestJson(
      "resume",
      "GET",
      `/v2/sandboxes/${encodeURIComponent(externalId)}`,
      VercelCreateResponse,
      { query: { resume: "true" } },
    );
    const box = res.sandbox ?? res;
    const resumedId = box.id ?? externalId;
    const endpointUrl = extractRouteUrl(box.routes, input?.t3Port ?? 3773);
    const bootstrapLaunch = input?.bootstrapScript
      ? yield* requestJson(
          "resume",
          "POST",
          `/v2/sandboxes/sessions/${encodeURIComponent(resumedId)}/cmd`,
          Schema.Unknown,
          {
            body: {
              cmd: "sh",
              args: ["-lc", input.bootstrapScript],
              detached: true,
            },
          },
        ).pipe(
          Effect.as({ _tag: "ok" as const }),
          Effect.catch((error) => Effect.succeed({ _tag: "err" as const, error })),
        )
      : { _tag: "ok" as const };

    const paired =
      bootstrapLaunch._tag === "err"
        ? {
            environmentId: null,
            sessionToken: null,
            failureDetail: `Failed to start sandbox bootstrap: ${bootstrapLaunch.error.detail}`,
          }
        : endpointUrl && input?.bootstrapToken
          ? yield* pairSandboxEndpoint({
              endpointUrl,
              bootstrapToken: input.bootstrapToken,
              label: input.label ?? config.label,
            }).pipe(Effect.provideService(HttpClient.HttpClient, http))
          : {
              environmentId: null,
              sessionToken: null,
              failureDetail:
                input?.bootstrapToken && !endpointUrl
                  ? `Vercel Sandbox did not return a route URL for port ${input.t3Port}.`
                  : null,
            };
    return {
      externalId: resumedId,
      status: mapVercelStatus(box.status),
      endpointUrl,
      snapshotId: box.snapshotId ?? null,
      environmentId: paired.environmentId,
      sessionToken: paired.sessionToken,
      ...(paired.failureDetail ? { pairingError: paired.failureDetail } : {}),
    };
  });

  const runCommand = Effect.fn("VercelSandboxDriver.runCommand")(function* (
    externalId: string,
    script: string,
  ) {
    yield* requestJson(
      "bakeBaseSnapshot",
      "POST",
      `/v2/sandboxes/sessions/${encodeURIComponent(externalId)}/cmd`,
      Schema.Unknown,
      {
        body: {
          cmd: "sh",
          args: ["-lc", script],
          detached: false,
        },
      },
    );
  });

  const VercelExecPayload = Schema.Struct({
    exitCode: Schema.optionalKey(Schema.NullOr(Schema.Number)),
    stdout: Schema.optionalKey(Schema.NullOr(Schema.String)),
    stderr: Schema.optionalKey(Schema.NullOr(Schema.String)),
    command: Schema.optionalKey(
      Schema.Struct({
        exitCode: Schema.optionalKey(Schema.NullOr(Schema.Number)),
        stdout: Schema.optionalKey(Schema.NullOr(Schema.String)),
        stderr: Schema.optionalKey(Schema.NullOr(Schema.String)),
      }),
    ),
  });
  const decodeVercelExecPayload = Schema.decodeUnknownOption(VercelExecPayload);

  const exec = Effect.fn("VercelSandboxDriver.exec")(function* (
    externalId: string,
    input: SandboxDriverExecInput,
  ): Effect.fn.Return<SandboxDriverExecResult, SandboxError> {
    const timeoutMs = input.timeoutMs ?? 10 * 60 * 1000;
    const rawOpt = yield* requestJson(
      "exec",
      "POST",
      `/v2/sandboxes/sessions/${encodeURIComponent(externalId)}/cmd`,
      Schema.Unknown,
      {
        body: {
          cmd: "sh",
          args: ["-lc", input.script],
          detached: false,
        },
      },
    ).pipe(Effect.timeoutOption(`${timeoutMs} millis`));

    if (Option.isNone(rawOpt)) {
      return {
        exitCode: 124,
        stdout: "",
        stderr: `Command timed out after ${Math.round(timeoutMs / 1000)}s in Vercel sandbox.`,
        timedOut: true,
      };
    }

    const decoded = Option.getOrUndefined(decodeVercelExecPayload(rawOpt.value));
    return {
      exitCode: decoded?.exitCode ?? decoded?.command?.exitCode ?? 0,
      stdout: decoded?.stdout ?? decoded?.command?.stdout ?? "",
      stderr: decoded?.stderr ?? decoded?.command?.stderr ?? "",
      timedOut: false,
    };
  });

  const snapshot = Effect.fn("VercelSandboxDriver.snapshot")(function* (
    externalId: string,
    _name?: string,
  ) {
    const res = yield* requestJson(
      "snapshot",
      "POST",
      `/v2/sandboxes/sessions/${encodeURIComponent(externalId)}/snapshot`,
      VercelSnapshotResponse,
      { body: {} },
    );
    const snapshotId = res.snapshot?.id ?? res.snapshotId ?? res.id;
    if (!snapshotId) {
      return yield* new SandboxError({
        operation: "snapshot",
        code: "provider_request_failed",
        detail: "Vercel Sandbox API did not return a snapshot id.",
      });
    }
    return { snapshotId, status: "sleeping" as const };
  });

  const destroy = Effect.fn("VercelSandboxDriver.destroy")(function* (externalId: string) {
    yield* requestJson(
      "destroy",
      "DELETE",
      `/v2/sandboxes/${encodeURIComponent(externalId)}`,
      Schema.Unknown,
    ).pipe(
      Effect.catchTags({
        SandboxError: (error) =>
          error.detail.includes("HTTP 404") ? Effect.void : Effect.fail(error),
      }),
    );
  });

  const list = Effect.fn("VercelSandboxDriver.list")(function* () {
    const res = yield* requestJson("list", "GET", "/v2/sandboxes", VercelListResponse);
    return (res.sandboxes ?? []).flatMap((box): ReadonlyArray<SandboxDriverListItem> => {
      const externalId = box.id ?? box.name;
      if (!externalId) return [];
      return [
        {
          externalId,
          name: box.name ?? null,
          status: mapVercelStatus(box.status),
          endpointUrl: extractRouteUrl(box.routes, 3773),
        },
      ];
    });
  });

  const test = Effect.fn("VercelSandboxDriver.test")(function* () {
    const userRes = yield* requestJson("test", "GET", "/v2/user", VercelUserResponse);
    const accountLabel =
      userRes.user?.username ?? userRes.user?.email ?? userRes.user?.name ?? null;
    return {
      ok: true,
      accountLabel,
      detail: accountLabel
        ? `Connected to Vercel Sandbox as ${accountLabel}.`
        : "Connected to Vercel Sandbox API.",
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
