import type { SandboxProviderConfig, SandboxProviderKind } from "@t3tools/contracts";

const ENV_VAR_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_ENV_VAR_NAME_LENGTH = 128;
const MAX_ENV_VAR_VALUE_LENGTH = 4096;

const SENSITIVE_NAME_PATTERN =
  /(?:^|_)(?:KEY|SECRET|TOKEN|PAT|PASSWORD|PASS|PASSWD|CREDENTIAL|CREDENTIALS|AUTH|PRIVATE|COOKIE|CERT|DSN|APIKEY|ACCESS_KEY|CLIENT_SECRET)(?:$|_)|(?:DATABASE_URL|REDIS_URL|MONGO(?:DB)?_URI|CONNECTION_STRING|WEBHOOK_URL|SIGNING_KEY)/i;

export interface ParsedDotEnvEntry {
  readonly name: string;
  readonly value: string;
  readonly sensitive: boolean;
}

export interface ParsedDotEnvResult {
  readonly entries: ReadonlyArray<ParsedDotEnvEntry>;
  readonly skippedLines: number;
}

export function isValidSandboxEnvVarName(name: string): boolean {
  return (
    name.length > 0 && name.length <= MAX_ENV_VAR_NAME_LENGTH && ENV_VAR_NAME_PATTERN.test(name)
  );
}

export function isLikelySensitiveEnvVar(name: string): boolean {
  return SENSITIVE_NAME_PATTERN.test(name.trim());
}

function unquoteDotEnvValue(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return "";
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return trimmed
      .slice(1, -1)
      .replace(/\\n/g, "\n")
      .replace(/\\r/g, "\r")
      .replace(/\\t/g, "\t")
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, "\\");
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1);
  }
  // Strip inline comment preceded by whitespace on unquoted values.
  const commentIndex = trimmed.search(/\s+#/);
  return (commentIndex >= 0 ? trimmed.slice(0, commentIndex) : trimmed).trim();
}

export function parseDotEnvContent(content: string): ParsedDotEnvResult {
  const entriesByName = new Map<string, ParsedDotEnvEntry>();
  let skippedLines = 0;

  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;

    const withoutExport = trimmed.startsWith("export ")
      ? trimmed.slice("export ".length).trimStart()
      : trimmed;
    const eqIndex = withoutExport.indexOf("=");
    if (eqIndex <= 0) {
      skippedLines += 1;
      continue;
    }

    const name = withoutExport.slice(0, eqIndex).trim();
    const value = unquoteDotEnvValue(withoutExport.slice(eqIndex + 1));
    if (!isValidSandboxEnvVarName(name) || value.length > MAX_ENV_VAR_VALUE_LENGTH) {
      skippedLines += 1;
      continue;
    }

    entriesByName.set(name, {
      name,
      value,
      sensitive: isLikelySensitiveEnvVar(name),
    });
  }

  return {
    entries: Array.from(entriesByName.values()),
    skippedLines,
  };
}

function providerKindName(kind: SandboxProviderKind): string {
  switch (kind) {
    case "boat":
      // oxlint-disable-next-line t3code/no-untranslated-copy -- agent prompt product name
      return "Boat.dev";
    case "vercel":
      // oxlint-disable-next-line t3code/no-untranslated-copy -- agent prompt product name
      return "Vercel Sandbox";
    case "command":
      // oxlint-disable-next-line t3code/no-untranslated-copy -- agent prompt
      return "Custom command";
  }
}

export function buildCloudMachineSetupPrompt(input: {
  readonly environmentLabel: string;
  readonly projectTitle?: string | null;
  readonly repoUrl?: string | null;
  readonly activeProvider?: Pick<SandboxProviderConfig, "id" | "label" | "kind"> | null;
  readonly existingEnvVarCount: number;
  readonly hasInstallScript: boolean;
}): string {
  const contextLines: string[] = [
    `Help me configure my cloud machine setup for environment "${input.environmentLabel}".`,
  ];

  if (input.projectTitle) {
    contextLines.push(
      input.repoUrl
        ? `Target project: ${input.projectTitle} (${input.repoUrl})`
        : `Target project: ${input.projectTitle}`,
    );
  }
  if (input.activeProvider) {
    contextLines.push(
      `Configured cloud provider: ${input.activeProvider.label} (${providerKindName(input.activeProvider.kind)}, id: ${input.activeProvider.id})`,
    );
  } else {
    contextLines.push("Configured cloud provider: none yet");
  }
  contextLines.push(
    `Current state: ${input.hasInstallScript ? "custom install script set" : "auto-detecting package manager"}, ${input.existingEnvVarCount} custom environment variable(s).`,
  );

  return [
    ...contextLines,
    "",
    "Please:",
    "1. Call `t3_sandbox_config_read` to inspect my current cloud machine configuration, pre-installed tools, environment variables, and base snapshots.",
    "2. Inspect this repository (e.g. `package.json`, lockfiles, runtime version files, `.env.example`, scripts, or Dockerfiles) to identify system tools, dependency install commands, and required environment variables.",
    "3. Propose a concise setup plan (install script, machine size if needed, and environment variables) and apply the agreed changes using `t3_sandbox_config_update`.",
    "4. For any secret (API keys, tokens, PATs, passwords), always use `request_secret` and pass `{ secretRef }` to `t3_sandbox_config_update`, and never ask me to paste raw secrets in chat.",
    input.activeProvider
      ? "5. Once configured, ask if I want you to run `t3_sandbox_bake_snapshot` to build and verify the base snapshot."
      : "5. Once the install script and environment variables are ready, remind me to add a cloud provider in Settings → Cloud machines so we can build a base snapshot.",
  ].join("\n");
}
