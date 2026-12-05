import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  DEFAULT_SANDBOX_SPEC,
  isSecretReference,
  type BoatSandboxProviderConfig,
  type CommandSandboxProviderConfig,
  type EnvironmentId,
  type SandboxProviderConfig,
  type SandboxProviderId,
  type SandboxProviderKind,
  type SettingsSecretValue,
  type VercelSandboxProviderConfig,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { CheckCircle2Icon, XCircleIcon } from "lucide-react";
import { T, msg, useGT } from "gt-react";
import { useState } from "react";

import { m as resolveMessage } from "../../i18n/messages";
import { sandboxEnvironment } from "../../state/sandbox";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { SandboxSpecFields } from "./SandboxSpecFields";
import { SecretSourceInput, useSecretSources } from "./SecretSourceInput";

const failureMessage = (cause: Cause.Cause<unknown>) => {
  const error = Cause.squash(cause);
  return error instanceof Error
    ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
    : String(error);
};

export function createDraftSandboxProvider(
  kind: SandboxProviderKind,
  existingIds: ReadonlySet<string>,
): SandboxProviderConfig {
  const baseId = kind === "vercel" ? "vercel" : kind === "boat" ? "boat" : "custom";
  let id = baseId;
  let suffix = 2;
  while (existingIds.has(id)) {
    id = `${baseId}-${suffix}`;
    suffix += 1;
  }
  const defaultLabel =
    kind === "vercel"
      ? "Vercel Sandbox"
      : kind === "boat"
        ? "Boat.dev"
        : resolveMessage(msg("Custom sandbox command"));
  const common = {
    id: id as SandboxProviderId,
    label: defaultLabel,
    defaultSpec: DEFAULT_SANDBOX_SPEC,
    maxConcurrentSandboxes: 5,
    defaultIdleSleepMinutes: 15,
    maxLifetimeMinutes: 240,
    forwardCredentials: false,
  };
  if (kind === "vercel") {
    return { kind: "vercel", ...common, apiToken: "" };
  }
  if (kind === "boat") {
    return { kind: "boat", ...common, apiKey: "" };
  }
  return { kind: "command", ...common, command: "" };
}

type TestResultState =
  | { status: "idle" }
  | { status: "testing" }
  | { status: "ok"; detail: string }
  | { status: "error"; detail: string };

