import {
  RelayApi,
  RelayClientPrincipal,
  RelayInternalError,
  RelaySandboxBadRequestError,
  RelaySandboxConflictError,
  RelaySandboxNotFoundError,
  RelaySandboxUnavailableError,
  RelaySandboxUpstreamError,
} from "@t3tools/contracts/relay";
import * as Effect from "effect/Effect";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import * as RelaySandboxControlPlane from "./RelaySandboxControlPlane.ts";

const currentTraceId = Effect.currentParentSpan.pipe(
  Effect.map((span) => (span._tag === "Span" ? span.traceId : "relay-trace-unavailable")),
  Effect.orElseSucceed(() => "relay-trace-unavailable"),
);

const appendNoStoreHeaders = HttpEffect.appendPreResponseHandler((_request, response) =>
  Effect.succeed(
    HttpServerResponse.setHeaders(response, {
      "cache-control": "no-store",
      pragma: "no-cache",
    }),
  ),
);

type RelaySandboxApiError =
  | RelaySandboxBadRequestError
  | RelaySandboxNotFoundError
  | RelaySandboxConflictError
  | RelaySandboxUpstreamError
  | RelaySandboxUnavailableError
  | RelayInternalError;

// Shares the enclosing HTTP route handler span.
const mapControlPlaneError = Effect.fnUntraced(function* (
  error: RelaySandboxControlPlane.RelaySandboxControlPlaneError,
): Effect.fn.Return<never, RelaySandboxApiError> {
  const traceId = yield* currentTraceId;
  switch (error.category) {
    case "bad_request":
      return yield* new RelaySandboxBadRequestError({
        code: "sandbox_bad_request",
        detail: error.detail,
        traceId,
      });
    case "not_found":
      return yield* new RelaySandboxNotFoundError({
        code: "sandbox_not_found",
        detail: error.detail,
        traceId,
      });
    case "concurrency_limit":
      return yield* new RelaySandboxConflictError({
        code: "sandbox_concurrency_limit",
        detail: error.detail,
        traceId,
      });
    case "upstream":
      return yield* new RelaySandboxUpstreamError({
        code: "sandbox_upstream_error",
        detail: error.detail,
        traceId,
      });
    case "unavailable":
      return yield* new RelaySandboxUnavailableError({
        code: "sandbox_control_plane_unavailable",
        detail: error.detail,
        traceId,
      });
    case "internal":
      return yield* new RelayInternalError({
        code: "internal_error",
        reason: "internal_error",
        traceId,
      });
  }
});

export const layerApi = HttpApiBuilder.group(
  RelayApi,
  "sandboxes",
  Effect.fnUntraced(function* (handlers) {
    const controlPlane = yield* RelaySandboxControlPlane.RelaySandboxControlPlane;
    return handlers
      .handle(
        "listSandboxProviders",
        Effect.fn("relay.api.sandboxes.listSandboxProviders")(function* () {
          yield* appendNoStoreHeaders;
          const { userId } = yield* RelayClientPrincipal;
          const providers = yield* controlPlane
            .listProviders(userId)
            .pipe(Effect.catch(mapControlPlaneError));
          return { providers: [...providers] };
        }),
      )
      .handle(
        "upsertSandboxProvider",
        Effect.fn("relay.api.sandboxes.upsertSandboxProvider")(function* ({ payload }) {
          yield* appendNoStoreHeaders;
          const { userId } = yield* RelayClientPrincipal;
          const provider = yield* controlPlane
            .upsertProvider(userId, payload)
            .pipe(Effect.catch(mapControlPlaneError));
          return { provider };
        }),
      )
      .handle(
        "deleteSandboxProvider",
        Effect.fn("relay.api.sandboxes.deleteSandboxProvider")(function* ({ params }) {
          const { userId } = yield* RelayClientPrincipal;
          const ok = yield* controlPlane
            .deleteProvider(userId, params.providerId)
            .pipe(Effect.catch(mapControlPlaneError));
          return { ok };
        }),
      )
      .handle(
        "testSandboxProvider",
        Effect.fn("relay.api.sandboxes.testSandboxProvider")(function* ({ params }) {
          const { userId } = yield* RelayClientPrincipal;
          return yield* controlPlane
            .testProvider(userId, params.providerId)
            .pipe(Effect.catch(mapControlPlaneError));
        }),
      )
      .handle(
        "listSandboxes",
        Effect.fn("relay.api.sandboxes.listSandboxes")(function* ({ query }) {
          const { userId } = yield* RelayClientPrincipal;
          return yield* controlPlane
            .listSandboxes(userId, { includeDestroyed: query.includeDestroyed === "true" })
            .pipe(Effect.catch(mapControlPlaneError));
        }),
      )
      .handle(
        "createSandbox",
        Effect.fn("relay.api.sandboxes.createSandbox")(function* ({ payload }) {
          yield* appendNoStoreHeaders;
          const { userId } = yield* RelayClientPrincipal;
          return yield* controlPlane
            .createSandbox(userId, payload)
            .pipe(Effect.catch(mapControlPlaneError));
        }),
      )
      .handle(
        "pauseSandbox",
        Effect.fn("relay.api.sandboxes.pauseSandbox")(function* ({ params }) {
          const { userId } = yield* RelayClientPrincipal;
          return yield* controlPlane
            .pauseSandbox(userId, params.sandboxId)
            .pipe(Effect.catch(mapControlPlaneError));
        }),
      )
      .handle(
        "resumeSandbox",
        Effect.fn("relay.api.sandboxes.resumeSandbox")(function* ({ params }) {
          yield* appendNoStoreHeaders;
          const { userId } = yield* RelayClientPrincipal;
          return yield* controlPlane
            .resumeSandbox(userId, params.sandboxId)
            .pipe(Effect.catch(mapControlPlaneError));
        }),
      )
      .handle(
        "snapshotSandbox",
        Effect.fn("relay.api.sandboxes.snapshotSandbox")(function* ({ params, payload }) {
          const { userId } = yield* RelayClientPrincipal;
          return yield* controlPlane
            .snapshotSandbox(userId, params.sandboxId, payload.name)
            .pipe(Effect.catch(mapControlPlaneError));
        }),
      )
      .handle(
        "destroySandbox",
        Effect.fn("relay.api.sandboxes.destroySandbox")(function* ({ params, query }) {
          const { userId } = yield* RelayClientPrincipal;
          return yield* controlPlane
            .destroySandbox(userId, params.sandboxId, query.force === "true")
            .pipe(Effect.catch(mapControlPlaneError));
        }),
      )
      .handle(
        "reconcileSandboxes",
        Effect.fn("relay.api.sandboxes.reconcileSandboxes")(function* ({ payload }) {
          const { userId } = yield* RelayClientPrincipal;
          return yield* controlPlane
            .reconcileSandboxes(userId, payload)
            .pipe(Effect.catch(mapControlPlaneError));
        }),
      );
  }),
);
