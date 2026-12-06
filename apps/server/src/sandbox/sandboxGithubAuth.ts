import { requireSettingsSecretLiteral, type ServerSettings } from "@t3tools/contracts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import { cloneUrlForProtocol, withoutRemoteUrlCredentials } from "@t3tools/shared/cloneUrl";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { readSourceControlHostSettings } from "@t3tools/source-control-core/shared/definition";
import * as GitHubClient from "@t3tools/source-control-github/shared/definition";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ProcessRunner from "../processRunner.ts";
import { requireSettingsSecret } from "../secrets/settingsSecretValue.ts";
import { resolveSourceControlHostSecrets } from "../sourceControl/sourceControlHostSecrets.ts";

const DEFAULT_GITHUB_HOST = "github.com";
const GH_AUTH_TIMEOUT = Duration.seconds(10);
const HOSTNAME_PATTERN =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*(?::\d{1,5})?$/;

const StoredGitHubAppSession = Schema.fromJsonString(
  Schema.Struct({
    accessToken: Schema.String,
    accessTokenExpiresAt: Schema.NullOr(Schema.Number),
  }),
);
const decodeStoredGitHubAppSession = Schema.decodeUnknownOption(StoredGitHubAppSession);

type SandboxGithubTokenSource =
  | "sandbox-override"
  | "source-control-settings"
  | "env"
  | "gh-cli"
  | "github-app";

interface ResolvedSandboxGithubToken {
  readonly token: string;
  readonly host: string;
  readonly source: SandboxGithubTokenSource;
}

/**
 * Normalizes a repository URL for cloud sandbox cloning: strips any embedded credentials
 * and converts SSH / SCP URLs (`git@github.com:org/repo.git`) to HTTPS so token-based
 * `GIT_ASKPASS` authentication works without SSH keys inside the VM.
 */
export function normalizeSandboxRepoUrl(repoUrl: string | undefined): string | undefined {
  if (!repoUrl) return undefined;
  const trimmed = repoUrl.trim();
  if (trimmed.length === 0) return undefined;
  const cleaned = withoutRemoteUrlCredentials(trimmed);
  return cloneUrlForProtocol(cleaned, "https") ?? cleaned;
}

/**
 * Extracts the remote hostname for GitHub credential lookup, defaulting to `github.com`
 * when no remote URL is provided or when `repoUrl` is a local filesystem path.
 */
function extractSandboxRepoHost(repoUrl: string | undefined): string {
  const normalized = normalizeSandboxRepoUrl(repoUrl);
  if (!normalized || !/^https?:\/\//i.test(normalized)) {
    return DEFAULT_GITHUB_HOST;
  }
  try {
    const hostname = new URL(normalized).hostname.trim().toLowerCase();
    return HOSTNAME_PATTERN.test(hostname) ? hostname : DEFAULT_GITHUB_HOST;
  } catch {
    return DEFAULT_GITHUB_HOST;
  }
}

function isGitHubDotCom(host: string): boolean {
  return host === "github.com" || host.endsWith(".ghe.com");
}

function isRecognizedGitHubHost(
  host: string,
  githubSettings: GitHubClient.GitHubSettings,
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  if (isGitHubDotCom(host) || host.split(".").includes("github")) return true;
  if (
    host in githubSettings.hosts ||
    host in githubSettings.tokens ||
    host in githubSettings.signIns
  ) {
    return true;
  }
  return env.GH_HOST?.trim().toLowerCase() === host;
}

function resolveEnvGithubToken(
  host: string,
  env: Readonly<Record<string, string | undefined>>,
): string {
  const names = isGitHubDotCom(host)
    ? ["GH_TOKEN", "GITHUB_TOKEN"]
    : env.GH_HOST?.trim().toLowerCase() === host
      ? ["GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"]
      : [];
  for (const name of names) {
    const value = env[name]?.trim() ?? "";
    if (value.length > 0) return value;
  }
  return "";
}

/**
 * Resolves a GitHub token in priority order: Cloud Machines PAT override,
 * Source Control PAT, host GH_TOKEN/GITHUB_TOKEN, `gh auth token`, then GitHub App session.
 */
