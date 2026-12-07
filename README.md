<p align="center">
  <img src="./assets/prod/black-macos-1024.png" width="88" height="88" alt="Golb logo" />
</p>

<h1 align="center">Golb</h1>

<p align="center">An unofficial fork of <a href="https://github.com/pingdotgg/t3code">T3 Code</a> for running coding agents locally and in cloud machines.</p>

<p align="center">
  <a href="#build-from-source"><strong>Build from source</strong></a> ·
  <a href="#screenshots">Screenshots</a> ·
  <a href="#whats-different-in-this-fork">What's different</a> ·
  <a href="./docs/README.md">Docs</a> ·
  <a href="https://github.com/pingdotgg/t3code">Upstream T3 Code</a> ·
  <a href="./LICENSE">License</a> ·
  <a href="#trademarks-and-attribution">Trademarks</a>
</p>

> [!IMPORTANT]
> **Golb is an unofficial, independent fork based on the MIT-licensed [T3 Code](https://github.com/pingdotgg/t3code) source code** created by Theo and T3 Tools, Inc. It is **not affiliated with, endorsed by, sponsored by, or maintained by T3 Tools, Inc.**
>
> Looking for the official T3 Code desktop app, CLI, hosted web app, or mobile apps? See the official upstream repository at [github.com/pingdotgg/t3code](https://github.com/pingdotgg/t3code) or [t3.codes](https://t3.codes).

<p align="center">
  <img src="./.github/readme/hero.webp" width="100%" alt="Golb workspace showing an active thread with lifted tabs, pixel-grid sidebar status icons, compact composer, and a split Changes file tree" />
</p>

Golb runs the coding agents installed on your machine—or inside your own cloud sandboxes—behind one fast interface. Because it is a fork of [T3 Code](https://github.com/pingdotgg/t3code), it inherits the core server, orchestration, and provider ecosystem while experimenting with cloud machines, CI offloading, automations, and a redesigned workspace UI.

It works with Claude Code, Codex, OpenCode, Grok Build, Antigravity, Kiro, Pi, Muse Code, fx, and any [ACP](./docs/user/providers-acp.md) agent using your existing accounts and subscriptions.

## Screenshots

<table>
  <tr>
    <td width="50%">
      <img src="./.github/readme/home.webp" width="100%" alt="Golb two-column Home page with project switcher, scoped search, and recent threads" />
      <br />
      <sub><strong>Home</strong> — two-column project switcher, scoped thread search, and live status list.</sub>
    </td>
    <td width="50%">
      <img src="./.github/readme/prompt-canvas.webp" width="100%" alt="Golb minimalist new-thread prompt canvas with model picker, checkout selector, and branch indicator" />
      <br />
      <sub><strong>Prompt canvas</strong> — minimalist new-thread composer with model, checkout, and branch controls.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="./.github/readme/diff-review.webp" width="100%" alt="Golb full-panel unified diff review showing additions, deletions, and changed files tree" />
      <br />
      <sub><strong>Diff review</strong> — full-panel unified diff view with a clean file tree tab.</sub>
    </td>
    <td width="50%">
      <img src="./.github/readme/cloud-machines.webp" width="100%" alt="Golb Cloud machines settings with AI-guided setup, Boat.dev, Vercel Sandbox, custom drivers, and base snapshot pre-baking" />
      <br />
      <sub><strong>Cloud machines</strong> — BYOC sandboxes (Boat.dev, Vercel Sandbox, or custom commands) with AI-guided setup and base snapshots.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="./.github/readme/automations.webp" width="100%" alt="Golb Automations page showing suggested scheduled prompts and New automation button" />
      <br />
      <sub><strong>Automations</strong> — scheduled local or cloud prompts with a full-page editor.</sub>
    </td>
    <td width="50%">
      <img src="./.github/readme/models.webp" width="100%" alt="Golb Models settings page showing five drag-to-reorder default model slots across providers" />
      <br />
      <sub><strong>Model loadouts</strong> — drag-to-reorder default model slots across configured providers.</sub>
    </td>
  </tr>
</table>

## What's different in this fork

Everything in Golb builds directly on [upstream T3 Code](https://github.com/pingdotgg/t3code). Current fork additions and changes include:

- **BYOC Cloud Machines & sandboxes.** Launch agent threads in isolated cloud sandboxes via [Boat.dev](https://boat.dev), Vercel Sandbox, or a custom shell command driver—with GitHub-first auth, auto-pairing, Base Snapshots, local work handoff, AI-guided setup (persisted install scripts and environment variables), tunnel fallback, and automatic cleanup.
- **CI Mode.** Offload checks and git hooks to synced cloud runners with incremental git-patch sync and base-commit alignment.
- **Automations.** Dedicated Automations view under Home with a full-page editor supporting scheduled local or cloud execution.
- **Redesigned Home and workspace.** Two-column Home page with project switcher, scoped search, and GitHub owner avatar fallbacks; inset workspace chrome; minimalist new-thread prompt canvas and compact composer; default thread tabs with side chats (`Cmd+T`); animated 3×3 pixel-grid thread and PR status indicators in the sidebar; and a full-page Settings layout.
- **Model loadouts.** Default model loadout picker and settings page for quick switching across providers.
- **Unified PR review flow.** Status-grouped PR list, relevance-sorted diffs, markdown diff rendering, auto-collapsed sidebar, expanded diffs by default, and on-demand guided reviews.
- **Notification chimes.** OpenCode-style notification chimes with per-event sound pickers.
- **Isolated branding and local state.** Packaged as `golb` (`com.golb.desktop`, `golb://` and `golb-dev://` URL schemes) with desktop state stored under `~/.golb` (`golb-v2` / `golb-dev` user data) so it can run alongside an official T3 Code installation without colliding.

## Core capabilities (inherited from T3 Code)

- **Your subscriptions.** Drives the coding agents you are already signed in to without reselling tokens.
- **Every agent in one place.** Switch models mid-thread and hand tasks between agents.
- **Local and remote ready.** Run agents on your machine or connect over your local network, SSH, or Tailscale.
- **Git built in.** Per-thread worktrees, diff review, commit, push, and pull request workflows.
- **Open source.** MIT-licensed source code forked from [T3 Code](https://github.com/pingdotgg/t3code).

## Build from source

> [!NOTE]
> **Golb is currently source-only.** There are no prebuilt Golb installers, Homebrew casks, npm packages, or app store releases. Official install scripts (`t3.codes`), `npx t3@latest`, and the official mobile app store listings belong to upstream **T3 Code**, not this fork.

### 1. Install Vite+

Install [Vite+](https://viteplus.dev/guide/) (`vp` manages the pinned Node.js version declared in [`package.json`](./package.json)):

```bash
curl -fsSL https://vite.plus | bash
```

On Windows, in PowerShell:

```powershell
irm https://vite.plus/ps1 | iex
```

_(Optional: install Rust/Cargo if you want the native process telemetry helper in `native/resource-monitor`.)_

### 2. Clone and install dependencies

```bash
git clone https://github.com/chrisdadev13/golb.git
cd golb
vp i
```

On Windows, clone with long paths enabled so `.repos/` checks out cleanly:

```powershell
git clone -c core.longpaths=true https://github.com/chrisdadev13/golb.git
```

### 3. Run or package Golb

| Goal                                                      | Command                      |
| --------------------------------------------------------- | ---------------------------- |
| Run local server + web app (open the printed pairing URL) | `vp run dev`                 |
| Run Electron desktop app in dev mode                      | `vp run dev:desktop`         |
| Build & install `golb (Beta).app` on Apple Silicon macOS  | `vp run install:desktop:mac` |
| Package macOS `.dmg`                                      | `vp run dist:desktop:dmg`    |
| Package Windows installer                                 | `vp run dist:desktop:win`    |
| Package Linux `AppImage`                                  | `vp run dist:desktop:linux`  |

The packaged Golb desktop app stores its local state in `~/.golb`. When running dev servers from source, refer to [`docs/operations/00_development.md`](./docs/operations/00_development.md) for dev state directories and port offsets.

### 4. Sign in to an agent

Like upstream T3 Code, Golb needs at least one coding agent installed and signed in—for example [Claude Code](https://claude.com/product/claude-code) (`claude auth login`) or [Codex CLI](https://developers.openai.com/codex/cli) (`codex login`). See [provider setup](./docs/user/install.md#providers) for every supported agent.

## Documentation

The documentation under [`docs/`](./docs/README.md) is inherited from upstream [T3 Code](https://github.com/pingdotgg/t3code) and still refers to T3 Code in places, including upstream install instructions, internal `@t3tools/*` workspace names, and `T3CODE_*` environment variables:

- [Provider setup and inherited install notes](./docs/user/install.md)
- [Remote access](./docs/user/remote-access.md)
- [Permission modes](./docs/user/permission-modes.md)
- [Source control](./docs/user/source-control.md)
- [Connect outside agents over MCP](./docs/user/outside-agents.md)
- [FAQ](./docs/user/faq.md)

[All docs](./docs/README.md) has the full index.

## Contributing and issues

Golb is an independent, unofficial fork of T3 Code.

- Open issues and pull requests for Golb at [github.com/chrisdadev13/golb/issues](https://github.com/chrisdadev13/golb/issues).
- **Please do not report Golb bugs or issues to the upstream T3 Code repository or Discord** unless you have reproduced them on an official build of [pingdotgg/t3code](https://github.com/pingdotgg/t3code).
- For source builds and internals, see the [development runbook](./docs/operations/00_development.md#first-checkout) and [architecture overview](./docs/internals/01_architecture.md).

_(Looking for the earlier standalone Electrobun experiment previously hosted at `chrisdadev13/golb`? It has been moved to [chrisdadev13/golb-legacy](https://github.com/chrisdadev13/golb-legacy).)_

## Credits and upstream

Massive thanks to Theo, T3 Tools, Inc., and all contributors to [T3 Code](https://github.com/pingdotgg/t3code) for creating T3 Code and releasing its source code under the MIT License. Almost all of the foundation powering Golb comes from upstream T3 Code.

## License

The source code in this repository is licensed under the [MIT License](./LICENSE), derived from [pingdotgg/t3code](https://github.com/pingdotgg/t3code). The original `Copyright (c) 2026 T3 Tools Inc.` copyright notice and permission notice in [`LICENSE`](./LICENSE) are preserved in full.

## Trademarks and attribution

The MIT License applies **only to the source code**. It does not grant any rights to T3 Tools, Inc.'s trademarks, service marks, trade names, trade dress, or branding—including the names **T3 Code**, **T3 Connect**, and **T3 Tools**, the **T3** wordmark, logos, application icons, official domains, or official package and app store listings.

- **Unofficial fork.** Golb is an unofficial derivative work and is not affiliated with, endorsed by, sponsored by, or maintained by T3 Tools, Inc. All references to T3 Code here are strictly factual attribution to the upstream open-source project.
- **Internal identifiers.** To keep upstream compatibility manageable, some internal file names, workspace package scopes (`@t3tools/*`), environment variables (`T3CODE_*`), and inherited docs still reflect the upstream codebase. They do not indicate official status or affiliation.
- **Further forks.** If you fork or redistribute this repository, you must preserve the [`LICENSE`](./LICENSE) notice and comply with T3 Tools, Inc.'s trademark and branding policy in [`TRADEMARK.md`](./TRADEMARK.md).

### Official T3 Code channels

For the official T3 Code project maintained by T3 Tools, Inc., use only:

- Websites: [t3.codes](https://t3.codes) and [app.t3.codes](https://app.t3.codes)
- Source repository and releases: [github.com/pingdotgg/t3code](https://github.com/pingdotgg/t3code)
- CLI package: [`t3` on npm](https://www.npmjs.com/package/t3)
- Mobile apps: [iOS App Store](https://apps.apple.com/us/app/t3-code-remote-claude-more/id6787819824) and [Google Play](https://play.google.com/store/apps/details?id=com.t3tools.t3code)

See [`TRADEMARK.md`](./TRADEMARK.md) for the complete upstream trademark and branding policy.
