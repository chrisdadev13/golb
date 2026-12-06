import {
  createSandboxEnvironmentAtoms,
  registerSandboxEnvironmentConnection,
} from "@t3tools/client-runtime/state/sandbox";
import { createRuntimeCommand } from "@t3tools/client-runtime/state/runtime";
import {
  CommandId,
  ProjectId,
  type EnvironmentId,
  type ManagedSandbox,
  type SandboxBaseSnapshot,
  type SandboxConnectionBootstrap,
  type SandboxProviderId,
  type SandboxSpec,
  type ThreadCiModeConfig,
  type ThreadId,
} from "@t3tools/contracts";
import {
  cloneUrlForProtocol,
  cloneUrlRepositoryPath,
  withoutRemoteUrlCredentials,
} from "@t3tools/shared/cloneUrl";
import { useMessages } from "gt-react";
import { create } from "zustand";

import { connectionAtomRuntime } from "../connection/runtime";
import { newProjectId, randomUUID } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentPresentations } from "./presentation";
import { environmentProjects, projectEnvironment } from "./projects";
import { useEnvironmentQuery } from "./query";
import { environmentServerConfigsAtom, serverEnvironment } from "./server";
import { environmentSession } from "./session";
import { environmentShell } from "./shell";
import { waitForAtomValue } from "./waitForAtomValue";

export const sandboxEnvironment = createSandboxEnvironmentAtoms(connectionAtomRuntime);

export const registerSandboxConnectionCommand = createRuntimeCommand(connectionAtomRuntime, {
  label: "sandbox:register-connection",
  execute: (connection: SandboxConnectionBootstrap) =>
    registerSandboxEnvironmentConnection(connection),
});

const EMPTY_SANDBOXES: ReadonlyArray<ManagedSandbox> = [];
const EMPTY_BASE_SNAPSHOTS: ReadonlyArray<SandboxBaseSnapshot> = [];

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

export function useSandboxBaseSnapshots(
  environmentId: EnvironmentId | null,
  providerId?: SandboxProviderId,
): {
  readonly baseSnapshots: ReadonlyArray<SandboxBaseSnapshot>;
  readonly loaded: boolean;
  readonly error: string | null;
  readonly refresh: () => void;
} {
  const resolve = useMessages();
  const query = useEnvironmentQuery(
    environmentId === null
      ? null
      : sandboxEnvironment.listBaseSnapshotsQuery({
          environmentId,
          input: providerId ? { providerId } : {},
        }),
    resolve,
  );
  return {
    baseSnapshots: query.data?.baseSnapshots ?? EMPTY_BASE_SNAPSHOTS,
    loaded: query.data !== null,
    error: query.error,
    refresh: query.refresh,
  };
}

export function useThreadCiMode(
  environmentId: EnvironmentId | null,
  threadId: ThreadId | null,
): {
  readonly config: ThreadCiModeConfig | null;
  readonly runner: ManagedSandbox | null;
  readonly loaded: boolean;
  readonly error: string | null;
  readonly refresh: () => void;
} {
  const resolve = useMessages();
  const query = useEnvironmentQuery(
    environmentId === null || threadId === null
      ? null
      : sandboxEnvironment.getThreadCiModeQuery({
          environmentId,
          input: { threadId },
        }),
    resolve,
  );
  return {
    config: query.data?.config ?? null,
    runner: query.data?.runner ?? null,
    loaded: query.data !== null,
    error: query.error,
    refresh: query.refresh,
  };
}

export interface DraftCiModeTarget {
  readonly enabled: boolean;
  readonly providerId: SandboxProviderId;
  readonly spec?: SandboxSpec | undefined;
  readonly strictLocalGuard: boolean;
}

const CI_MODE_PROJECT_DEFAULTS_STORAGE_KEY = "t3code:ci-mode-defaults:v1";

function loadSavedProjectCiModeDefaults(): Readonly<Record<string, DraftCiModeTarget>> {
  const storage = readBrowserLocalStorage();
  if (!storage) return {};
  try {
    const raw = storage.getItem(CI_MODE_PROJECT_DEFAULTS_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const result: Record<string, DraftCiModeTarget> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value !== "object" || value === null || Array.isArray(value)) continue;
      const entry = value as Record<string, unknown>;
      if (typeof entry.providerId !== "string") continue;
      const spec =
        typeof entry.spec === "object" && entry.spec !== null && !Array.isArray(entry.spec)
          ? (entry.spec as SandboxSpec)
          : undefined;
      result[key] = {
        enabled: entry.enabled === true,
        providerId: entry.providerId as SandboxProviderId,
        ...(spec ? { spec } : {}),
        strictLocalGuard: entry.strictLocalGuard === true,
      };
    }
    return result;
  } catch {
    return {};
  }
}