export function SandboxProviderEditor(props: {
  environmentId: EnvironmentId;
  provider: SandboxProviderConfig;
  isNew: boolean;
  existingIds: ReadonlySet<string>;
  busy: boolean;
  onSave: (provider: SandboxProviderConfig) => void;
  onClose: () => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState<SandboxProviderConfig>(props.provider);
  const [secretValid, setSecretValid] = useState(true);
  const [testState, setTestState] = useState<TestResultState>({ status: "idle" });
  const secretSources = useSecretSources(props.environmentId);
  const testProvider = useAtomCommand(sandboxEnvironment.testProvider, { reportFailure: false });

  const initialSecret: SettingsSecretValue =
    props.provider.kind === "vercel"
      ? props.provider.apiToken
      : props.provider.kind === "boat"
        ? props.provider.apiKey
        : "";
  const [secretDraft, setSecretDraft] = useState<
    { kind: "saved" } | { kind: "new"; value: SettingsSecretValue } | { kind: "cleared" }
  >(initialSecret ? { kind: "saved" } : { kind: "cleared" });

  const buildCandidate = (): SandboxProviderConfig => {
    const trimmedId = draft.id.trim() as SandboxProviderId;
    const trimmedLabel = draft.label.trim();
    if (draft.kind === "vercel") {
      const nextToken: SettingsSecretValue =
        secretDraft.kind === "saved"
          ? initialSecret
          : secretDraft.kind === "new"
            ? secretDraft.value
            : "";
      return {
        ...draft,
        id: trimmedId,
        label: trimmedLabel,
        apiToken: nextToken,
      } satisfies VercelSandboxProviderConfig;
    }
    if (draft.kind === "boat") {
      const nextKey: SettingsSecretValue =
        secretDraft.kind === "saved"
          ? initialSecret
          : secretDraft.kind === "new"
            ? secretDraft.value
            : "";
      return {
        ...draft,
        id: trimmedId,
        label: trimmedLabel,
        apiKey: nextKey,
      } satisfies BoatSandboxProviderConfig;
    }
    return {
      ...draft,
      id: trimmedId,
      label: trimmedLabel,
      command: draft.command.trim(),
    } satisfies CommandSandboxProviderConfig;
  };

  const candidate = buildCandidate();
  const idValid = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(candidate.id);
  const idDuplicate = props.isNew && props.existingIds.has(candidate.id);
  const commandValid = candidate.kind !== "command" || candidate.command.length > 0;
  const canSave =
    idValid && !idDuplicate && candidate.label.length > 0 && commandValid && secretValid;

  const handleTest = async () => {
    setTestState({ status: "testing" });
    const result = await testProvider({
      environmentId: props.environmentId,
      input: {
        ...(props.isNew ? {} : { providerId: props.provider.id }),
        provider: candidate,
      },
    });
    if (result._tag === "Success") {
      setTestState(
        result.value.ok
          ? { status: "ok", detail: result.value.detail }
          : { status: "error", detail: result.value.detail },
      );
      return;
    }
    if (result._tag === "Failure") {
      setTestState({ status: "error", detail: failureMessage(result.cause) });
    }
  };

  const titleText =
    draft.kind === "vercel"
      ? props.isNew
        ? gt`Add Vercel Sandbox`
        : gt`Edit Vercel Sandbox`
      : draft.kind === "boat"
        ? props.isNew
          ? gt`Add Boat.dev`
          : gt`Edit Boat.dev`
        : props.isNew
          ? gt`Add Custom Sandbox Command`
          : gt`Edit Custom Sandbox Command`;

  return (
    <Dialog open onOpenChange={(open) => (!open ? props.onClose() : undefined)}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{titleText}</DialogTitle>
          <DialogDescription>
            {draft.kind === "vercel" ? (
              <T>
                Run isolated agent threads inside Vercel Firecracker microVMs with automatic
                filesystem snapshots.
              </T>
            ) : draft.kind === "boat" ? (
              <T>
                Run isolated agent threads inside full Ubuntu cloud VMs on Boat.dev with fast
                snapshot forking.
              </T>
            ) : (
              <T>
                Plug in any cloud sandbox (Modal, Daytona, Fly, E2B, Docker, or your own script)
                using T3&apos;s JSON stdin/stdout sandbox protocol.
              </T>
            )}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="flex flex-col gap-4">
            <div className="grid grid-cols-2 gap-3">
              <label className="flex flex-col gap-1">
                <span className="font-medium text-xs text-muted-foreground">
                  <T>Display name</T>
                </span>
                <Input
                  value={draft.label}
                  onChange={(event) => setDraft({ ...draft, label: event.target.value })}
                  placeholder={gt`My cloud provider`}
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="font-medium text-xs text-muted-foreground">
                  <T>Provider ID</T>
                </span>
                <Input
                  value={draft.id}
                  disabled={!props.isNew}
                  onChange={(event) =>
                    setDraft({ ...draft, id: event.target.value as SandboxProviderId })
                  }
                  placeholder="boat-prod"
                />
              </label>
            </div>

            {draft.kind === "vercel" ? (
              <>
                <div className="flex flex-col gap-1">
                  <span className="font-medium text-xs text-muted-foreground">
                    <T>Vercel API token (optional if VERCEL_TOKEN is set)</T>
                  </span>
                  <SecretSourceInput
                    aria-label={gt`Vercel API token`}
                    environmentId={props.environmentId}
                    disabled={props.busy}
                    configured={secretDraft.kind === "saved" && typeof initialSecret === "string"}
                    value={
                      secretDraft.kind === "new"
                        ? secretDraft.value
                        : secretDraft.kind === "saved" && isSecretReference(initialSecret)
                          ? initialSecret
                          : ""
                    }
                    placeholder={gt`Paste Vercel token or pick a secret`}
                    sources={secretSources}
                    onChange={(event) => {
                      const next = event.target.value;
                      setSecretDraft(
                        next
                          ? { kind: "new", value: next }
                          : initialSecret
                            ? { kind: "saved" }
                            : { kind: "cleared" },
                      );
                      setTestState({ status: "idle" });
                    }}
                    onSecretChange={(value) => {
                      setSecretDraft(value ? { kind: "new", value } : { kind: "cleared" });
                      setTestState({ status: "idle" });
                    }}
                    onValidityChange={setSecretValid}
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <label className="flex flex-col gap-1">
                    <span className="font-medium text-xs text-muted-foreground">
                      <T>Project ID (optional)</T>
                    </span>
                    <Input
                      value={draft.projectId ?? ""}
                      placeholder="prj_..."
                      onChange={(event) => {
                        const trimmed = event.target.value.trim();
                        const { projectId: _omit, ...rest } = draft;
                        setDraft(trimmed ? { ...rest, projectId: trimmed } : rest);
                      }}
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="font-medium text-xs text-muted-foreground">
                      <T>Team ID (optional)</T>
                    </span>
                    <Input
                      value={draft.teamId ?? ""}
                      placeholder="team_..."
                      onChange={(event) => {
                        const trimmed = event.target.value.trim();
                        const { teamId: _omit, ...rest } = draft;
                        setDraft(trimmed ? { ...rest, teamId: trimmed } : rest);
                      }}
                    />
                  </label>
                </div>
              </>
            ) : null}

            {draft.kind === "boat" ? (
              <>
                <div className="flex flex-col gap-1">
                  <span className="font-medium text-xs text-muted-foreground">
                    <T>Boat.dev API key (optional if BOAT_API_KEY is set)</T>
                  </span>
                  <SecretSourceInput
                    aria-label={gt`Boat.dev API key`}
                    environmentId={props.environmentId}
                    disabled={props.busy}
                    configured={secretDraft.kind === "saved" && typeof initialSecret === "string"}
                    value={
                      secretDraft.kind === "new"
                        ? secretDraft.value
                        : secretDraft.kind === "saved" && isSecretReference(initialSecret)
                          ? initialSecret
                          : ""
                    }
                    placeholder="boat_..."
                    sources={secretSources}
                    onChange={(event) => {
                      const next = event.target.value;
                      setSecretDraft(
                        next
                          ? { kind: "new", value: next }
                          : initialSecret
                            ? { kind: "saved" }
                            : { kind: "cleared" },
                      );
                      setTestState({ status: "idle" });
                    }}
                    onSecretChange={(value) => {
                      setSecretDraft(value ? { kind: "new", value } : { kind: "cleared" });
                      setTestState({ status: "idle" });
                    }}
                    onValidityChange={setSecretValid}
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <label className="flex flex-col gap-1">
                    <span className="font-medium text-xs text-muted-foreground">
                      <T>Environment template (optional)</T>
                    </span>
                    <Input
                      value={draft.defaultEnvironment ?? ""}
                      placeholder="base"
                      onChange={(event) => {
                        const trimmed = event.target.value.trim();
                        const { defaultEnvironment: _omit, ...rest } = draft;
                        setDraft(trimmed ? { ...rest, defaultEnvironment: trimmed } : rest);
                      }}
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="font-medium text-xs text-muted-foreground">
                      <T>API base URL (optional)</T>
                    </span>
                    <Input
                      value={draft.apiBaseUrl ?? ""}
                      placeholder="https://boat.dev/api/v1"
                      onChange={(event) => {
                        const trimmed = event.target.value.trim();
                        const { apiBaseUrl: _omit, ...rest } = draft;
                        setDraft(trimmed ? { ...rest, apiBaseUrl: trimmed } : rest);
                      }}
                    />
                  </label>
                </div>
              </>
            ) : null}

            {draft.kind === "command" ? (
              <div className="flex flex-col gap-3">
                <label className="flex flex-col gap-1">
                  <span className="font-medium text-xs text-muted-foreground">
                    <T>Sandbox driver command</T>
                  </span>
                  <Input
                    value={draft.command}
                    // oxlint-disable-next-line t3code/no-untranslated-copy -- example shell command
                    placeholder="node ./scripts/my-sandbox-driver.mjs"
                    onChange={(event) => setDraft({ ...draft, command: event.target.value })}
                  />
                  <span className="text-xs text-muted-foreground">
                    <T>
                      Receives JSON on stdin with action (create, status, pause, resume, snapshot,
                      destroy, list, test) and writes a JSON result to stdout.
                    </T>
                  </span>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="font-medium text-xs text-muted-foreground">
                    <T>Working directory (optional)</T>
                  </span>
                  <Input
                    value={draft.workingDirectory ?? ""}
                    placeholder={gt`Optional working directory path`}
                    onChange={(event) => {
                      const trimmed = event.target.value.trim();
                      const { workingDirectory: _omit, ...rest } = draft;
                      setDraft(trimmed ? { ...rest, workingDirectory: trimmed } : rest);
                    }}
                  />
                </label>
              </div>
            ) : null}

            <div className="grid grid-cols-2 gap-3">
              <label className="flex flex-col gap-1">
                <span className="font-medium text-xs text-muted-foreground">
                  <T>Max concurrent machines</T>
                </span>
                <Input
                  type="number"
                  min={1}
                  max={50}
                  value={String(draft.maxConcurrentSandboxes)}
                  onChange={(event) => {
                    const parsed = Number.parseInt(event.target.value, 10);
                    if (!Number.isFinite(parsed)) return;
                    setDraft({
                      ...draft,
                      maxConcurrentSandboxes: Math.min(50, Math.max(1, parsed)),
                    });
                  }}
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="font-medium text-xs text-muted-foreground">
                  <T>Default snapshot ID (optional)</T>
                </span>
                <Input
                  value={draft.defaultSnapshotId ?? ""}
                  placeholder={gt`Optional pre-baked snapshot`}
                  onChange={(event) => {
                    const trimmed = event.target.value.trim();
                    const { defaultSnapshotId: _omit, ...rest } = draft;
                    setDraft(trimmed ? { ...rest, defaultSnapshotId: trimmed } : rest);
                  }}
                />
              </label>
            </div>

            <SandboxSpecFields
              spec={draft.defaultSpec}
              onChange={(defaultSpec) => setDraft({ ...draft, defaultSpec })}
            />

            <label className="flex items-start justify-between gap-3 rounded-md border border-border/70 px-3 py-2.5">
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="font-medium text-xs">
                  <T>Forward credentials to this provider</T>
                </span>
                <span className="text-xs text-muted-foreground">
                  <T>
                    Inject enabled GitHub and API keys from your Credential Forwarding profile into
                    sandboxes launched on this provider.
                  </T>
                </span>
              </div>
              <Switch
                checked={draft.forwardCredentials}
                onCheckedChange={(checked) => setDraft({ ...draft, forwardCredentials: checked })}
              />
            </label>

            {testState.status !== "idle" ? (
              <div className="flex items-start gap-2 rounded-md border border-border/70 bg-muted/30 px-3 py-2 text-xs">
                {testState.status === "testing" ? (
                  <>
                    <Spinner className="mt-0.5 size-3.5 shrink-0" />
                    <span>
                      <T>Testing provider connection…</T>
                    </span>
                  </>
                ) : testState.status === "ok" ? (
                  <>
                    <CheckCircle2Icon className="mt-0.5 size-3.5 shrink-0 text-success" />
                    <span>{testState.detail}</span>
                  </>
                ) : (
                  <>
                    <XCircleIcon className="mt-0.5 size-3.5 shrink-0 text-destructive" />
                    <span className="text-destructive">{testState.detail}</span>
                  </>
                )}
              </div>
            ) : null}
          </div>
        </DialogPanel>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={!canSave || testState.status === "testing"}
            onClick={() => void handleTest()}
          >
            <T>Test connection</T>
          </Button>
          <div className="ms-auto flex items-center gap-2">
            <Button type="button" variant="ghost" onClick={props.onClose}>
              <T>Cancel</T>
            </Button>
            <Button
              type="button"
              disabled={!canSave || props.busy}
              onClick={() => props.onSave(candidate)}
            >
              <T>Save provider</T>
            </Button>
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
