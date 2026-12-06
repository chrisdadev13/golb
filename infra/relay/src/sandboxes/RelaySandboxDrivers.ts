import {
  type ResolvedSandboxSpec,
  SandboxError,
  type SandboxId,
  type SandboxStatus,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import type { StoredRelaySandboxProvider } from "./RelaySandboxStore.ts";

const DEFAULT_BOAT_API_BASE_URL = "https://boat.dev/api/v1";
const DEFAULT_VERCEL_API_BASE_URL = "https://api.vercel.com";
export const RELAY_SANDBOX_T3_PORT = 3773;

const PRIVATE_OR_LOCAL_HOST =
  /^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.0\.0\.0|\[?::1\]?|.*\.local$|.*\.internal$)/i;

/**
 * Validates that a custom BYOC provider base URL uses HTTPS and points to a public host
 * so the relay Worker cannot be used as an SSRF proxy into private networks.
 */
export function validatePublicHttpsBaseUrl(
  raw: string,
  operation: SandboxError["operation"],
): Effect.Effect<string, SandboxError> {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return Effect.fail(
      new SandboxError({
        operation,
        code: "invalid_state",
        detail: "Provider API base URL must be a valid HTTPS URL.",
      }),
    );
  }
  if (parsed.protocol !== "https:" || PRIVATE_OR_LOCAL_HOST.test(parsed.hostname)) {
    return Effect.fail(
      new SandboxError({
        operation,
        code: "invalid_state",
        detail: "Relay sandbox provider API base URL must be a public HTTPS endpoint.",
      }),
    );
  }
  return Effect.succeed(raw.replace(/\/+$/, ""));
}

export interface RelaySandboxDriverCreateInput {
  readonly sandboxId: SandboxId;
  readonly label: string;
  readonly spec: ResolvedSandboxSpec;
  readonly t3Port: number;
  readonly bootstrapScript: string;
}

export interface RelaySandboxDriverInstanceResult {
  readonly externalId: string;
  readonly status: SandboxStatus;
  readonly endpointUrl: string | null;
  readonly snapshotId?: string | null | undefined;
}

export interface RelaySandboxDriverListItem {
  readonly externalId: string;
  readonly name: string | null;
  readonly status: SandboxStatus;
  readonly endpointUrl: string | null;
}

export interface RelaySandboxDriver {
  readonly create: (
    input: RelaySandboxDriverCreateInput,
  ) => Effect.Effect<RelaySandboxDriverInstanceResult, SandboxError>;
  readonly pause: (
    externalId: string,
  ) => Effect.Effect<RelaySandboxDriverInstanceResult, SandboxError>;
  readonly resume: (
    externalId: string,
    input: {
      readonly t3Port: number;
      readonly bootstrapScript: string;
      readonly maxLifetimeMinutes?: number | undefined;
    },
  ) => Effect.Effect<RelaySandboxDriverInstanceResult, SandboxError>;
  readonly snapshot: (
    externalId: string,
    name?: string,
  ) => Effect.Effect<
    { readonly snapshotId: string; readonly status?: SandboxStatus },
    SandboxError
  >;
  readonly destroy: (externalId: string) => Effect.Effect<void, SandboxError>;
  readonly list: () => Effect.Effect<ReadonlyArray<RelaySandboxDriverListItem>, SandboxError>;
  readonly test: () => Effect.Effect<
    { readonly ok: boolean; readonly accountLabel: string | null; readonly detail: string },
    SandboxError
  >;
}