function persistProjectCiModeDefaults(defaults: Readonly<Record<string, DraftCiModeTarget>>): void {
  const storage = readBrowserLocalStorage();
  if (!storage) return;
  try {
    if (Object.keys(defaults).length === 0) {
      storage.removeItem(CI_MODE_PROJECT_DEFAULTS_STORAGE_KEY);
    } else {
      storage.setItem(CI_MODE_PROJECT_DEFAULTS_STORAGE_KEY, JSON.stringify(defaults));
    }
  } catch {
    // Ignore storage quota / privacy mode errors.
  }
}

interface DraftCiModeStoreState {
  readonly targetsByKey: Readonly<Record<string, DraftCiModeTarget>>;
  readonly projectDefaultsByKey: Readonly<Record<string, DraftCiModeTarget>>;
  readonly setProjectDefault: (
    projectKey: string,
    draftKey: string | undefined,
    target: DraftCiModeTarget,
  ) => void;
  readonly clearTarget: (key: string) => void;
  readonly resolveTarget: (
    draftKey: string,
    projectKey: string,
    validProviderIds: ReadonlySet<SandboxProviderId>,
  ) => DraftCiModeTarget | null;
}

export const useDraftCiModeStore = create<DraftCiModeStoreState>((set, get) => ({
  targetsByKey: {},
  projectDefaultsByKey: loadSavedProjectCiModeDefaults(),
  setProjectDefault: (projectKey, draftKey, target) =>
    set((state) => {
      const normalized: DraftCiModeTarget = {
        enabled: target.enabled,
        providerId: target.providerId,
        ...(target.spec ? { spec: target.spec } : {}),
        strictLocalGuard: target.strictLocalGuard,
      };
      const nextDefaults = {
        ...state.projectDefaultsByKey,
        [projectKey]: normalized,
      };
      persistProjectCiModeDefaults(nextDefaults);
      if (draftKey && draftKey in state.targetsByKey) {
        const { [draftKey]: _omit, ...restTargets } = state.targetsByKey;
        return { projectDefaultsByKey: nextDefaults, targetsByKey: restTargets };
      }
      return { projectDefaultsByKey: nextDefaults };
    }),
  clearTarget: (key) =>
    set((state) => {
      if (!(key in state.targetsByKey)) return state;
      const { [key]: _omit, ...rest } = state.targetsByKey;
      return { targetsByKey: rest };
    }),
  resolveTarget: (draftKey, projectKey, validProviderIds) => {
    const state = get();
    const candidate =
      state.targetsByKey[draftKey] ?? state.projectDefaultsByKey[projectKey] ?? null;
    if (!candidate || !candidate.enabled || !validProviderIds.has(candidate.providerId)) {
      return null;
    }
    return candidate;
  },
}));

export interface DraftCloudTarget {
  readonly mode: "new";
  readonly providerId: SandboxProviderId;
  readonly spec?: SandboxSpec | undefined;
  readonly syncLocalWork: boolean;
}

const CLOUD_PROJECT_DEFAULTS_STORAGE_KEY = "t3code:cloud-target-defaults:v1";

export function cloudProjectDefaultKey(environmentId: EnvironmentId, projectId: ProjectId): string {
  return `${environmentId}:${projectId}`;
}

function readBrowserLocalStorage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

function loadSavedProjectCloudDefaults(): Readonly<Record<string, DraftCloudTarget>> {
  const storage = readBrowserLocalStorage();
  if (!storage) return {};
  try {
    const raw = storage.getItem(CLOUD_PROJECT_DEFAULTS_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const result: Record<string, DraftCloudTarget> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value !== "object" || value === null || Array.isArray(value)) continue;
      const entry = value as Record<string, unknown>;
      if (entry.mode !== "new" || typeof entry.providerId !== "string") continue;
      const spec =
        typeof entry.spec === "object" && entry.spec !== null && !Array.isArray(entry.spec)
          ? (entry.spec as SandboxSpec)
          : undefined;
      result[key] = {
        mode: "new",
        providerId: entry.providerId as SandboxProviderId,
        ...(spec ? { spec } : {}),
        syncLocalWork: entry.syncLocalWork === true,
      };
    }
    return result;
  } catch {
    return {};
  }
}

