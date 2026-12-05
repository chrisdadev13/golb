import {
  createSandboxEnvironmentAtoms,
  registerSandboxEnvironmentConnection,
} from "@t3tools/client-runtime/state/sandbox";
import { createRuntimeCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ManagedSandbox, SandboxConnectionBootstrap } from "@t3tools/contracts";
import { useMessages } from "gt-react";

import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironmentQuery } from "./query";

export const sandboxEnvironment = createSandboxEnvironmentAtoms(connectionAtomRuntime);

export const registerSandboxConnectionCommand = createRuntimeCommand(connectionAtomRuntime, {
  label: "sandbox:register-connection",
  execute: (connection: SandboxConnectionBootstrap) =>
    registerSandboxEnvironmentConnection(connection),
});

const EMPTY_SANDBOXES: ReadonlyArray<ManagedSandbox> = [];

export function useManagedSandboxes(
  environmentId: EnvironmentId | null,
  includeDestroyed = false,
): {
  readonly sandboxes: ReadonlyArray<ManagedSandbox>;
  readonly loaded: boolean;
  readonly error: string | null;
  readonly refresh: () => void;
} {
  const resolve = useMessages();
  const query = useEnvironmentQuery(
    environmentId === null
      ? null
      : sandboxEnvironment.listQuery({
          environmentId,
          input: { includeDestroyed },
        }),
    resolve,
  );
  return {
    sandboxes: query.data?.sandboxes ?? EMPTY_SANDBOXES,
    loaded: query.data !== null,
    error: query.error,
    refresh: query.refresh,
  };
}
