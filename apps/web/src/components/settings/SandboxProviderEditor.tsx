import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  DEFAULT_SANDBOX_IDLE_SLEEP_MINUTES,
  DEFAULT_SANDBOX_MAX_LIFETIME_MINUTES,
  DEFAULT_SANDBOX_SPEC,
  SANDBOX_PRESETS,
  isSecretReference,
  resolveSandboxSpec,
  type BoatSandboxProviderConfig,
  type CommandSandboxProviderConfig,
  type EnvironmentId,
  type SandboxPresetId,
  type SandboxProviderConfig,
  type SandboxProviderId,
  type SandboxProviderKind,
  type SettingsSecretValue,
  type VercelSandboxProviderConfig,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import {
  CheckCircle2Icon,
  CheckIcon,
  ChevronRightIcon,
  ShieldCheckIcon,
  ShipIcon,
  TerminalIcon,
  XCircleIcon,
} from "lucide-react";
import { T, Var, msg, useGT } from "gt-react";
import { useState, type SVGProps } from "react";

import { m as resolveMessage } from "../../i18n/messages";
import { cn } from "../../lib/utils";
import { sandboxEnvironment } from "../../state/sandbox";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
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
import { SecretSourceInput, useSecretSources } from "./SecretSourceInput";

const FORM_ID = "sandbox-provider-editor-form";

const PRESET_TILES: ReadonlyArray<Exclude<SandboxPresetId, "custom">> = [
  "small",
  "medium",
  "large",
  "xl",
];

const PROVIDER_KIND_ORDER: ReadonlyArray<SandboxProviderKind> = ["boat", "vercel", "command"];

const failureMessage = (cause: Cause.Cause<unknown>) => {
  const error = Cause.squash(cause);
  return error instanceof Error
    ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
    : String(error);
};

function VercelTriangleIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" {...props}>
      <path d="M12 3.5 21.5 20h-19L12 3.5Z" />
    </svg>
  );
}

function ProviderKindGlyph({
  kind,
  className,
}: {
  readonly kind: SandboxProviderKind;
  readonly className?: string;
}) {
  switch (kind) {
    case "boat":
      return <ShipIcon className={className} />;
    case "vercel":
      return <VercelTriangleIcon className={className} />;
    case "command":
      return <TerminalIcon className={className} />;
  }
}

function defaultLabelForKind(kind: SandboxProviderKind): string {
  switch (kind) {
    case "vercel":
      // oxlint-disable-next-line t3code/no-untranslated-copy -- product name
      return "Vercel Sandbox";
    case "boat":
      // oxlint-disable-next-line t3code/no-untranslated-copy -- product name
      return "Boat.dev";
    case "command":
      return resolveMessage(msg("Custom sandbox command"));
  }
}

function baseIdForKind(kind: SandboxProviderKind): string {
  return kind === "vercel" ? "vercel" : kind === "boat" ? "boat" : "custom";
}

function uniqueProviderId(base: string, existingIds: ReadonlySet<string>): SandboxProviderId {
  let id = base;
  let suffix = 2;
  while (existingIds.has(id)) {
    id = `${base}-${suffix}`;
    suffix += 1;
  }
  return id as SandboxProviderId;
}

function slugifyProviderId(
  label: string,
  kind: SandboxProviderKind,
  existingIds: ReadonlySet<string>,
): SandboxProviderId {
  const normalized = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/-+$/, "");
  return uniqueProviderId(normalized || baseIdForKind(kind), existingIds);
}