function persistProjectCloudDefaults(defaults: Readonly<Record<string, DraftCloudTarget>>): void {
  const storage = readBrowserLocalStorage();
  if (!storage) return;
  try {
    if (Object.keys(defaults).length === 0) {
      storage.removeItem(CLOUD_PROJECT_DEFAULTS_STORAGE_KEY);
    } else {
      storage.setItem(CLOUD_PROJECT_DEFAULTS_STORAGE_KEY, JSON.stringify(defaults));
    }
  } catch {
    // Ignore storage quota / privacy mode errors.
  }
}

interface DraftCloudTargetStoreState {
  readonly targetsByKey: Readonly<Record<string, DraftCloudTarget>>;
  readonly projectDefaultsByKey: Readonly<Record<string, DraftCloudTarget>>;
  readonly setTarget: (key: string, target: DraftCloudTarget) => void;
  readonly clearTarget: (key: string) => void;
  readonly setProjectDefault: (
    projectKey: string,
    draftKey: string | undefined,
    target: DraftCloudTarget,
  ) => void;
  readonly clearProjectDefault: (projectKey: string, draftKey: string | undefined) => void;
  readonly getTarget: (key: string) => DraftCloudTarget | null;
  readonly resolveTarget: (
    draftKey: string,
    projectKey: string,
    validProviderIds: ReadonlySet<SandboxProviderId>,
  ) => DraftCloudTarget | null;
}

export const useDraftCloudTargetStore = create<DraftCloudTargetStoreState>((set, get) => ({
  targetsByKey: {},
  projectDefaultsByKey: loadSavedProjectCloudDefaults(),
  setTarget: (key, target) =>
    set((state) => ({
      targetsByKey: {
        ...state.targetsByKey,
        [key]: target,
      },
    })),
  clearTarget: (key) =>
    set((state) => {
      if (!(key in state.targetsByKey)) return state;
      const { [key]: _omit, ...rest } = state.targetsByKey;
      return { targetsByKey: rest };
    }),
  setProjectDefault: (projectKey, draftKey, target) =>
    set((state) => {
      const normalized: DraftCloudTarget = {
        mode: "new",
        providerId: target.providerId,
        ...(target.spec ? { spec: target.spec } : {}),
        syncLocalWork: target.syncLocalWork,
      };
      const nextDefaults = {
        ...state.projectDefaultsByKey,
        [projectKey]: normalized,
      };
      persistProjectCloudDefaults(nextDefaults);
      if (draftKey && draftKey in state.targetsByKey) {
        const { [draftKey]: _omit, ...restTargets } = state.targetsByKey;
        return { projectDefaultsByKey: nextDefaults, targetsByKey: restTargets };
      }
      return { projectDefaultsByKey: nextDefaults };
    }),
  clearProjectDefault: (projectKey, draftKey) =>
    set((state) => {
      const hasDefault = projectKey in state.projectDefaultsByKey;
      const hasDraft = Boolean(draftKey && draftKey in state.targetsByKey);
      if (!hasDefault && !hasDraft) return state;
      let nextDefaults = state.projectDefaultsByKey;
      if (hasDefault) {
        const { [projectKey]: _omitDefault, ...restDefaults } = state.projectDefaultsByKey;
        nextDefaults = restDefaults;
        persistProjectCloudDefaults(nextDefaults);
      }
      let nextTargets = state.targetsByKey;
      if (draftKey && hasDraft) {
        const { [draftKey]: _omitDraft, ...restTargets } = state.targetsByKey;
        nextTargets = restTargets;
      }
      return { projectDefaultsByKey: nextDefaults, targetsByKey: nextTargets };
    }),
  getTarget: (key) => get().targetsByKey[key] ?? null,
  resolveTarget: (draftKey, projectKey, validProviderIds) => {
    const state = get();
    const candidate =
      state.targetsByKey[draftKey] ?? state.projectDefaultsByKey[projectKey] ?? null;
    if (!candidate || !validProviderIds.has(candidate.providerId)) return null;
    return candidate;
  },
}));

export type CloudLaunchStepId = "provision" | "connect" | "workspace" | "start";
export type CloudLaunchStepStatus = "pending" | "running" | "done" | "failed";

export interface CloudLaunchStep {
  readonly id: CloudLaunchStepId;
  readonly status: CloudLaunchStepStatus;
  readonly startedAt: string | null;
  readonly endedAt: string | null;
}

export interface CloudLaunchProgress {
  readonly routeThreadKey: string;
  readonly draftId: string | null;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly mode: "new" | "existing";
  readonly providerLabel: string;
  readonly projectTitle: string;
  readonly branch: string | null;
  readonly title: string;
  readonly promptPreview: string;
  readonly startedAt: string;
  readonly steps: ReadonlyArray<CloudLaunchStep>;
}