export const resolveSandboxGithubToken = Effect.fn("SandboxGithubAuth.resolveToken")(
  function* (input: {
    readonly settings: ServerSettings;
    readonly repoUrl?: string | undefined;
  }): Effect.fn.Return<
    ResolvedSandboxGithubToken | null,
    never,
    SecretResolver.SecretResolver | ProcessRunner.ProcessRunner
  > {
    const secrets = yield* SecretResolver.SecretResolver;
    const processRunner = yield* ProcessRunner.ProcessRunner;
    const hostEnv = yield* HostProcess.Environment;
    const host = extractSandboxRepoHost(input.repoUrl);

    const rawGithubSettings = readSourceControlHostSettings(
      GitHubClient.settings,
      input.settings.sourceControlHosts[GitHubClient.definition.kind],
    );
    if (!isRecognizedGitHubHost(host, rawGithubSettings, hostEnv)) {
      return null;
    }

    // 1. Explicit Cloud Machines PAT override takes highest precedence.
    const overrideToken = yield* requireSettingsSecret(
      secrets,
      input.settings.sandboxCredentialForwarding.githubToken,
    ).pipe(
      Effect.map((raw) => raw.trim()),
      Effect.orElseSucceed(() => ""),
    );
    if (overrideToken.length > 0) {
      return { token: overrideToken, host, source: "sandbox-override" };
    }

    const hostChoice = rawGithubSettings.hosts[host];
    const hostDisabled = hostChoice?.enabled === false;

    // 2. Saved GitHub PAT in Settings → Source control.
    if (!hostDisabled) {
      const resolvedHosts = yield* resolveSourceControlHostSecrets(
        secrets,
        input.settings.sourceControlHosts,
        GitHubClient.definition.kind,
      ).pipe(Effect.orElseSucceed(() => input.settings.sourceControlHosts));
      const resolvedGithubSettings = readSourceControlHostSettings(
        GitHubClient.settings,
        resolvedHosts[GitHubClient.definition.kind],
      );
      const savedToken = yield* requireSettingsSecretLiteral(
        resolvedGithubSettings.tokens[host],
        input.settings.secretProviders,
      ).pipe(
        Effect.map((raw) => raw.trim()),
        Effect.orElseSucceed(() => ""),
      );
      if (savedToken.length > 0) {
        return { token: savedToken, host, source: "source-control-settings" };
      }
    }

    // 3. Host environment variables.
    const envToken = resolveEnvGithubToken(host, hostEnv);
    if (envToken.length > 0) {
      return { token: envToken, host, source: "env" };
    }

    if (hostDisabled) {
      return null;
    }

    // 4. Local GitHub CLI (`gh auth token`).
    const runGhToken = (account: string | undefined) =>
      processRunner
        .run({
          command: "gh",
          args: ["auth", "token", "--hostname", host, ...(account ? ["--user", account] : [])],
          timeout: GH_AUTH_TIMEOUT,
          env: {
            ...hostEnv,
            GH_DEBUG: "",
            GH_PROMPT_DISABLED: "1",
            GH_ENTERPRISE_TOKEN: "",
            GITHUB_ENTERPRISE_TOKEN: "",
          },
        })
        .pipe(
          Effect.map((result) => (result.code === 0 ? result.stdout.trim() : "")),
          Effect.orElseSucceed(() => ""),
        );

    const accountChoice = hostChoice?.account;
    const ghToken =
      (yield* runGhToken(accountChoice)) ||
      (accountChoice !== undefined ? yield* runGhToken(undefined) : "");
    if (ghToken.length > 0) {
      return { token: ghToken, host, source: "gh-cli" };
    }

    // 5. GitHub App sign-in session (only if unexpired).
    const appSessionOpt = decodeStoredGitHubAppSession(rawGithubSettings.signIns[host] ?? "");
    if (Option.isSome(appSessionOpt)) {
      const now = yield* Clock.currentTimeMillis;
      const { accessToken, accessTokenExpiresAt } = appSessionOpt.value;
      const trimmed = accessToken.trim();
      if (trimmed.length > 0 && (accessTokenExpiresAt === null || accessTokenExpiresAt > now)) {
        return { token: trimmed, host, source: "github-app" };
      }
    }

    return null;
  },
);
