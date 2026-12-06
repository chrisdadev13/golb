import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_SANDBOX_SPEC,
  EnvironmentId,
  type IsoDateTime,
  type ManagedSandbox,
  type Project,
  ProjectId,
  SandboxId,
  SandboxProviderId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";

import type * as SandboxOrchestratorService from "../sandbox/SandboxOrchestratorService.ts";
import {
  provisionSandboxForDelegation,
  resolveExistingSandboxTarget,
} from "./sandboxDelegation.ts";

const nowIso = "2026-12-05T17:00:00.000Z" as IsoDateTime;
const sandboxId = SandboxId.make("sb-delegate123456");
const remoteEnvId = EnvironmentId.make("env:sandbox-worker-1");
const projectId = ProjectId.make("proj:sandbox-delegate");
const parentThreadId = ThreadId.make("thread:parent-1");
const providerId = SandboxProviderId.make("boat-1");

const makeSandbox = (overrides: Partial<ManagedSandbox> = {}): ManagedSandbox => ({
  sandboxId,
  providerId,
  providerKind: "boat",
  providerLabel: "Boat",
  externalId: "boat_1",
  environmentId: remoteEnvId,
  projectId,
  projectTitle: "Acme App",
  repoUrl: "https://github.com/acme/app.git",
  branch: "feat/sandbox",
  threadId: parentThreadId,
  status: "running",
  endpointUrl: "https://sb-1.boat.test",
  spec: DEFAULT_SANDBOX_SPEC,
  snapshotId: null,
  errorMessage: null,
  createdAt: nowIso,
  updatedAt: nowIso,
  lastActiveAt: nowIso,
  ...overrides,
});

const sampleProject = {
  id: projectId,
  title: "Acme App",
  workspaceRoot: "/home/user/acme",
  repositoryIdentity: {
    canonicalKey: "github.com/acme/app",
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: "https://github.com/acme/app.git",
    },
  },
} as unknown as Project;

describe("sandboxDelegation", () => {
  it.effect("resumes a sleeping sandbox target and resolves its linked environmentId", () =>
    Effect.gen(function* () {
      let resumedId: string | null = null;
      const orchestrator = {
        list: () => Effect.succeed({ sandboxes: [makeSandbox({ status: "sleeping" })] }),
        resume: ({ sandboxId: id }: { readonly sandboxId: SandboxId }) => {
          resumedId = id;
          return Effect.succeed({
            sandbox: makeSandbox({ status: "running", environmentId: remoteEnvId }),
            connection: null,
          });
        },
      } as unknown as SandboxOrchestratorService.SandboxOrchestratorService["Service"];

      const resolved = yield* resolveExistingSandboxTarget(Option.some(orchestrator), sandboxId);
      expect(resumedId).toBe(sandboxId);
      expect(resolved).toEqual({ sandboxId, environmentId: remoteEnvId });
    }),
  );

  it.effect(
    "provisions a fresh sandbox for isolation:'sandbox' using project repo and branch",
    () =>
      Effect.gen(function* () {
        let createPayload: unknown;
        const orchestrator = {
          create: (input: unknown) => {
            createPayload = input;
            return Effect.succeed({
              sandbox: makeSandbox(),
              connection: null,
            });
          },
        } as unknown as SandboxOrchestratorService.SandboxOrchestratorService["Service"];

        const provisioned = yield* provisionSandboxForDelegation({
          orchestrator: Option.some(orchestrator),
          project: sampleProject,
          branch: "feat/fanout",
          parentThreadId,
          title: "Run tests in cloud",
          options: {
            providerId,
            preset: "large",
            ingressMode: "tunnel",
            destroyOnSettle: true,
          },
        });

        expect(provisioned).toEqual({ sandboxId, environmentId: remoteEnvId });
        expect(createPayload).toMatchObject({
          providerId,
          projectId,
          projectTitle: "Acme App",
          repoUrl: "https://github.com/acme/app.git",
          branch: "feat/fanout",
          threadId: parentThreadId,
          label: "Run tests in cloud",
          spec: {
            preset: "large",
            ingressMode: "tunnel",
            destroyOnSettle: true,
          },
        });
      }),
  );

  it.effect(
    "fails cleanly with actionable guidance when a provisioned sandbox is not yet paired",
    () =>
      Effect.gen(function* () {
        const orchestrator = {
          create: () =>
            Effect.succeed({
              sandbox: makeSandbox({ environmentId: null }),
              connection: null,
            }),
        } as unknown as SandboxOrchestratorService.SandboxOrchestratorService["Service"];

        const exit = yield* Effect.exit(
          provisionSandboxForDelegation({
            orchestrator: Option.some(orchestrator),
            project: sampleProject,
            branch: "main",
            parentThreadId,
          }),
        );
        expect(Exit.isFailure(exit)).toBe(true);
      }),
  );
});