const CLOUD_LAUNCH_STEP_ORDER: ReadonlyArray<CloudLaunchStepId> = [
  "provision",
  "connect",
  "workspace",
  "start",
];

interface CloudLaunchProgressStoreState {
  readonly launchesByKey: Readonly<Record<string, CloudLaunchProgress>>;
  readonly startLaunch: (input: {
    readonly routeThreadKey: string;
    readonly draftId: string | null;
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly mode: "new" | "existing";
    readonly providerLabel: string;
    readonly projectTitle: string;
    readonly branch: string | null;
    readonly title: string;
    readonly promptPreview: string;
  }) => void;
  readonly advanceStep: (routeThreadKey: string, nextStep: CloudLaunchStepId) => void;
  readonly transferLaunch: (
    fromRouteKey: string,
    toRouteKey: string,
    remoteEnvironmentId: EnvironmentId,
  ) => void;
  readonly clearLaunch: (routeThreadKey: string) => void;
}

export const useCloudLaunchProgressStore = create<CloudLaunchProgressStoreState>((set) => ({
  launchesByKey: {},
  startLaunch: (input) =>
    set((state) => {
      const now = new Date().toISOString();
      return {
        launchesByKey: {
          ...state.launchesByKey,
          [input.routeThreadKey]: {
            ...input,
            startedAt: now,
            steps: CLOUD_LAUNCH_STEP_ORDER.map((id, index) => ({
              id,
              status: index === 0 ? "running" : "pending",
              startedAt: index === 0 ? now : null,
              endedAt: null,
            })),
          },
        },
      };
    }),
  advanceStep: (routeThreadKey, nextStep) =>
    set((state) => {
      const current = state.launchesByKey[routeThreadKey];
      if (!current) return state;
      const now = new Date().toISOString();
      const targetIndex = CLOUD_LAUNCH_STEP_ORDER.indexOf(nextStep);
      if (targetIndex < 0) return state;
      return {
        launchesByKey: {
          ...state.launchesByKey,
          [routeThreadKey]: {
            ...current,
            steps: current.steps.map((step, index) => {
              if (index < targetIndex) {
                return {
                  ...step,
                  status: "done",
                  startedAt: step.startedAt ?? now,
                  endedAt: step.endedAt ?? now,
                };
              }
              if (index === targetIndex) {
                return {
                  ...step,
                  status: "running",
                  startedAt: step.startedAt ?? now,
                  endedAt: null,
                };
              }
              return step;
            }),
          },
        },
      };
    }),
  transferLaunch: (fromRouteKey, toRouteKey, remoteEnvironmentId) =>
    set((state) => {
      const current = state.launchesByKey[fromRouteKey];
      if (!current) return state;
      const { [fromRouteKey]: _omit, ...rest } = state.launchesByKey;
      return {
        launchesByKey: {
          ...rest,
          [toRouteKey]: {
            ...current,
            routeThreadKey: toRouteKey,
            environmentId: remoteEnvironmentId,
          },
        },
      };
    }),
  clearLaunch: (routeThreadKey) =>
    set((state) => {
      if (!(routeThreadKey in state.launchesByKey)) return state;
      const { [routeThreadKey]: _omit, ...rest } = state.launchesByKey;
      return { launchesByKey: rest };
    }),
}));

export function isSleepingManagedSandboxStatus(status: ManagedSandbox["status"]): boolean {
  return status === "sleeping" || status === "stopped";
}

export async function waitForSandboxEnvironmentConnected(
  environmentId: EnvironmentId,
  timeoutMs = 30_000,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  const connected = await waitForAtomValue({
    registry: appAtomRegistry,
    atom: environmentPresentations.presentationAtom(environmentId),
    predicate: (presentation) =>
      presentation?.connection.phase === "connected" && presentation.serverConfig !== null,
    timeoutMs,
  });
  if (!connected) return false;

  // Orchestration mutations check cached session scopes synchronously; ensure session state
  // has loaded before returning so freshly paired sandboxes are not rejected as unauthorized.
  const remainingMs = Math.max(0, deadline - Date.now());
  return waitForAtomValue({
    registry: appAtomRegistry,
    atom: environmentSession.sessionStateAtom(environmentId),
    predicate: (result) => result._tag === "Success",
    timeoutMs: remainingMs,
  });
}

