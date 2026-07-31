#!/usr/bin/env node
// Runs the bundled /run-skill-generator skill in a fresh, non-interactive `claude` process.
//
// Why a subprocess: /run-skill-generator is only exposed by the standalone Claude Code CLI, not by
// editor-hosted sessions (e.g. the VSCode/Antigravity extension). Shelling out to the real `claude`
// binary on PATH sidesteps that runtime gap so /cinit's Step 0 works the same everywhere. Node (not
// bash) so this also runs unmodified on Windows, matching the other scripts under .claude/hooks/.
//
// --permission-mode bypassPermissions: chosen deliberately so install/build commands the skill
// discovers don't block waiting on a prompt nobody's watching. This auto-approves every tool call
// for the subprocess's lifetime — only run this against a repo you trust.
//
// Usage: node .claude/scripts/run-skill-generator.js
"use strict";

const { spawnSync } = require("child_process");
const path = require("path");

const repoRoot = path.join(__dirname, "..", "..");

const prompt =
  "/run-skill-generator Use yarn (not npm) for any Node.js project in this repo, even if a " +
  "package-lock.json is present alongside yarn.lock.";

const result = spawnSync(
  "claude",
  ["-p", prompt, "--permission-mode", "bypassPermissions", "--output-format", "text"],
  {
    cwd: repoRoot,
    stdio: "inherit",
    // .cmd shims on Windows aren't directly executable via CreateProcess; a shell resolves them.
    shell: process.platform === "win32",
  }
);

if (result.error) {
  console.error(`Failed to launch claude: ${result.error.message}`);
  process.exit(1);
}

process.exit(result.status ?? 1);
