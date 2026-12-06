import { describe, expect, it } from "vite-plus/test";

import {
  buildCloudMachineSetupPrompt,
  isLikelySensitiveEnvVar,
  parseDotEnvContent,
} from "./sandboxSetup.logic";

describe("parseDotEnvContent", () => {
  it("parses export, quotes, inline comments, deduplicates keys, and skips invalid lines", () => {
    const result = parseDotEnvContent(`
      # Comment line
      export EDUCATO_PAT="ghp_abc123"
      GIT_AUTHOR_EMAIL=dev@example.com # inline comment
      SINGLE_QUOTED='hello # not comment'
      DUP_KEY=first
      DUP_KEY=second
      INVALID-NAME=nope
      MISSING_EQUALS
      EMPTY_VAL=
    `);

    expect(result.skippedLines).toBe(2);
    expect(result.entries).toEqual([
      { name: "EDUCATO_PAT", value: "ghp_abc123", sensitive: true },
      { name: "GIT_AUTHOR_EMAIL", value: "dev@example.com", sensitive: false },
      { name: "SINGLE_QUOTED", value: "hello # not comment", sensitive: false },
      { name: "DUP_KEY", value: "second", sensitive: true },
      { name: "EMPTY_VAL", value: "", sensitive: false },
    ]);
  });

  it("classifies secret-like names as sensitive and plain config as non-sensitive", () => {
    expect(isLikelySensitiveEnvVar("POSTHOG_API_KEY")).toBe(true);
    expect(isLikelySensitiveEnvVar("SUPABASE_ACCESS_TOKEN")).toBe(true);
    expect(isLikelySensitiveEnvVar("DATABASE_URL")).toBe(true);
    expect(isLikelySensitiveEnvVar("GIT_COMMITTER_EMAIL")).toBe(false);
    expect(isLikelySensitiveEnvVar("NODE_ENV")).toBe(false);
  });
});

describe("buildCloudMachineSetupPrompt", () => {
  it("instructs the agent to use sandbox config tools and request_secret", () => {
    const prompt = buildCloudMachineSetupPrompt({
      environmentLabel: "MacBook Pro",
      projectTitle: "compaso_web",
      repoUrl: "https://github.com/acme/compaso_web.git",
      activeProvider: { id: "boat", label: "Boat.dev", kind: "boat" },
      existingEnvVarCount: 2,
      hasInstallScript: false,
    });

    expect(prompt).toContain("t3_sandbox_config_read");
    expect(prompt).toContain("t3_sandbox_config_update");
    expect(prompt).toContain("request_secret");
    expect(prompt).toContain("t3_sandbox_bake_snapshot");
    expect(prompt).toContain("compaso_web");
    expect(prompt).toContain("Boat.dev");
  });
});