const BoatSandboxObject = Schema.Struct({
  id: Schema.String,
  name: Schema.optionalKey(Schema.NullOr(Schema.String)),
  state: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.NullOr(Schema.String)),
  hostUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
  snapshotId: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const BoatSandboxEnvelope = Schema.Struct({
  sandbox: Schema.optionalKey(BoatSandboxObject),
  id: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.NullOr(Schema.String)),
  state: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.NullOr(Schema.String)),
  hostUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
  snapshotId: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const BoatHostResponse = Schema.Struct({
  url: Schema.optionalKey(Schema.String),
  host: Schema.optionalKey(Schema.String),
  hostUrl: Schema.optionalKey(Schema.String),
});

const BoatSnapshotResponse = Schema.Struct({
  snapshot: Schema.optionalKey(Schema.Struct({ id: Schema.String })),
  snapshotId: Schema.optionalKey(Schema.String),
  id: Schema.optionalKey(Schema.String),
});

const BoatListResponse = Schema.Struct({
  sandboxes: Schema.optionalKey(Schema.Array(BoatSandboxObject)),
  data: Schema.optionalKey(Schema.Array(BoatSandboxObject)),
});

function mapBoatMachine(spec: ResolvedSandboxSpec): string {
  if (spec.preset === "small" || spec.vcpus <= 2) return "small";
  if (spec.preset === "large" || (spec.vcpus > 4 && spec.vcpus <= 8)) return "large";
  if (spec.preset === "xl" || spec.vcpus > 8) return "xlarge";
  return "default";
}

function mapBoatStatus(raw: string | undefined): SandboxStatus {
  switch (raw?.toLowerCase()) {
    case "provisioning":
    case "creating":
    case "starting":
    case "resuming":
      return "creating";
    case "ready":
    case "idle":
    case "running":
      return "running";
    case "stopped":
    case "paused":
    case "sleeping":
    case "snapshotted":
      return "sleeping";
    case "destroying":
    case "deleting":
      return "destroying";
    case "destroyed":
    case "deleted":
      return "destroyed";
    case "failed":
    case "error":
      return "error";
    default:
      return "running";
  }
}

function normalizeBoatHost(res: typeof BoatHostResponse.Type): string | null {
  const raw = res.url ?? res.hostUrl ?? res.host;
  if (!raw) return null;
  const trimmed = raw.trim().replace(/\/+$/, "");
  return trimmed.startsWith("http://") || trimmed.startsWith("https://")
    ? trimmed
    : `https://${trimmed}`;
}

function makeRelayBoatDriver(
  http: HttpClient.HttpClient,
  provider: StoredRelaySandboxProvider,
  apiKey: string,
  baseUrl: string,
): RelaySandboxDriver {
  const requestJson = Effect.fnUntraced(function* <A>(
    operation: SandboxError["operation"],
    method: "GET" | "POST" | "DELETE",
    path: string,
    schema: Schema.Top & { readonly Type: A },
    body?: unknown,
  ): Effect.fn.Return<A, SandboxError> {
    let req = HttpClientRequest.make(method)(`${baseUrl}${path}`).pipe(
      HttpClientRequest.bearerToken(apiKey),
      HttpClientRequest.acceptJson,
    );
    if (body !== undefined) {
      req = yield* HttpClientRequest.bodyJson(req, body).pipe(
        Effect.mapError(
          () =>
            new SandboxError({
              operation,
              code: "provider_request_failed",
              detail: `Failed to encode Boat.dev request payload for ${operation}.`,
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
            detail: `Could not reach Boat.dev API (${new URL(baseUrl).host}).`,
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
        detail: `Boat.dev API returned HTTP ${response.status} during ${operation}.`,
      });
    }
    if (response.status === 204) return undefined as A;
    const json = yield* response.json.pipe(
      Effect.mapError(
        () =>
          new SandboxError({
            operation,
            code: "provider_request_failed",
            detail: `Boat.dev API returned invalid JSON during ${operation}.`,
          }),
      ),
    );
    const decoded = Schema.decodeUnknownOption(schema as Schema.Codec<A>)(json);
    if (Option.isNone(decoded)) {
      return yield* new SandboxError({
        operation,
        code: "provider_request_failed",
        detail: `Unexpected Boat.dev API payload shape during ${operation}.`,
      });
    }
    return decoded.value;
  });

  const exposeHost = (operation: "create" | "resume", externalId: string, port: number) =>
    requestJson(
      operation,
      "POST",
      `/sandboxes/${encodeURIComponent(externalId)}/host`,
      BoatHostResponse,
      { port, public: true },
    ).pipe(
      Effect.catchIf(
        (error) => error.code !== "missing_credentials",
        () =>
          requestJson(
            operation,
            "POST",
            `/sandboxes/${encodeURIComponent(externalId)}/host`,
            BoatHostResponse,
            { port },
          ),
      ),
      Effect.option,
    );

  return {
    create: Effect.fn("RelayBoatSandboxDriver.create")(function* (input) {
      const created = yield* requestJson("create", "POST", "/sandboxes", BoatSandboxEnvelope, {
        name: input.sandboxId,
        machine: mapBoatMachine(input.spec),
        ttlSeconds: input.spec.maxLifetimeMinutes * 60,
        ...(provider.config.defaultEnvironment
          ? { environment: provider.config.defaultEnvironment }
          : {}),
        ...(input.spec.snapshotId ? { snapshotId: input.spec.snapshotId } : {}),
        ...(input.spec.region ? { region: input.spec.region } : {}),
      });
      const box = created.sandbox ?? created;
      const externalId = box.id ?? input.sandboxId;
      const hostRes = yield* exposeHost("create", externalId, input.t3Port);
      const endpointUrl = Option.match(hostRes, {
        onNone: () => box.hostUrl ?? box.url ?? null,
        onSome: (res) => normalizeBoatHost(res) ?? box.hostUrl ?? box.url ?? null,
      });
      yield* requestJson(
        "create",
        "POST",
        `/sandboxes/${encodeURIComponent(externalId)}/commands`,
        Schema.Unknown,
        { command: input.bootstrapScript, detached: true },
      ).pipe(Effect.ignore);
      return {
        externalId,
        status: mapBoatStatus(box.state ?? box.status),
        endpointUrl,
        snapshotId: box.snapshotId ?? input.spec.snapshotId ?? null,
      };
    }),
    pause: Effect.fn("RelayBoatSandboxDriver.pause")(function* (externalId) {
      const res = yield* requestJson(
        "pause",
        "POST",
        `/sandboxes/${encodeURIComponent(externalId)}/stop`,
        BoatSandboxEnvelope,
        {},
      );
      const box = res.sandbox ?? res;
      return {
        externalId: box.id ?? externalId,
        status: "sleeping" as const,
        endpointUrl: box.hostUrl ?? box.url ?? null,
        snapshotId: box.snapshotId ?? null,
      };
    }),
    resume: Effect.fn("RelayBoatSandboxDriver.resume")(function* (externalId, input) {
      const res = yield* requestJson(
        "resume",
        "POST",
        `/sandboxes/${encodeURIComponent(externalId)}/resume`,
        BoatSandboxEnvelope,
        input.maxLifetimeMinutes !== undefined ? { ttlSeconds: input.maxLifetimeMinutes * 60 } : {},
      );
      const box = res.sandbox ?? res;
      const hostRes = yield* exposeHost("resume", externalId, input.t3Port);
      const endpointUrl = Option.match(hostRes, {
        onNone: () => box.hostUrl ?? box.url ?? null,
        onSome: (h) => normalizeBoatHost(h) ?? box.hostUrl ?? box.url ?? null,
      });
      yield* requestJson(
        "resume",
        "POST",
        `/sandboxes/${encodeURIComponent(externalId)}/commands`,
        Schema.Unknown,
        { command: input.bootstrapScript, detached: true },
      ).pipe(Effect.ignore);
      return {
        externalId: box.id ?? externalId,
        status: mapBoatStatus(box.state ?? box.status),
        endpointUrl,
        snapshotId: box.snapshotId ?? null,
      };
    }),
    snapshot: Effect.fn("RelayBoatSandboxDriver.snapshot")(function* (externalId, name) {
      const res = yield* requestJson(
        "snapshot",
        "POST",
        `/sandboxes/${encodeURIComponent(externalId)}/snapshot`,
        BoatSnapshotResponse,
        name ? { name } : {},
      );
      const snapshotId = res.snapshot?.id ?? res.snapshotId ?? res.id;
      if (!snapshotId) {
        return yield* new SandboxError({
          operation: "snapshot",
          code: "provider_request_failed",
          detail: "Boat.dev snapshot response did not include a snapshotId.",
        });
      }
      return { snapshotId };
    }),
    destroy: Effect.fn("RelayBoatSandboxDriver.destroy")(function* (externalId) {
      yield* requestJson(
        "destroy",
        "DELETE",
        `/sandboxes/${encodeURIComponent(externalId)}`,
        Schema.Unknown,
      );
    }),
    list: Effect.fn("RelayBoatSandboxDriver.list")(function* () {
      const res = yield* requestJson("list", "GET", "/sandboxes", BoatListResponse);
      return (res.sandboxes ?? res.data ?? []).map((box) => ({
        externalId: box.id,
        name: box.name ?? null,
        status: mapBoatStatus(box.state ?? box.status),
        endpointUrl: box.hostUrl ?? box.url ?? null,
      }));
    }),
    test: Effect.fn("RelayBoatSandboxDriver.test")(function* () {
      const res = yield* requestJson("test", "GET", "/sandboxes", BoatListResponse);
      const count = (res.sandboxes ?? res.data ?? []).length;
      return {
        ok: true,
        accountLabel: provider.config.defaultEnvironment ?? "Boat.dev",
        detail: `Connected to Boat.dev (${count} active sandbox${count === 1 ? "" : "es"}).`,
      };
    }),
  };
}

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

function extractVercelRouteUrl(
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

function makeRelayVercelDriver(
  http: HttpClient.HttpClient,
  provider: StoredRelaySandboxProvider,
  token: string,
  baseUrl: string,
): RelaySandboxDriver {
  const withTeamQuery = (url: string) => {
    const parsed = new URL(url);
    if (provider.config.teamId) parsed.searchParams.set("teamId", provider.config.teamId);
    if (provider.config.projectId && !parsed.searchParams.has("projectId")) {
      parsed.searchParams.set("projectId", provider.config.projectId);
    }
    return parsed.toString();
  };

  const requestJson = Effect.fnUntraced(function* <A>(
    operation: SandboxError["operation"],
    method: "GET" | "POST" | "DELETE",
    path: string,
    schema: Schema.Top & { readonly Type: A },
    body?: unknown,
  ): Effect.fn.Return<A, SandboxError> {
    let req = HttpClientRequest.make(method)(withTeamQuery(`${baseUrl}${path}`)).pipe(
      HttpClientRequest.bearerToken(token),
      HttpClientRequest.acceptJson,
    );
    if (body !== undefined) {
      req = yield* HttpClientRequest.bodyJson(req, body).pipe(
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
    if (response.status === 204) return undefined as A;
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

  return {
    create: Effect.fn("RelayVercelSandboxDriver.create")(function* (input) {
      const created = yield* requestJson("create", "POST", "/v2/sandboxes", VercelCreateResponse, {
        name: input.sandboxId,
        ...(provider.config.projectId ? { projectId: provider.config.projectId } : {}),
        resources: { vcpus: normalizeVercelVcpus(input.spec.vcpus) },
        ports: [input.t3Port],
        persistent: input.spec.persistent,
        timeout: input.spec.maxLifetimeMinutes * 60_000,
        ...(input.spec.snapshotId
          ? { source: { type: "snapshot", snapshotId: input.spec.snapshotId } }
          : {}),
      });
      const box = created.sandbox ?? created;
      const externalId = box.id ?? box.name ?? input.sandboxId;
      const endpointUrl = extractVercelRouteUrl(box.routes, input.t3Port);
      yield* requestJson(
        "create",
        "POST",
        `/v2/sandboxes/${encodeURIComponent(externalId)}/cmd`,
        Schema.Unknown,
        { cmd: "sh", args: ["-lc", input.bootstrapScript], detached: true },
      ).pipe(Effect.ignore);
      return {
        externalId,
        status: mapVercelStatus(box.status),
        endpointUrl,
        snapshotId: box.snapshotId ?? input.spec.snapshotId ?? null,
      };
    }),
    pause: Effect.fn("RelayVercelSandboxDriver.pause")(function* (externalId) {
      const res = yield* requestJson(
        "pause",
        "POST",
        `/v2/sandboxes/${encodeURIComponent(externalId)}/stop`,
        VercelCreateResponse,
        {},
      );
      const box = res.sandbox ?? res;
      return {
        externalId: box.id ?? externalId,
        status: "sleeping" as const,
        endpointUrl: extractVercelRouteUrl(box.routes, RELAY_SANDBOX_T3_PORT),
        snapshotId: box.snapshotId ?? null,
      };
    }),
    resume: Effect.fn("RelayVercelSandboxDriver.resume")(function* (externalId, input) {
      const res = yield* requestJson(
        "resume",
        "POST",
        `/v2/sandboxes/${encodeURIComponent(externalId)}/start`,
        VercelCreateResponse,
        {},
      );
      const box = res.sandbox ?? res;
      const endpointUrl = extractVercelRouteUrl(box.routes, input.t3Port);
      yield* requestJson(
        "resume",
        "POST",
        `/v2/sandboxes/${encodeURIComponent(externalId)}/cmd`,
        Schema.Unknown,
        { cmd: "sh", args: ["-lc", input.bootstrapScript], detached: true },
      ).pipe(Effect.ignore);
      return {
        externalId: box.id ?? externalId,
        status: mapVercelStatus(box.status),
        endpointUrl,
        snapshotId: box.snapshotId ?? null,
      };
    }),
    snapshot: Effect.fn("RelayVercelSandboxDriver.snapshot")(function* (externalId, name) {
      const res = yield* requestJson(
        "snapshot",
        "POST",
        `/v2/sandboxes/${encodeURIComponent(externalId)}/snapshot`,
        VercelSnapshotResponse,
        name ? { name } : {},
      );
      const snapshotId = res.snapshot?.id ?? res.snapshotId ?? res.id;
      if (!snapshotId) {
        return yield* new SandboxError({
          operation: "snapshot",
          code: "provider_request_failed",
          detail: "Vercel snapshot response did not include a snapshotId.",
        });
      }
      return { snapshotId };
    }),
    destroy: Effect.fn("RelayVercelSandboxDriver.destroy")(function* (externalId) {
      yield* requestJson(
        "destroy",
        "DELETE",
        `/v2/sandboxes/${encodeURIComponent(externalId)}`,
        Schema.Unknown,
      );
    }),
    list: Effect.fn("RelayVercelSandboxDriver.list")(function* () {
      const res = yield* requestJson("list", "GET", "/v2/sandboxes", VercelListResponse);
      return (res.sandboxes ?? []).flatMap((box) => {
        const externalId = box.id ?? box.name;
        if (!externalId) return [];
        return [
          {
            externalId,
            name: box.name ?? null,
            status: mapVercelStatus(box.status),
            endpointUrl: extractVercelRouteUrl(box.routes, RELAY_SANDBOX_T3_PORT),
          },
        ];
      });
    }),
    test: Effect.fn("RelayVercelSandboxDriver.test")(function* () {
      const res = yield* requestJson("test", "GET", "/v2/user", VercelUserResponse);
      const accountLabel = res.user?.username ?? res.user?.email ?? res.user?.name ?? "Vercel";
      return {
        ok: true,
        accountLabel,
        detail: `Connected to Vercel as ${accountLabel}.`,
      };
    }),
  };
}

export const buildRelaySandboxDriver = Effect.fn("RelaySandboxDrivers.build")(function* (input: {
  readonly http: HttpClient.HttpClient;
  readonly provider: StoredRelaySandboxProvider;
  readonly secret: string;
  readonly operation: SandboxError["operation"];
}): Effect.fn.Return<RelaySandboxDriver, SandboxError> {
  const defaultBaseUrl =
    input.provider.kind === "boat" ? DEFAULT_BOAT_API_BASE_URL : DEFAULT_VERCEL_API_BASE_URL;
  const baseUrl = input.provider.config.apiBaseUrl
    ? yield* validatePublicHttpsBaseUrl(input.provider.config.apiBaseUrl, input.operation)
    : defaultBaseUrl;
  return input.provider.kind === "boat"
    ? makeRelayBoatDriver(input.http, input.provider, input.secret, baseUrl)
    : makeRelayVercelDriver(input.http, input.provider, input.secret, baseUrl);
});
