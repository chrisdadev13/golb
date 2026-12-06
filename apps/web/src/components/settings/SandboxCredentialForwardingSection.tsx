import {
  isSecretReference,
  type EnvironmentId,
  type SandboxCredentialForwardingProfile,
  type SettingsSecretValue,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import * as Option from "effect/Option";
import { CheckCircle2Icon, ShieldCheckIcon } from "lucide-react";
import { T, Var, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { sourceControlEnvironment } from "../../state/sourceControl";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { SecretSourceInput, useSecretSources } from "./SecretSourceInput";

type SecretDraftState =
  | { readonly kind: "saved" }
  | { readonly kind: "new"; readonly value: SettingsSecretValue }
  | { readonly kind: "cleared" };

type SecretKeyField =
  | "githubToken"
  | "anthropicApiKey"
  | "openaiApiKey"
  | "geminiApiKey"
  | "openrouterApiKey";

type ToggleKeyField =
  | "forwardGithubToken"
  | "forwardAnthropicApiKey"
  | "forwardOpenaiApiKey"
  | "forwardGeminiApiKey"
  | "forwardOpenrouterApiKey";

interface CredentialRowConfig {
  readonly toggleField: ToggleKeyField;
  readonly secretField: SecretKeyField;
  readonly title: string;
  readonly envHint: string;
  readonly placeholder: string;
}

export function SandboxCredentialForwardingSection(props: {
  readonly environmentId: EnvironmentId;
  readonly profile: SandboxCredentialForwardingProfile;
  readonly saving: boolean;
  readonly onSave: (profile: SandboxCredentialForwardingProfile) => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const secretSources = useSecretSources(props.environmentId);
  const discovery = useEnvironmentQuery(
    sourceControlEnvironment.discovery({
      environmentId: props.environmentId,
      input: {},
    }),
    useMessages(),
  );
  const githubProvider = discovery.data?.sourceControlProviders.find(
    (item) => item.kind === "github",
  );
  const githubAuthenticated = githubProvider?.auth.status === "authenticated";
  const githubAccount = githubProvider ? Option.getOrNull(githubProvider.auth.account) : null;

  const [toggles, setToggles] = useState<Record<ToggleKeyField, boolean>>({
    forwardGithubToken: props.profile.forwardGithubToken,
    forwardAnthropicApiKey: props.profile.forwardAnthropicApiKey,
    forwardOpenaiApiKey: props.profile.forwardOpenaiApiKey,
    forwardGeminiApiKey: props.profile.forwardGeminiApiKey,
    forwardOpenrouterApiKey: props.profile.forwardOpenrouterApiKey,
  });

  const [secretDrafts, setSecretDrafts] = useState<Record<SecretKeyField, SecretDraftState>>({
    githubToken: props.profile.githubToken ? { kind: "saved" } : { kind: "cleared" },
    anthropicApiKey: props.profile.anthropicApiKey ? { kind: "saved" } : { kind: "cleared" },
    openaiApiKey: props.profile.openaiApiKey ? { kind: "saved" } : { kind: "cleared" },
    geminiApiKey: props.profile.geminiApiKey ? { kind: "saved" } : { kind: "cleared" },
    openrouterApiKey: props.profile.openrouterApiKey ? { kind: "saved" } : { kind: "cleared" },
  });

  const [validByField, setValidByField] = useState<Record<SecretKeyField, boolean>>({
    githubToken: true,
    anthropicApiKey: true,
    openaiApiKey: true,
    geminiApiKey: true,
    openrouterApiKey: true,
  });

  const rows: ReadonlyArray<CredentialRowConfig> = [
    {
      toggleField: "forwardGithubToken",
      secretField: "githubToken",
      title: gt`GitHub authentication`,
      // oxlint-disable-next-line t3code/no-untranslated-copy -- environment variable names
      envHint: "GH_TOKEN, GITHUB_TOKEN",
      placeholder: gt`Optional PAT override (reuses your T3 Code / gh CLI GitHub auth if blank)`,
    },
    {
      toggleField: "forwardAnthropicApiKey",
      secretField: "anthropicApiKey",
      title: gt`Anthropic API key`,
      // oxlint-disable-next-line t3code/no-untranslated-copy -- environment variable name
      envHint: "ANTHROPIC_API_KEY",
      placeholder: gt`Optional Anthropic key or secret reference`,
    },
    {
      toggleField: "forwardOpenaiApiKey",
      secretField: "openaiApiKey",
      title: gt`OpenAI API key`,
      // oxlint-disable-next-line t3code/no-untranslated-copy -- environment variable name
      envHint: "OPENAI_API_KEY",
      placeholder: gt`Optional OpenAI key or secret reference`,
    },
    {
      toggleField: "forwardGeminiApiKey",
      secretField: "geminiApiKey",
      title: gt`Gemini API key`,
      // oxlint-disable-next-line t3code/no-untranslated-copy -- environment variable names
      envHint: "GEMINI_API_KEY, GOOGLE_API_KEY",
      placeholder: gt`Optional Gemini key or secret reference`,
    },
    {
      toggleField: "forwardOpenrouterApiKey",
      secretField: "openrouterApiKey",
      title: gt`OpenRouter API key`,
      // oxlint-disable-next-line t3code/no-untranslated-copy -- environment variable name
      envHint: "OPENROUTER_API_KEY",
      placeholder: gt`Optional OpenRouter key or secret reference`,
    },
  ];

  const resolveDraftSecret = (field: SecretKeyField): SettingsSecretValue => {
    const draft = secretDrafts[field];
    if (draft.kind === "saved") return props.profile[field];
    if (draft.kind === "new") return draft.value;
    return "";
  };

  const allValid = Object.values(validByField).every(Boolean);

  const handleSave = () => {
    props.onSave({
      ...toggles,
      githubToken: resolveDraftSecret("githubToken"),
      anthropicApiKey: resolveDraftSecret("anthropicApiKey"),
      openaiApiKey: resolveDraftSecret("openaiApiKey"),
      geminiApiKey: resolveDraftSecret("geminiApiKey"),
      openrouterApiKey: resolveDraftSecret("openrouterApiKey"),
    });
  };

  return (
    <>
      <div className="flex items-start gap-2 px-4 py-3 text-xs text-muted-foreground">
        <ShieldCheckIcon className="mt-0.5 size-3.5 shrink-0" />
        <span>
          <T>
            Credentials are stored encrypted and only injected into sandbox providers where you
            explicitly enable credential forwarding. Values are never saved in sandbox records.
          </T>
        </span>
      </div>

      <div className="flex flex-col divide-y divide-border/55 px-4">
        {rows.map((row) => {
          const enabled = toggles[row.toggleField];
          const savedSecret = props.profile[row.secretField];
          const draft = secretDrafts[row.secretField];
          const inputValue =
            draft.kind === "new"
              ? draft.value
              : draft.kind === "saved" && isSecretReference(savedSecret)
                ? savedSecret
                : "";
          return (
            <div key={row.secretField} className="flex flex-col gap-2 py-3 first:pt-1 last:pb-1">
              <label className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 flex-col">
                  <span className="font-medium text-sm">{row.title}</span>
                  <span className="font-mono text-xs text-muted-foreground">{row.envHint}</span>
                </div>
                <Switch
                  checked={enabled}
                  onCheckedChange={(checked) =>
                    setToggles((prev) => ({ ...prev, [row.toggleField]: checked }))
                  }
                />
              </label>
              {enabled ? (
                <>
                  {row.secretField === "githubToken" ? (
                    <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                      <span className="flex min-w-0 items-center gap-1.5">
                        {draft.kind === "saved" || draft.kind === "new" ? (
                          <>
                            <CheckCircle2Icon className="size-3.5 shrink-0 text-success" />
                            <T>Using custom GitHub PAT override</T>
                          </>
                        ) : githubAuthenticated ? (
                          <>
                            <CheckCircle2Icon className="size-3.5 shrink-0 text-success" />
                            {githubAccount ? (
                              <T>
                                Reusing connected GitHub account (<Var>@{githubAccount}</Var>)
                              </T>
                            ) : (
                              <T>Reusing connected GitHub authentication</T>
                            )}
                          </>
                        ) : (
                          <T>
                            No GitHub auth detected. Paste a PAT below or connect GitHub in Source
                            control.
                          </T>
                        )}
                      </span>
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        onClick={() => void navigate({ to: "/settings/source-control" })}
                      >
                        <T>Source control</T>
                      </Button>
                    </div>
                  ) : null}
                  <SecretSourceInput
                    aria-label={row.title}
                    environmentId={props.environmentId}
                    disabled={props.saving}
                    configured={draft.kind === "saved" && typeof savedSecret === "string"}
                    value={inputValue}
                    placeholder={row.placeholder}
                    sources={secretSources}
                    onChange={(event) => {
                      const next = event.target.value;
                      setSecretDrafts((prev) => ({
                        ...prev,
                        [row.secretField]: next
                          ? { kind: "new", value: next }
                          : savedSecret
                            ? { kind: "saved" }
                            : { kind: "cleared" },
                      }));
                    }}
                    onSecretChange={(value) =>
                      setSecretDrafts((prev) => ({
                        ...prev,
                        [row.secretField]: value ? { kind: "new", value } : { kind: "cleared" },
                      }))
                    }
                    onValidityChange={(valid) =>
                      setValidByField((prev) => ({ ...prev, [row.secretField]: valid }))
                    }
                  />
                </>
              ) : null}
            </div>
          );
        })}
      </div>

      <div className="flex justify-end px-4 py-3">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!allValid || props.saving}
          onClick={handleSave}
        >
          <T>Save credential profile</T>
        </Button>
      </div>
    </>
  );
}
