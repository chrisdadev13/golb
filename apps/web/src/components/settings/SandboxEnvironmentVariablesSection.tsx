import {
  isSecretReference,
  type EnvironmentId,
  type SandboxEnvironmentVariable,
  type SandboxEnvironmentVariables,
  type SettingsSecretValue,
} from "@t3tools/contracts";
import {
  EyeIcon,
  EyeOffIcon,
  KeyRoundIcon,
  LockIcon,
  MoreVerticalIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
  UploadIcon,
} from "lucide-react";
import { T, Var, useGT } from "gt-react";
import { useRef, useState } from "react";

import { Badge } from "../ui/badge";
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
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { SecretSourceInput, useSecretSources } from "./SecretSourceInput";
import { SettingsSection } from "./settingsLayout";
import {
  isLikelySensitiveEnvVar,
  isValidSandboxEnvVarName,
  parseDotEnvContent,
  type ParsedDotEnvEntry,
} from "./sandboxSetup.logic";

type VariableEditorState =
  | { readonly mode: "add" }
  | { readonly mode: "edit"; readonly variable: SandboxEnvironmentVariable };

const MASKED_DOTS = "••••••••";

function toPersistedEntry(variable: SandboxEnvironmentVariable): SandboxEnvironmentVariable {
  if (isSecretReference(variable.value)) return variable;
  if (variable.sensitive && variable.valueRedacted) {
    return { name: variable.name, value: "", sensitive: true, valueRedacted: true };
  }
  return { name: variable.name, value: variable.value, sensitive: variable.sensitive };
}

function EnvVariableEditorDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly state: VariableEditorState;
  readonly existingNames: ReadonlySet<string>;
  readonly busy: boolean;
  readonly onSave: (
    next: SandboxEnvironmentVariable,
    previousName: string | null,
  ) => Promise<boolean>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const isEdit = props.state.mode === "edit";
  const initialVariable = props.state.mode === "edit" ? props.state.variable : null;
  const secretSources = useSecretSources(props.environmentId);

  const [name, setName] = useState(initialVariable?.name ?? "");
  const [sensitive, setSensitive] = useState(initialVariable?.sensitive ?? true);
  const [sensitiveEdited, setSensitiveEdited] = useState(isEdit);
  const [plainValue, setPlainValue] = useState(
    initialVariable && !initialVariable.sensitive && typeof initialVariable.value === "string"
      ? initialVariable.value
      : "",
  );
  const [secretDraft, setSecretDraft] = useState<
    | { readonly kind: "saved" }
    | { readonly kind: "new"; readonly value: SettingsSecretValue }
    | { readonly kind: "cleared" }
  >(() => {
    if (!initialVariable || !initialVariable.sensitive) return { kind: "cleared" };
    if (isSecretReference(initialVariable.value) || initialVariable.valueRedacted) {
      return { kind: "saved" };
    }
    return initialVariable.value.length > 0
      ? { kind: "new", value: initialVariable.value }
      : { kind: "cleared" };
  });
  const [secretValid, setSecretValid] = useState(true);

  const trimmedName = name.trim();
  const nameValid = isValidSandboxEnvVarName(trimmedName);
  const nameDuplicate =
    (!isEdit || trimmedName !== initialVariable?.name) && props.existingNames.has(trimmedName);

  const initialSecretRef =
    initialVariable && isSecretReference(initialVariable.value) ? initialVariable.value : null;
  const keepsStoredEncryptedSecret =
    isEdit &&
    sensitive &&
    secretDraft.kind === "saved" &&
    initialVariable?.sensitive === true &&
    trimmedName === initialVariable.name;

  const canSave =
    nameValid &&
    !nameDuplicate &&
    (!sensitive ||
      (secretValid &&
        (keepsStoredEncryptedSecret ||
          (secretDraft.kind === "new" &&
            (isSecretReference(secretDraft.value) || secretDraft.value.length > 0)))));

  const handleNameChange = (nextName: string) => {
    setName(nextName);
    if (!isEdit && !sensitiveEdited) {
      const cleaned = nextName.trim();
      if (cleaned.length > 0) {
        setSensitive(isLikelySensitiveEnvVar(cleaned));
      }
    }
  };

  const handleSubmit = async () => {
    if (!canSave || props.busy) return;
    let nextVariable: SandboxEnvironmentVariable;
    if (!sensitive) {
      nextVariable = {
        name: trimmedName,
        value: plainValue,
        sensitive: false,
      };
    } else if (keepsStoredEncryptedSecret && initialVariable) {
      nextVariable = toPersistedEntry(initialVariable);
    } else if (secretDraft.kind === "new") {
      nextVariable = {
        name: trimmedName,
        value: secretDraft.value,
        sensitive: true,
      };
    } else {
      return;
    }
    const saved = await props.onSave(nextVariable, initialVariable?.name ?? null);
    if (saved) props.onClose();
  };

  const secretInputValue: SettingsSecretValue =
    secretDraft.kind === "new"
      ? secretDraft.value
      : secretDraft.kind === "saved" && initialSecretRef !== null
        ? initialSecretRef
        : "";

  return (
    <Dialog open onOpenChange={(open) => (!open ? props.onClose() : undefined)}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {isEdit ? <T>Edit environment variable</T> : <T>Add environment variable</T>}
          </DialogTitle>
          <DialogDescription>
            <T>
              Injected into cloud machines you create and refreshed when they wake or build
              snapshots.
            </T>
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <form
            id="sandbox-env-var-form"
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void handleSubmit();
            }}
          >
            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-foreground">
                <T>Name</T>
              </span>
              <Input
                autoFocus={!isEdit}
                font="mono"
                spellCheck={false}
                value={name}
                // oxlint-disable-next-line t3code/no-untranslated-copy -- example env var name
                placeholder="SUPABASE_ACCESS_TOKEN"
                aria-invalid={trimmedName.length > 0 && (!nameValid || nameDuplicate)}
                onChange={(event) => handleNameChange(event.target.value)}
              />
              {trimmedName.length > 0 && !nameValid ? (
                <span className="text-xs text-destructive">
                  <T>Use letters, numbers, and underscores starting with a letter or underscore.</T>
                </span>
              ) : nameDuplicate ? (
                <span className="text-xs text-destructive">
                  <T>An environment variable with this name already exists.</T>
                </span>
              ) : null}
            </label>

            <label className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-border/70 bg-muted/20 px-3.5 py-2.5">
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="text-xs font-medium text-foreground">
                  <T>Sensitive secret</T>
                </span>
                <span className="text-2xs text-muted-foreground">
                  <T>Store encrypted in the secret store and redact from bootstrap logs.</T>
                </span>
              </div>
              <Switch
                size="sm"
                checked={sensitive}
                onCheckedChange={(checked) => {
                  setSensitiveEdited(true);
                  setSensitive(checked);
                }}
              />
            </label>

            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-foreground">
                <T>Value</T>
              </span>
              {sensitive ? (
                <SecretSourceInput
                  autoFocus={isEdit}
                  aria-label={gt`Value`}
                  environmentId={props.environmentId}
                  disabled={props.busy}
                  configured={keepsStoredEncryptedSecret && initialSecretRef === null}
                  value={secretInputValue}
                  placeholder={
                    keepsStoredEncryptedSecret
                      ? gt`Leave blank to keep stored secret, or enter a new value`
                      : gt`Paste secret value or pick from a secret provider`
                  }
                  sources={secretSources}
                  onChange={(event) => {
                    const next = event.target.value;
                    setSecretDraft(
                      next.length > 0
                        ? { kind: "new", value: next }
                        : initialVariable?.sensitive
                          ? { kind: "saved" }
                          : { kind: "cleared" },
                    );
                  }}
                  onSecretChange={(value) =>
                    setSecretDraft(value ? { kind: "new", value } : { kind: "cleared" })
                  }
                  onValidityChange={setSecretValid}
                />
              ) : (
                <Input
                  autoFocus={isEdit}
                  font="mono"
                  spellCheck={false}
                  value={plainValue}
                  placeholder={gt`Enter value`}
                  onChange={(event) => setPlainValue(event.target.value)}
                />
              )}
            </div>
          </form>
        </DialogPanel>

        <DialogFooter>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={props.busy}
            onClick={props.onClose}
          >
            <T>Cancel</T>
          </Button>
          <Button
            type="submit"
            form="sandbox-env-var-form"
            size="sm"
            disabled={!canSave || props.busy}
          >
            {isEdit ? <T>Save variable</T> : <T>Add variable</T>}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function ImportDotEnvDialog(props: {
  readonly existingNames: ReadonlySet<string>;
  readonly busy: boolean;
  readonly onImport: (entries: ReadonlyArray<ParsedDotEnvEntry>) => Promise<boolean>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [rawContent, setRawContent] = useState("");
  const [sensitivityOverrides, setSensitivityOverrides] = useState<
    Readonly<Record<string, boolean>>
  >({});

  const parsed = parseDotEnvContent(rawContent);
  const resolvedEntries: ReadonlyArray<ParsedDotEnvEntry> = parsed.entries.map((entry) => ({
    ...entry,
    sensitive: sensitivityOverrides[entry.name] ?? entry.sensitive,
  }));

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    void file.text().then((text) => {
      setRawContent(text);
    });
    event.target.value = "";
  };

  const handleImport = async () => {
    if (resolvedEntries.length === 0 || props.busy) return;
    const saved = await props.onImport(resolvedEntries);
    if (saved) props.onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => (!open ? props.onClose() : undefined)}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>Import .env</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Paste <code className="font-mono">.env</code> lines or upload a file. Secret-like keys
              are marked sensitive automatically and stored encrypted.
            </T>
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="flex flex-col gap-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground">
                <T>.env contents</T>
              </span>
              <div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".env,.env.*,text/plain"
                  className="sr-only"
                  onChange={handleFileChange}
                />
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={props.busy}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <UploadIcon className="size-3.5" />
                  <T>Choose file</T>
                </Button>
              </div>
            </div>

            <div className="rounded-xl border border-border/75 bg-background/50 p-3 font-mono text-xs">
              <Textarea
                unstyled
                rows={6}
                spellCheck={false}
                aria-label={gt`.env contents`}
                className="w-full"
                value={rawContent}
                // oxlint-disable-next-line t3code/no-untranslated-copy -- example .env entries
                placeholder={"POSTHOG_API_KEY=phc_...\nGIT_AUTHOR_EMAIL=you@example.com"}
                onChange={(event) => setRawContent(event.target.value)}
              />
            </div>

            {resolvedEntries.length > 0 ? (
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>
                    <T>
                      <Var>{resolvedEntries.length}</Var> variables ready to import
                    </T>
                  </span>
                  {parsed.skippedLines > 0 ? (
                    <span>
                      <T>
                        <Var>{parsed.skippedLines}</Var> skipped
                      </T>
                    </span>
                  ) : null}
                </div>
                <div className="max-h-48 divide-y divide-border/55 overflow-y-auto rounded-xl border border-border/70 bg-muted/15">
                  {resolvedEntries.map((entry) => {
                    const overwrites = props.existingNames.has(entry.name);
                    return (
                      <div
                        key={entry.name}
                        className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="truncate font-mono font-medium text-foreground">
                            {entry.name}
                          </span>
                          {overwrites ? (
                            <Badge variant="warning" size="sm">
                              <T>Overwrite</T>
                            </Badge>
                          ) : null}
                        </div>
                        <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-2xs text-muted-foreground">
                          <T>Secret</T>
                          <Switch
                            size="sm"
                            checked={entry.sensitive}
                            onCheckedChange={(checked) =>
                              setSensitivityOverrides((prev) => ({
                                ...prev,
                                [entry.name]: checked,
                              }))
                            }
                          />
                        </label>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : rawContent.trim().length > 0 ? (
              <p className="text-xs text-muted-foreground">
                <T>No valid KEY=value entries found yet.</T>
              </p>
            ) : null}
          </div>
        </DialogPanel>

        <DialogFooter>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={props.busy}
            onClick={props.onClose}
          >
            <T>Cancel</T>
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={resolvedEntries.length === 0 || props.busy}
            onClick={() => void handleImport()}
          >
            {resolvedEntries.length > 0 ? (
              <T>
                Import <Var>{resolvedEntries.length}</Var>
              </T>
            ) : (
              <T>Import</T>
            )}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function SandboxEnvironmentVariablesSection(props: {
  readonly environmentId: EnvironmentId;
  readonly envVars: SandboxEnvironmentVariables;
  readonly canManage: boolean;
  readonly saving: boolean;
  readonly onSave: (next: SandboxEnvironmentVariables, successTitle: string) => Promise<boolean>;
}) {
  const gt = useGT();
  const [editor, setEditor] = useState<VariableEditorState | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [revealedNames, setRevealedNames] = useState<ReadonlySet<string>>(() => new Set());

  const existingNames = new Set(props.envVars.map((entry) => entry.name));

  const toggleReveal = (name: string) => {
    setRevealedNames((prev) => {
      const next = new Set(prev);
      if (next.has(name)) {
        next.delete(name);
      } else {
        next.add(name);
      }
      return next;
    });
  };

  const handleSaveVariable = async (
    nextVariable: SandboxEnvironmentVariable,
    previousName: string | null,
  ): Promise<boolean> => {
    const base = props.envVars
      .filter((entry) => entry.name !== previousName && entry.name !== nextVariable.name)
      .map(toPersistedEntry);
    const nextList = [...base, nextVariable].sort((a, b) => a.name.localeCompare(b.name));
    return props.onSave(
      nextList,
      previousName ? gt`Updated environment variable` : gt`Added environment variable`,
    );
  };

  const handleDeleteVariable = async (name: string) => {
    const nextList = props.envVars.filter((entry) => entry.name !== name).map(toPersistedEntry);
    await props.onSave(nextList, gt`Removed environment variable`);
  };

  const handleImportEntries = async (
    entries: ReadonlyArray<ParsedDotEnvEntry>,
  ): Promise<boolean> => {
    const merged = new Map<string, SandboxEnvironmentVariable>(
      props.envVars.map((entry) => [entry.name, toPersistedEntry(entry)]),
    );
    for (const entry of entries) {
      merged.set(entry.name, {
        name: entry.name,
        value: entry.value,
        sensitive: entry.sensitive,
      });
    }
    const nextList = Array.from(merged.values()).sort((a, b) => a.name.localeCompare(b.name));
    return props.onSave(nextList, gt`Imported ${{ count: entries.length }} environment variables`);
  };

  return (
    <>
      <SettingsSection
        id="cloud-sandbox-env-vars"
        title={gt`Environment`}
        description={
          <T>
            Applied to cloud machines you create and refreshed when they wake. Sensitive values are
            stored encrypted and redacted from logs.
          </T>
        }
        headerAction={
          props.canManage ? (
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={props.saving}
                onClick={() => setImportOpen(true)}
              >
                <UploadIcon className="size-3.5" />
                <T>Import .env</T>
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={props.saving}
                onClick={() => setEditor({ mode: "add" })}
              >
                <PlusIcon className="size-3.5" />
                <T>Add variable</T>
              </Button>
            </div>
          ) : null
        }
      >
        {props.envVars.length === 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
            <span className="text-xs text-muted-foreground">
              <T>
                No custom environment variables configured yet. Add API keys, git author emails, or
                import a <code className="font-mono">.env</code> file.
              </T>
            </span>
          </div>
        ) : (
          props.envVars.map((variable) => {
            const isRef = isSecretReference(variable.value);
            const isPlain = !variable.sensitive && typeof variable.value === "string";
            const isRevealed = isPlain && revealedNames.has(variable.name);

            return (
              <div
                key={variable.name}
                className="flex items-center justify-between gap-3 px-4 py-3"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="truncate font-mono text-xs font-medium text-foreground">
                    {variable.name}
                  </span>
                  {isRef ? (
                    <Badge variant="secondary" size="sm">
                      <KeyRoundIcon className="size-3" />
                      <T>Secret ref</T>
                    </Badge>
                  ) : variable.sensitive ? (
                    <LockIcon
                      className="size-3 shrink-0 text-muted-foreground"
                      aria-label={gt`Stored encrypted`}
                    />
                  ) : null}
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  {isRef ? (
                    <span className="max-w-44 truncate font-mono text-xs text-muted-foreground">
                      {variable.value.reference}
                    </span>
                  ) : isPlain ? (
                    <span className="max-w-48 truncate font-mono text-xs text-muted-foreground">
                      {isRevealed ? variable.value || gt`(empty)` : MASKED_DOTS}
                    </span>
                  ) : (
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <span className="font-mono text-xs tracking-wider text-muted-foreground">
                            {MASKED_DOTS}
                          </span>
                        }
                      />
                      <TooltipPopup>
                        <T>Stored encrypted on server</T>
                      </TooltipPopup>
                    </Tooltip>
                  )}

                  {isPlain ? (
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      aria-label={
                        isRevealed
                          ? gt`Hide ${{ name: variable.name }}`
                          : gt`Reveal ${{ name: variable.name }}`
                      }
                      onClick={() => toggleReveal(variable.name)}
                    >
                      {isRevealed ? (
                        <EyeOffIcon className="size-3.5" />
                      ) : (
                        <EyeIcon className="size-3.5" />
                      )}
                    </Button>
                  ) : null}

                  {props.canManage ? (
                    <Menu>
                      <MenuTrigger
                        render={
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost"
                            disabled={props.saving}
                            aria-label={gt`Actions for ${{ name: variable.name }}`}
                          />
                        }
                      >
                        <MoreVerticalIcon className="size-3.5" />
                      </MenuTrigger>
                      <MenuPopup align="end">
                        <MenuItem onClick={() => setEditor({ mode: "edit", variable })}>
                          <PencilIcon className="size-3.5" />
                          <T>Edit</T>
                        </MenuItem>
                        <MenuItem
                          variant="destructive"
                          onClick={() => void handleDeleteVariable(variable.name)}
                        >
                          <Trash2Icon className="size-3.5" />
                          <T>Delete</T>
                        </MenuItem>
                      </MenuPopup>
                    </Menu>
                  ) : null}
                </div>
              </div>
            );
          })
        )}
      </SettingsSection>

      {editor ? (
        <EnvVariableEditorDialog
          environmentId={props.environmentId}
          state={editor}
          existingNames={existingNames}
          busy={props.saving}
          onSave={handleSaveVariable}
          onClose={() => setEditor(null)}
        />
      ) : null}

      {importOpen ? (
        <ImportDotEnvDialog
          existingNames={existingNames}
          busy={props.saving}
          onImport={handleImportEntries}
          onClose={() => setImportOpen(false)}
        />
      ) : null}
    </>
  );
}
