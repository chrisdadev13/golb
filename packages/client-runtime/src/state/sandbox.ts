import { type SandboxConnectionBootstrap, WS_METHODS } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";

import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  type ConnectionCatalogEntry,
} from "../connection/catalog.ts";
import { BearerConnectionTarget } from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "./runtime.ts";

export function createSandboxEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, E>,
) {
  const scheduler = createAtomCommandScheduler();
  const serialByEnvironment = {
    mode: "serial" as const,
    key: ({ environmentId }: { environmentId: string }) => environmentId,
  };

  return {
    listQuery: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:sandbox:list",
      tag: WS_METHODS.sandboxList,
    }),
    list: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:list-command",
      tag: WS_METHODS.sandboxList,
    }),
    create: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:create",
      tag: WS_METHODS.sandboxCreate,
    }),
    pause: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:pause",
      tag: WS_METHODS.sandboxPause,
      scheduler,
      concurrency: serialByEnvironment,
    }),
    resume: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:resume",
      tag: WS_METHODS.sandboxResume,
      scheduler,
      concurrency: serialByEnvironment,
    }),
    destroy: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:destroy",
      tag: WS_METHODS.sandboxDestroy,
      scheduler,
      concurrency: serialByEnvironment,
    }),
    snapshot: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:snapshot",
      tag: WS_METHODS.sandboxSnapshot,
      scheduler,
      concurrency: serialByEnvironment,
    }),
    listBaseSnapshotsQuery: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:sandbox:list-base-snapshots",
      tag: WS_METHODS.sandboxListBaseSnapshots,
    }),
    listBaseSnapshots: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:list-base-snapshots-command",
      tag: WS_METHODS.sandboxListBaseSnapshots,
    }),
    bakeBaseSnapshot: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:bake-base-snapshot",
      tag: WS_METHODS.sandboxBakeBaseSnapshot,
      scheduler,
      concurrency: serialByEnvironment,
    }),
    reconcile: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:reconcile",
      tag: WS_METHODS.sandboxReconcile,
      scheduler,
      concurrency: serialByEnvironment,
    }),
    testProvider: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:test-provider",
      tag: WS_METHODS.sandboxTestProvider,
    }),
    getThreadCiModeQuery: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:sandbox:get-thread-ci-mode",
      tag: WS_METHODS.sandboxGetThreadCiMode,
    }),
    getThreadCiMode: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:get-thread-ci-mode-command",
      tag: WS_METHODS.sandboxGetThreadCiMode,
    }),
    setThreadCiMode: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:set-thread-ci-mode",
      tag: WS_METHODS.sandboxSetThreadCiMode,
      scheduler,
      concurrency: serialByEnvironment,
    }),
    ciExec: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:ci-exec",
      tag: WS_METHODS.sandboxCiExec,
    }),
  };
}

const SANDBOX_CONNECTION_ID_PREFIX = "sandbox:";

function isSandboxConnectionId(connectionId: string): boolean {
  return connectionId.startsWith(SANDBOX_CONNECTION_ID_PREFIX);
}

export function isSandboxConnectionEntry(entry: ConnectionCatalogEntry): boolean {
  if (
    entry.target._tag === "BearerConnectionTarget" &&
    isSandboxConnectionId(entry.target.connectionId)
  ) {
    return true;
  }
  return (entry.alternateRoutes ?? []).some(
    (route) =>
      route.target._tag === "BearerConnectionTarget" &&
      isSandboxConnectionId(route.target.connectionId),
  );
}

function buildSandboxConnectionRegistration(
  connection: SandboxConnectionBootstrap,
): BearerConnectionRegistration {
  const connectionId = `${SANDBOX_CONNECTION_ID_PREFIX}${connection.environmentId}`;
  const target = new BearerConnectionTarget({
    environmentId: connection.environmentId,
    label: connection.label,
    connectionId,
  });
  const profile = new BearerConnectionProfile({
    connectionId,
    environmentId: connection.environmentId,
    label: connection.label,
    httpBaseUrl: connection.httpBaseUrl,
    wsBaseUrl: connection.wsBaseUrl,
  });
  return new BearerConnectionRegistration({
    target,
    profile,
    credential: new BearerConnectionCredential({ token: connection.token }),
  });
}

export const registerSandboxEnvironmentConnection = Effect.fn(
  "clientRuntime.state.sandbox.registerSandboxEnvironmentConnection",
)(function* (connection: SandboxConnectionBootstrap) {
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  return yield* registry.register(buildSandboxConnectionRegistration(connection), {
    useRegistrationLabel: true,
  });
});
