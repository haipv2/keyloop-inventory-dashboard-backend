#!/usr/bin/env node
// Arms the /xrun completion hook: records which implementation agent must be
// invoked at least twice (initial implementation + at least one revision)
// before the flow is allowed to finish.
//
// Usage: node .claude/hooks/xrun-init.js <implementer-agent-name>
"use strict";

const fs = require("fs");
const path = require("path");

const agent = (process.argv[2] || "").trim();
if (!agent) {
  console.error("Usage: node .claude/hooks/xrun-init.js <implementer-agent-name>");
  process.exit(1);
}

const dir = path.join(process.cwd(), ".claude");
fs.mkdirSync(dir, { recursive: true });

const state = { active: true, agent, count: 0, blocks: 0 };
fs.writeFileSync(path.join(dir, ".xrun-state.json"), JSON.stringify(state));
console.log(`xrun state armed: counting invocations of agent "${agent}"`);
