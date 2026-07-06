#!/usr/bin/env node
// SubagentStop hook for the /xrun pipeline: increments the invocation counter
// when the implementer agent recorded in .claude/.xrun-state.json finishes.
//
// The agent name is taken from argv[2] (set per matcher entry in settings.json,
// e.g. `node .claude/hooks/xrun-subagent-stop.js reactnt`), falling back to any
// agent field present in the hook's stdin payload.
"use strict";

const fs = require("fs");
const path = require("path");

function readStdin() {
  try {
    return fs.readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

let input = {};
try {
  input = JSON.parse(readStdin() || "{}");
} catch {
  // malformed payload — treat as empty, never break the session
}

const agent =
  (process.argv[2] || input.agent_type || input.agent_name || "").trim();
const cwd = input.cwd || process.cwd();
const stateFile = path.join(cwd, ".claude", ".xrun-state.json");

try {
  const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  if (state.active && agent && agent === state.agent) {
    state.count = (state.count || 0) + 1;
    fs.writeFileSync(stateFile, JSON.stringify(state));
  }
} catch {
  // no state file / unreadable — nothing to do
}