function clampInt(raw: string, min: number, max: number, fallback: number): number {
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function createDraftSandboxProvider(
  kind: SandboxProviderKind,
  existingIds: ReadonlySet<string>,
): SandboxProviderConfig {
  const common = {
    id: uniqueProviderId(baseIdForKind(kind), existingIds),
    label: defaultLabelForKind(kind),
    defaultSpec: DEFAULT_SANDBOX_SPEC,
    maxConcurrentSandboxes: 5,
    defaultIdleSleepMinutes: DEFAULT_SANDBOX_IDLE_SLEEP_MINUTES,
    maxLifetimeMinutes: DEFAULT_SANDBOX_MAX_LIFETIME_MINUTES,
    forwardCredentials: true,
  };
  if (kind === "vercel") {
    return { kind: "vercel", ...common, apiToken: "" };
  }
  if (kind === "boat") {
    return { kind: "boat", ...common, apiKey: "" };
  }
  return { kind: "command", ...common, command: "" };
}

function switchDraftKind(
  current: SandboxProviderConfig,
  nextKind: SandboxProviderKind,
  existingIds: ReadonlySet<string>,
  options: { readonly keepLabel: boolean; readonly keepId: boolean },
): SandboxProviderConfig {
  const fresh = createDraftSandboxProvider(nextKind, existingIds);
  const label = options.keepLabel ? current.label : fresh.label;
  const id = options.keepId
    ? current.id
    : options.keepLabel
      ? slugifyProviderId(current.label, nextKind, existingIds)
      : fresh.id;
  const shared = {
    id,
    label,
    defaultSpec: current.defaultSpec,
    maxConcurrentSandboxes: current.maxConcurrentSandboxes,
    defaultIdleSleepMinutes: current.defaultIdleSleepMinutes,
    maxLifetimeMinutes: current.maxLifetimeMinutes,
    forwardCredentials: current.forwardCredentials,
    ...(current.defaultRegion ? { defaultRegion: current.defaultRegion } : {}),
    ...(current.defaultSnapshotId ? { defaultSnapshotId: current.defaultSnapshotId } : {}),
    ...(current.defaultIngressMode ? { defaultIngressMode: current.defaultIngressMode } : {}),
  };
  if (nextKind === "vercel") {
    return { kind: "vercel", ...shared, apiToken: "" };
  }
  if (nextKind === "boat") {
    return { kind: "boat", ...shared, apiKey: "" };
  }
  return { kind: "command", ...shared, command: "" };
}

type TestResultState =
  | { readonly status: "idle" }
  | { readonly status: "testing" }
  | { readonly status: "ok"; readonly detail: string }
  | { readonly status: "error"; readonly detail: string };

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
  const [labelEdited, setLabelEdited] = useState(!props.isNew);
  const [idEdited, setIdEdited] = useState(!props.isNew);
  const [advancedOpen, setAdvancedOpen] = useState(false);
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

  const resolvedSpec = resolveSandboxSpec(draft.defaultSpec, {
    ...(draft.defaultRegion ? { region: draft.defaultRegion } : {}),
    ...(draft.defaultSnapshotId ? { snapshotId: draft.defaultSnapshotId } : {}),
    idleSleepMinutes: draft.defaultIdleSleepMinutes,
    maxLifetimeMinutes: draft.maxLifetimeMinutes,
  });

  const [numericText, setNumericText] = useState({
    maxConcurrent: String(draft.maxConcurrentSandboxes),
    idleSleep: String(resolvedSpec.idleSleepMinutes),
    maxLifetime: String(resolvedSpec.maxLifetimeMinutes),
    vcpus: String(resolvedSpec.vcpus),
    memoryMb: String(resolvedSpec.memoryMb),
    diskGb: String(resolvedSpec.diskGb),
  });

  const buildCandidate = (): SandboxProviderConfig => {
    const trimmedId = draft.id.trim() as SandboxProviderId;
    const trimmedLabel = draft.label.trim();
    if (draft.kind === "vercel") {
      const nextToken: SettingsSecretValue =
        secretDraft.kind === "saved" && props.provider.kind === "vercel"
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
        secretDraft.kind === "saved" && props.provider.kind === "boat"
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
  const labelValid = candidate.label.length > 0;
  const commandValid = candidate.kind !== "command" || candidate.command.length > 0;
  const canSave = idValid && !idDuplicate && labelValid && commandValid && secretValid;

  const hasCustomizedAdvanced =
    draft.defaultSpec.preset === "custom" ||
    draft.maxConcurrentSandboxes !== 5 ||
    resolvedSpec.idleSleepMinutes !== DEFAULT_SANDBOX_IDLE_SLEEP_MINUTES ||
    resolvedSpec.maxLifetimeMinutes !== DEFAULT_SANDBOX_MAX_LIFETIME_MINUTES ||
    !resolvedSpec.persistent ||
    !resolvedSpec.destroyOnSettle ||
    Boolean(resolvedSpec.region) ||
    Boolean(draft.defaultSnapshotId ?? draft.defaultSpec.snapshotId) ||
    (draft.kind === "boat" && Boolean(draft.defaultEnvironment || draft.apiBaseUrl)) ||
    (draft.kind === "vercel" && Boolean(draft.projectId || draft.teamId || draft.apiBaseUrl)) ||
    (draft.kind === "command" && Boolean(draft.workingDirectory));

  const handleKindChange = (nextKind: SandboxProviderKind) => {
    if (!props.isNew || nextKind === draft.kind) return;
    setDraft((current) =>
      switchDraftKind(current, nextKind, props.existingIds, {
        keepLabel: labelEdited,
        keepId: idEdited,
      }),
    );
    setSecretDraft({ kind: "cleared" });
    setSecretValid(true);
    setTestState({ status: "idle" });
  };

  const handleLabelChange = (value: string) => {
    setLabelEdited(true);
    setDraft((current) => ({
      ...current,
      label: value,
      ...(props.isNew && !idEdited
        ? { id: slugifyProviderId(value, current.kind, props.existingIds) }
        : {}),
    }));
  };

  const handlePresetSelect = (preset: Exclude<SandboxPresetId, "custom">) => {
    const values = SANDBOX_PRESETS[preset];
    setDraft((current) => ({
      ...current,
      defaultSpec: {
        ...current.defaultSpec,
        preset,
        vcpus: values.vcpus,
        memoryMb: values.memoryMb,
        diskGb: values.diskGb,
      },
    }));
    setNumericText((prev) => ({
      ...prev,
      vcpus: String(values.vcpus),
      memoryMb: String(values.memoryMb),
      diskGb: String(values.diskGb),
    }));
  };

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

  const presetShortName = (preset: Exclude<SandboxPresetId, "custom">): string => {
    switch (preset) {
      case "small":
        return gt`Small`;
      case "medium":
        return gt`Medium`;
      case "large":
        return gt`Large`;
      case "xl":
        return gt`XL`;
    }
  };

  const providerCardMeta = (
    kind: SandboxProviderKind,
  ): { readonly title: string; readonly subtitle: string } => {
    switch (kind) {
      case "boat":
        return {
          // oxlint-disable-next-line t3code/no-untranslated-copy -- product name
          title: "Boat.dev",
          subtitle: gt`Ubuntu VMs`,
        };
      case "vercel":
        return {
          // oxlint-disable-next-line t3code/no-untranslated-copy -- product name
          title: "Vercel",
          subtitle: gt`MicroVMs`,
        };
      case "command":
        return {
          title: gt`Custom`,
          subtitle: gt`Shell driver`,
        };
    }
  };

  const editKindName =
    draft.kind === "boat"
      ? "Boat.dev"
      : draft.kind === "vercel"
        ? "Vercel Sandbox"
        : gt`Custom driver`;

  const snapshotValue = draft.defaultSnapshotId ?? draft.defaultSpec.snapshotId ?? "";
  const regionValue = draft.defaultRegion ?? draft.defaultSpec.region ?? "";

  return (
    <Dialog open onOpenChange={(open) => (!open ? props.onClose() : undefined)}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          {props.isNew ? (
            <>
              <DialogTitle>
                <T>Add cloud provider</T>
              </DialogTitle>
              <DialogDescription>
                {draft.kind === "boat" ? (
                  <T>Full Ubuntu cloud VMs on Boat.dev with fast snapshot forking.</T>
                ) : draft.kind === "vercel" ? (
                  <T>Vercel Firecracker microVMs with automatic filesystem snapshots.</T>
                ) : (
                  <T>
                    Connect Modal, Daytona, Fly, E2B, Docker, or any script speaking T3&apos;s
                    sandbox protocol.
                  </T>
                )}
              </DialogDescription>
            </>
          ) : (
            <div className="flex items-center gap-3 pe-8">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-border/75 bg-card text-foreground shadow-xs/5">
                <ProviderKindGlyph kind={draft.kind} className="size-4" />
              </div>
              <div className="min-w-0">
                <DialogTitle>{draft.label.trim() || props.provider.label}</DialogTitle>
                <DialogDescription>
                  <span className="inline-flex items-center gap-1.5">
                    <span>{editKindName}</span>
                    <span aria-hidden>·</span>
                    <span className="font-mono text-xs">{draft.id}</span>
                  </span>
                </DialogDescription>
              </div>
            </div>
          )}
        </DialogHeader>

        <DialogPanel>
          <form
            id={FORM_ID}
            className="flex flex-col gap-5"
            onSubmit={(event) => {
              event.preventDefault();
              if (!canSave || props.busy) return;
              props.onSave(candidate);
            }}
          >
            {props.isNew ? (
              <div
                role="radiogroup"
                aria-label={gt`Cloud provider`}
                className="grid grid-cols-3 gap-2"
              >
                {PROVIDER_KIND_ORDER.map((kind) => {
                  const selected = draft.kind === kind;
                  const meta = providerCardMeta(kind);
                  return (
                    <button
                      key={kind}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => handleKindChange(kind)}
                      className={cn(
                        "flex cursor-pointer flex-col items-start gap-2 rounded-xl border px-3 py-2.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        selected
                          ? "border-foreground/35 bg-accent text-foreground shadow-xs/5"
                          : "border-border/70 bg-card/50 text-muted-foreground hover:border-border hover:bg-accent/40 hover:text-foreground",
                      )}
                    >
                      <div className="flex w-full items-center justify-between gap-2">
                        <ProviderKindGlyph
                          kind={kind}
                          className={cn(
                            "size-4",
                            selected ? "text-foreground" : "text-muted-foreground",
                          )}
                        />
                        {selected ? (
                          <CheckIcon className="size-3.5 shrink-0 text-foreground" />
                        ) : null}
                      </div>
                      <div className="flex flex-col">
                        <span className="text-xs font-medium text-foreground">{meta.title}</span>
                        <span className="text-2xs text-muted-foreground">{meta.subtitle}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : (
              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-foreground">
                  <T>Display name</T>
                </span>
                <Input
                  value={draft.label}
                  onChange={(event) => handleLabelChange(event.target.value)}
                  placeholder={gt`My cloud provider`}
                  aria-invalid={!labelValid}
                />
              </label>
            )}

            {draft.kind === "boat" ? (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-xs font-medium text-foreground">
                    <T>API key</T>
                  </span>
                  <span className="text-2xs text-muted-foreground">
                    <T>
                      Falls back to <code className="font-mono">BOAT_API_KEY</code>
                    </T>
                  </span>
                </div>
                <SecretSourceInput
                  autoFocus={props.isNew}
                  aria-label={gt`Boat.dev API key`}
                  environmentId={props.environmentId}
                  disabled={props.busy}
                  configured={
                    secretDraft.kind === "saved" &&
                    props.provider.kind === "boat" &&
                    typeof initialSecret === "string"
                  }
                  value={
                    secretDraft.kind === "new"
                      ? secretDraft.value
                      : secretDraft.kind === "saved" &&
                          props.provider.kind === "boat" &&
                          isSecretReference(initialSecret)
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
                        : initialSecret && props.provider.kind === "boat"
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
            ) : null}

            {draft.kind === "vercel" ? (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-xs font-medium text-foreground">
                    <T>API token</T>
                  </span>
                  <span className="text-2xs text-muted-foreground">
                    <T>
                      Falls back to <code className="font-mono">VERCEL_TOKEN</code>
                    </T>
                  </span>
                </div>
                <SecretSourceInput
                  autoFocus={props.isNew}
                  aria-label={gt`Vercel API token`}
                  environmentId={props.environmentId}
                  disabled={props.busy}
                  configured={
                    secretDraft.kind === "saved" &&
                    props.provider.kind === "vercel" &&
                    typeof initialSecret === "string"
                  }
                  value={
                    secretDraft.kind === "new"
                      ? secretDraft.value
                      : secretDraft.kind === "saved" &&
                          props.provider.kind === "vercel" &&
                          isSecretReference(initialSecret)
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
                        : initialSecret && props.provider.kind === "vercel"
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
            ) : null}

            {draft.kind === "command" ? (
              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-foreground">
                  <T>Driver command</T>
                </span>
                <Input
                  autoFocus={props.isNew}
                  font="mono"
                  value={draft.command}
                  // oxlint-disable-next-line t3code/no-untranslated-copy -- example shell command
                  placeholder="node ./scripts/my-sandbox-driver.mjs"
                  onChange={(event) => {
                    setDraft({ ...draft, command: event.target.value });
                    setTestState({ status: "idle" });
                  }}
                />
                <span className="text-2xs text-muted-foreground">
                  <T>
                    Reads JSON actions on stdin (create, status, pause, resume, snapshot, destroy,
                    list, test) and writes JSON to stdout.
                  </T>
                </span>
              </label>
            ) : null}

            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-foreground">
                  <T>Machine size</T>
                </span>
                <div className="flex items-center gap-1.5 text-2xs tabular-nums text-muted-foreground">
                  {resolvedSpec.preset === "custom" ? (
                    <Badge variant="secondary" size="sm">
                      <T>Custom</T>
                    </Badge>
                  ) : null}
                  <span>
                    <T>
                      <Var>{resolvedSpec.vcpus}</Var> vCPU ·{" "}
                      <Var>{Math.round(resolvedSpec.memoryMb / 1024)}</Var> GB ·{" "}
                      <Var>{resolvedSpec.diskGb}</Var> GB disk
                    </T>
                  </span>
                </div>
              </div>
              <div
                role="radiogroup"
                aria-label={gt`Machine size`}
                className="grid grid-cols-4 gap-1.5"
              >
                {PRESET_TILES.map((preset) => {
                  const selected = resolvedSpec.preset === preset;
                  const specs = SANDBOX_PRESETS[preset];
                  return (
                    <button
                      key={preset}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => handlePresetSelect(preset)}
                      className={cn(
                        "flex cursor-pointer flex-col items-start gap-0.5 rounded-xl border px-2.5 py-2 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        selected
                          ? "border-foreground/35 bg-accent text-foreground shadow-xs/5"
                          : "border-border/70 bg-card/50 text-muted-foreground hover:border-border hover:bg-accent/40 hover:text-foreground",
                      )}
                    >
                      <span className="text-xs font-medium text-foreground">
                        {presetShortName(preset)}
                      </span>
                      <span className="text-2xs tabular-nums text-muted-foreground">
                        <T>
                          <Var>{specs.vcpus}</Var>c · <Var>{Math.round(specs.memoryMb / 1024)}</Var>{" "}
                          GB
                        </T>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="overflow-hidden divide-y divide-border/55 rounded-xl border border-border/75 bg-card/90 shadow-xs/5 dark:bg-card">
              <label className="flex cursor-pointer items-center justify-between gap-3 px-3.5 py-3">
                <div className="flex min-w-0 items-start gap-2.5">
                  <ShieldCheckIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-xs font-medium text-foreground">
                      <T>Forward credentials</T>
                    </span>
                    <span className="text-2xs text-muted-foreground">
                      <T>Inject enabled GitHub and API keys into launched sandboxes.</T>
                    </span>
                  </div>
                </div>
                <Switch
                  size="sm"
                  checked={draft.forwardCredentials}
                  onCheckedChange={(checked) => setDraft({ ...draft, forwardCredentials: checked })}
                />
              </label>

              <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
                <CollapsibleTrigger className="flex w-full cursor-pointer items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors outline-none hover:bg-accent/25 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                  <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                    <ChevronRightIcon
                      aria-hidden
                      className={cn(
                        "size-3.5 shrink-0 transition-transform duration-150 motion-reduce:transition-none",
                        advancedOpen && "rotate-90",
                      )}
                    />
                    <T>Advanced</T>
                  </span>
                  <span className="truncate text-2xs tabular-nums text-muted-foreground">
                    {hasCustomizedAdvanced ? (
                      <T>
                        Customized · max <Var>{draft.maxConcurrentSandboxes}</Var>
                      </T>
                    ) : props.isNew ? (
                      <T>
                        <Var>{draft.id}</Var> · max <Var>{draft.maxConcurrentSandboxes}</Var> ·{" "}
                        <Var>{resolvedSpec.idleSleepMinutes}</Var>m sleep
                      </T>
                    ) : (
                      <T>
                        max <Var>{draft.maxConcurrentSandboxes}</Var> ·{" "}
                        <Var>{resolvedSpec.idleSleepMinutes}</Var>m sleep
                      </T>
                    )}
                  </span>
                </CollapsibleTrigger>

                <CollapsiblePanel>
                  <div className="flex flex-col gap-4 border-t border-border/55 px-3.5 py-3.5">
                    {props.isNew ? (
                      <div className="grid grid-cols-2 gap-2.5">
                        <label className="flex flex-col gap-1">
                          <span className="text-2xs font-medium text-muted-foreground">
                            <T>Display name</T>
                          </span>
                          <Input
                            size="compact"
                            value={draft.label}
                            onChange={(event) => handleLabelChange(event.target.value)}
                            placeholder={gt`My cloud provider`}
                            aria-invalid={!labelValid}
                          />
                        </label>
                        <label className="flex flex-col gap-1">
                          <span className="text-2xs font-medium text-muted-foreground">
                            <T>Provider ID</T>
                          </span>
                          <Input
                            size="compact"
                            font="mono"
                            value={draft.id}
                            onChange={(event) => {
                              setIdEdited(true);
                              setDraft({
                                ...draft,
                                id: event.target.value as SandboxProviderId,
                              });
                            }}
                            placeholder="boat-prod"
                            aria-invalid={!idValid || idDuplicate}
                          />
                        </label>
                      </div>
                    ) : null}

                    {!idValid || idDuplicate ? (
                      <p role="alert" className="-mt-2 text-2xs text-destructive">
                        {idDuplicate ? (
                          <T>A provider with this ID already exists.</T>
                        ) : (
                          <T>
                            Provider ID must start with a letter or number and use only letters,
                            numbers, hyphens, or underscores.
                          </T>
                        )}
                      </p>
                    ) : null}

                    {draft.kind === "boat" ? (
                      <div className="grid grid-cols-2 gap-2.5">
                        <label className="flex flex-col gap-1">
                          <span className="text-2xs font-medium text-muted-foreground">
                            <T>Environment template</T>
                          </span>
                          <Input
                            size="compact"
                            value={draft.defaultEnvironment ?? ""}
                            placeholder="base"
                            onChange={(event) => {
                              const trimmed = event.target.value.trim();
                              const { defaultEnvironment: _omit, ...rest } = draft;
                              setDraft(trimmed ? { ...rest, defaultEnvironment: trimmed } : rest);
                              setTestState({ status: "idle" });
                            }}
                          />
                        </label>
                        <label className="flex flex-col gap-1">
                          <span className="text-2xs font-medium text-muted-foreground">
                            <T>API base URL</T>
                          </span>
                          <Input
                            size="compact"
                            font="mono"
                            value={draft.apiBaseUrl ?? ""}
                            placeholder="https://boat.dev/api/v1"
                            onChange={(event) => {
                              const trimmed = event.target.value.trim();
                              const { apiBaseUrl: _omit, ...rest } = draft;
                              setDraft(trimmed ? { ...rest, apiBaseUrl: trimmed } : rest);
                              setTestState({ status: "idle" });
                            }}
                          />
                        </label>
                      </div>
                    ) : null}

                    {draft.kind === "vercel" ? (
                      <div className="grid grid-cols-2 gap-2.5">
                        <label className="flex flex-col gap-1">
                          <span className="text-2xs font-medium text-muted-foreground">
                            <T>Project ID</T>
                          </span>
                          <Input
                            size="compact"
                            font="mono"
                            value={draft.projectId ?? ""}
                            placeholder="prj_..."
                            onChange={(event) => {
                              const trimmed = event.target.value.trim();
                              const { projectId: _omit, ...rest } = draft;
                              setDraft(trimmed ? { ...rest, projectId: trimmed } : rest);
                              setTestState({ status: "idle" });
                            }}
                          />
                        </label>
                        <label className="flex flex-col gap-1">
                          <span className="text-2xs font-medium text-muted-foreground">
                            <T>Team ID</T>
                          </span>
                          <Input
                            size="compact"
                            font="mono"
                            value={draft.teamId ?? ""}
                            placeholder="team_..."
                            onChange={(event) => {
                              const trimmed = event.target.value.trim();
                              const { teamId: _omit, ...rest } = draft;
                              setDraft(trimmed ? { ...rest, teamId: trimmed } : rest);
                              setTestState({ status: "idle" });
                            }}
                          />
                        </label>
                      </div>
                    ) : null}

                    {draft.kind === "command" ? (
                      <label className="flex flex-col gap-1">
                        <span className="text-2xs font-medium text-muted-foreground">
                          <T>Working directory</T>
                        </span>
                        <Input
                          size="compact"
                          font="mono"
                          value={draft.workingDirectory ?? ""}
                          placeholder={gt`Default working directory`}
                          onChange={(event) => {
                            const trimmed = event.target.value.trim();
                            const { workingDirectory: _omit, ...rest } = draft;
                            setDraft(trimmed ? { ...rest, workingDirectory: trimmed } : rest);
                            setTestState({ status: "idle" });
                          }}
                        />
                      </label>
                    ) : null}

                    <div className="grid grid-cols-2 gap-2.5">
                      <label className="flex flex-col gap-1">
                        <span className="text-2xs font-medium text-muted-foreground">
                          <T>Region</T>
                        </span>
                        <Input
                          size="compact"
                          placeholder={gt`Provider default`}
                          value={regionValue}
                          onChange={(event) => {
                            const trimmed = event.target.value.trim();
                            const { defaultRegion: _omitRegion, ...rest } = draft;
                            const { region: _omitSpecRegion, ...restSpec } = draft.defaultSpec;
                            setDraft(
                              trimmed
                                ? {
                                    ...rest,
                                    defaultRegion: trimmed,
                                    defaultSpec: { ...restSpec, region: trimmed },
                                  }
                                : { ...rest, defaultSpec: restSpec },
                            );
                          }}
                        />
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="text-2xs font-medium text-muted-foreground">
                          <T>Default snapshot ID</T>
                        </span>
                        <Input
                          size="compact"
                          font="mono"
                          value={snapshotValue}
                          placeholder={gt`Fresh image`}
                          onChange={(event) => {
                            const trimmed = event.target.value.trim();
                            const { defaultSnapshotId: _omitSnap, ...rest } = draft;
                            const { snapshotId: _omitSpecSnap, ...restSpec } = draft.defaultSpec;
                            setDraft(
                              trimmed
                                ? { ...rest, defaultSnapshotId: trimmed, defaultSpec: restSpec }
                                : { ...rest, defaultSpec: restSpec },
                            );
                          }}
                        />
                      </label>
                    </div>

                    <div className="grid grid-cols-3 gap-2">
                      <label className="flex flex-col gap-1">
                        <span className="text-2xs font-medium text-muted-foreground">
                          <T>Max concurrent</T>
                        </span>
                        <Input
                          size="compact"
                          type="number"
                          min={1}
                          max={50}
                          value={numericText.maxConcurrent}
                          onChange={(event) => {
                            const raw = event.target.value;
                            setNumericText((prev) => ({ ...prev, maxConcurrent: raw }));
                            const parsed = Number.parseInt(raw, 10);
                            if (Number.isFinite(parsed)) {
                              setDraft({
                                ...draft,
                                maxConcurrentSandboxes: Math.min(50, Math.max(1, parsed)),
                              });
                            }
                          }}
                          onBlur={() => {
                            const clamped = clampInt(
                              numericText.maxConcurrent,
                              1,
                              50,
                              draft.maxConcurrentSandboxes,
                            );
                            setNumericText((prev) => ({
                              ...prev,
                              maxConcurrent: String(clamped),
                            }));
                            setDraft({ ...draft, maxConcurrentSandboxes: clamped });
                          }}
                        />
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="text-2xs font-medium text-muted-foreground">
                          <T>Idle sleep (min)</T>
                        </span>
                        <Input
                          size="compact"
                          type="number"
                          min={1}
                          max={1440}
                          value={numericText.idleSleep}
                          onChange={(event) => {
                            const raw = event.target.value;
                            setNumericText((prev) => ({ ...prev, idleSleep: raw }));
                            const parsed = Number.parseInt(raw, 10);
                            if (Number.isFinite(parsed)) {
                              const next = Math.min(1440, Math.max(1, parsed));
                              setDraft({
                                ...draft,
                                defaultIdleSleepMinutes: next,
                                defaultSpec: { ...draft.defaultSpec, idleSleepMinutes: next },
                              });
                            }
                          }}
                          onBlur={() => {
                            const clamped = clampInt(
                              numericText.idleSleep,
                              1,
                              1440,
                              resolvedSpec.idleSleepMinutes,
                            );
                            setNumericText((prev) => ({ ...prev, idleSleep: String(clamped) }));
                            setDraft({
                              ...draft,
                              defaultIdleSleepMinutes: clamped,
                              defaultSpec: { ...draft.defaultSpec, idleSleepMinutes: clamped },
                            });
                          }}
                        />
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="text-2xs font-medium text-muted-foreground">
                          <T>Max lifetime (min)</T>
                        </span>
                        <Input
                          size="compact"
                          type="number"
                          min={5}
                          max={10080}
                          value={numericText.maxLifetime}
                          onChange={(event) => {
                            const raw = event.target.value;
                            setNumericText((prev) => ({ ...prev, maxLifetime: raw }));
                            const parsed = Number.parseInt(raw, 10);
                            if (Number.isFinite(parsed)) {
                              const next = Math.min(10080, Math.max(5, parsed));
                              setDraft({
                                ...draft,
                                maxLifetimeMinutes: next,
                                defaultSpec: { ...draft.defaultSpec, maxLifetimeMinutes: next },
                              });
                            }
                          }}
                          onBlur={() => {
                            const clamped = clampInt(
                              numericText.maxLifetime,
                              5,
                              10080,
                              resolvedSpec.maxLifetimeMinutes,
                            );
                            setNumericText((prev) => ({ ...prev, maxLifetime: String(clamped) }));
                            setDraft({
                              ...draft,
                              maxLifetimeMinutes: clamped,
                              defaultSpec: { ...draft.defaultSpec, maxLifetimeMinutes: clamped },
                            });
                          }}
                        />
                      </label>
                    </div>

                    <div className="grid grid-cols-3 gap-2">
                      <label className="flex flex-col gap-1">
                        <span className="text-2xs font-medium text-muted-foreground">
                          <T>vCPUs</T>
                        </span>
                        <Input
                          size="compact"
                          type="number"
                          min={1}
                          max={64}
                          value={numericText.vcpus}
                          onChange={(event) => {
                            const raw = event.target.value;
                            setNumericText((prev) => ({ ...prev, vcpus: raw }));
                            const parsed = Number.parseInt(raw, 10);
                            if (Number.isFinite(parsed)) {
                              setDraft({
                                ...draft,
                                defaultSpec: {
                                  ...draft.defaultSpec,
                                  preset: "custom",
                                  vcpus: Math.min(64, Math.max(1, parsed)),
                                },
                              });
                            }
                          }}
                          onBlur={() => {
                            const clamped = clampInt(numericText.vcpus, 1, 64, resolvedSpec.vcpus);
                            setNumericText((prev) => ({ ...prev, vcpus: String(clamped) }));
                            if (clamped !== resolvedSpec.vcpus) {
                              setDraft({
                                ...draft,
                                defaultSpec: {
                                  ...draft.defaultSpec,
                                  preset: "custom",
                                  vcpus: clamped,
                                },
                              });
                            }
                          }}
                        />
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="text-2xs font-medium text-muted-foreground">
                          <T>RAM (MB)</T>
                        </span>
                        <Input
                          size="compact"
                          type="number"
                          min={512}
                          max={262144}
                          step={512}
                          value={numericText.memoryMb}
                          onChange={(event) => {
                            const raw = event.target.value;
                            setNumericText((prev) => ({ ...prev, memoryMb: raw }));
                            const parsed = Number.parseInt(raw, 10);
                            if (Number.isFinite(parsed)) {
                              setDraft({
                                ...draft,
                                defaultSpec: {
                                  ...draft.defaultSpec,
                                  preset: "custom",
                                  memoryMb: Math.min(262144, Math.max(512, parsed)),
                                },
                              });
                            }
                          }}
                          onBlur={() => {
                            const clamped = clampInt(
                              numericText.memoryMb,
                              512,
                              262144,
                              resolvedSpec.memoryMb,
                            );
                            setNumericText((prev) => ({ ...prev, memoryMb: String(clamped) }));
                            if (clamped !== resolvedSpec.memoryMb) {
                              setDraft({
                                ...draft,
                                defaultSpec: {
                                  ...draft.defaultSpec,
                                  preset: "custom",
                                  memoryMb: clamped,
                                },
                              });
                            }
                          }}
                        />
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="text-2xs font-medium text-muted-foreground">
                          <T>Disk (GB)</T>
                        </span>
                        <Input
                          size="compact"
                          type="number"
                          min={5}
                          max={2048}
                          value={numericText.diskGb}
                          onChange={(event) => {
                            const raw = event.target.value;
                            setNumericText((prev) => ({ ...prev, diskGb: raw }));
                            const parsed = Number.parseInt(raw, 10);
                            if (Number.isFinite(parsed)) {
                              setDraft({
                                ...draft,
                                defaultSpec: {
                                  ...draft.defaultSpec,
                                  preset: "custom",
                                  diskGb: Math.min(2048, Math.max(5, parsed)),
                                },
                              });
                            }
                          }}
                          onBlur={() => {
                            const clamped = clampInt(
                              numericText.diskGb,
                              5,
                              2048,
                              resolvedSpec.diskGb,
                            );
                            setNumericText((prev) => ({ ...prev, diskGb: String(clamped) }));
                            if (clamped !== resolvedSpec.diskGb) {
                              setDraft({
                                ...draft,
                                defaultSpec: {
                                  ...draft.defaultSpec,
                                  preset: "custom",
                                  diskGb: clamped,
                                },
                              });
                            }
                          }}
                        />
                      </label>
                    </div>

                    <div className="flex flex-col gap-2.5 border-t border-border/55 pt-3">
                      <label className="flex cursor-pointer items-center justify-between gap-3">
                        <div className="flex min-w-0 flex-col">
                          <span className="text-xs font-medium text-foreground">
                            <T>Persistent disk snapshot</T>
                          </span>
                          <span className="text-2xs text-muted-foreground">
                            <T>Save filesystem state on sleep for fast resume.</T>
                          </span>
                        </div>
                        <Switch
                          size="sm"
                          checked={resolvedSpec.persistent}
                          onCheckedChange={(checked) =>
                            setDraft({
                              ...draft,
                              defaultSpec: { ...draft.defaultSpec, persistent: checked },
                            })
                          }
                        />
                      </label>

                      <label className="flex cursor-pointer items-center justify-between gap-3">
                        <div className="flex min-w-0 flex-col">
                          <span className="text-xs font-medium text-foreground">
                            <T>Destroy when thread settles</T>
                          </span>
                          <span className="text-2xs text-muted-foreground">
                            <T>Tear down the machine automatically once its thread is settled.</T>
                          </span>
                        </div>
                        <Switch
                          size="sm"
                          checked={resolvedSpec.destroyOnSettle}
                          onCheckedChange={(checked) =>
                            setDraft({
                              ...draft,
                              defaultSpec: { ...draft.defaultSpec, destroyOnSettle: checked },
                            })
                          }
                        />
                      </label>
                    </div>
                  </div>
                </CollapsiblePanel>
              </Collapsible>
            </div>

            {testState.status === "ok" || testState.status === "error" ? (
              <div
                role="status"
                className={cn(
                  "flex items-start gap-2 rounded-xl border px-3 py-2.5 text-xs",
                  testState.status === "ok"
                    ? "border-success/30 bg-success/8 text-foreground"
                    : "border-destructive/30 bg-destructive/8 text-destructive",
                )}
              >
                {testState.status === "ok" ? (
                  <CheckCircle2Icon className="mt-0.5 size-3.5 shrink-0 text-success" />
                ) : (
                  <XCircleIcon className="mt-0.5 size-3.5 shrink-0 text-destructive" />
                )}
                <span className="min-w-0 wrap-anywhere">{testState.detail}</span>
              </div>
            ) : null}
          </form>
        </DialogPanel>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={!canSave || testState.status === "testing"}
            onClick={() => void handleTest()}
          >
            {testState.status === "testing" ? (
              <>
                <Spinner className="size-3.5" />
                <T>Testing…</T>
              </>
            ) : (
              <T>Test connection</T>
            )}
          </Button>
          <div className="ms-auto flex items-center gap-2">
            <Button type="button" variant="ghost" onClick={props.onClose}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" form={FORM_ID} disabled={!canSave || props.busy}>
              {props.isNew ? <T>Add provider</T> : <T>Save changes</T>}
            </Button>
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
