#!/usr/bin/env node
// Arms the /crun completion hook: records which implementation agent must be
// invoked at least twice (initial implementation + at least one revision)
// before the flow is allowed to finish.
//
// Usage: node .claude/hooks/crun-init.js <implementer-agent-name>
"use strict";

const fs = require("fs");
const path = require("path");

const agent = (process.argv[2] || "").trim();
if (!agent) {
  console.error("Usage: node .claude/hooks/crun-init.js <implementer-agent-name>");
  process.exit(1);
}

const dir = path.join(process.cwd(), ".claude");
fs.mkdirSync(dir, { recursive: true });

const state = { active: true, agent, count: 0, blocks: 0 };
fs.writeFileSync(path.join(dir, ".crun-state.json"), JSON.stringify(state));
console.log(`crun state armed: counting invocations of agent "${agent}"`);