export async function ensureSandboxProjectReady(input: {
  readonly environmentId: EnvironmentId;
  readonly projectTitle: string;
  readonly createProject: (args: {
    readonly environmentId: EnvironmentId;
    readonly input: {
      readonly projectId: ProjectId;
      readonly commandId: CommandId;
      readonly title: string;
      readonly workspaceRoot: string;
      readonly createWorkspaceRootIfMissing: boolean;
      readonly defaultModelSelection: null;
    };
  }) => Promise<{ readonly _tag: string }>;
  readonly timeoutMs?: number | undefined;
}): Promise<ProjectId | null> {
  const timeoutMs = input.timeoutMs ?? 20_000;
  const shellReady = await waitForAtomValue({
    registry: appAtomRegistry,
    atom: environmentShell.statusAtom(input.environmentId),
    predicate: (status) => status === "live",
    timeoutMs,
  });
  if (!shellReady) return null;

  const existing = appAtomRegistry
    .get(environmentProjects.projectsAtom)
    .find((project) => project.environmentId === input.environmentId);
  if (existing) return existing.id;

  const config = appAtomRegistry.get(serverEnvironment.configValueAtom(input.environmentId));
  const workspaceRoot = config?.cwd;
  if (!workspaceRoot) return null;

  const projectId = newProjectId();
  const commandId = CommandId.make(randomUUID());
  const created = await input.createProject({
    environmentId: input.environmentId,
    input: {
      projectId,
      commandId,
      title: input.projectTitle,
      workspaceRoot,
      createWorkspaceRootIfMissing: false,
      defaultModelSelection: null,
    },
  });
  if (created._tag !== "Success") return null;

  await waitForAtomValue({
    registry: appAtomRegistry,
    atom: environmentProjects.projectsAtom,
    predicate: (projects) =>
      projects.some(
        (project) => project.environmentId === input.environmentId && project.id === projectId,
      ),
    timeoutMs: 10_000,
  });
  return projectId;
}

export async function findManagedSandboxForEnvironment(input: {
  readonly targetEnvironmentId: EnvironmentId;
  readonly listSandboxes: (args: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly includeDestroyed?: boolean };
  }) => Promise<
    | {
        readonly _tag: "Success";
        readonly value: { readonly sandboxes: ReadonlyArray<ManagedSandbox> };
      }
    | { readonly _tag: string }
  >;
}): Promise<{
  readonly hostEnvironmentId: EnvironmentId;
  readonly sandbox: ManagedSandbox;
} | null> {
  const configs = appAtomRegistry.get(environmentServerConfigsAtom);
  for (const [hostEnvironmentId, config] of configs) {
    if (config.environment.capabilities.cloudSandboxes !== true) continue;
    const listed = await input.listSandboxes({
      environmentId: hostEnvironmentId,
      input: { includeDestroyed: false },
    });
    if (listed._tag !== "Success" || !("value" in listed)) continue;
    const matched = listed.value.sandboxes.find(
      (sandbox) =>
        sandbox.environmentId === input.targetEnvironmentId && sandbox.status !== "destroyed",
    );
    if (matched) {
      return { hostEnvironmentId, sandbox: matched };
    }
  }
  return null;
}

function normalizeSandboxRepoComparisonKey(repoUrl: string): string {
  const cleaned = withoutRemoteUrlCredentials(repoUrl.trim());
  const normalized = cloneUrlForProtocol(cleaned, "https") ?? cleaned;
  return normalized
    .trim()
    .replace(/\.git$/i, "")
    .replace(/\/+$/, "")
    .toLowerCase();
}

export function formatSandboxRepoLabel(repoUrl: string | undefined): string | null {
  if (!repoUrl) return null;
  const repoPath = cloneUrlRepositoryPath(withoutRemoteUrlCredentials(repoUrl));
  if (!repoPath) return null;
  return repoPath.toLowerCase().startsWith("github.com/")
    ? repoPath.slice("github.com/".length)
    : repoPath;
}

export function matchBaseSnapshotForProject(
  baseSnapshots: ReadonlyArray<SandboxBaseSnapshot>,
  input: {
    readonly providerId: SandboxProviderId | null;
    readonly projectId?: ProjectId | null | undefined;
    readonly repoUrl?: string | null | undefined;
  },
): SandboxBaseSnapshot | null {
  if (!input.providerId) return null;
  const forProvider = baseSnapshots.filter((snap) => snap.providerId === input.providerId);
  if (input.projectId) {
    const byProject = forProvider.find((snap) => snap.projectId === input.projectId);
    if (byProject) return byProject;
  }
  if (input.repoUrl) {
    const normalized = normalizeSandboxRepoComparisonKey(input.repoUrl);
    const byRepo = forProvider.find(
      (snap) =>
        snap.repoUrl !== null && normalizeSandboxRepoComparisonKey(snap.repoUrl) === normalized,
    );
    if (byRepo) return byRepo;
  }
  return null;
}

export { projectEnvironment };
