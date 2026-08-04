#!/usr/bin/env node
// Stop hook for the /crun pipeline: blocks the flow from finishing until the
// implementer agent recorded in .claude/.crun-state.json has run at least
// twice (initial implementation + at least one revision after review).
// Gives up after 6 blocks so a broken flow can't loop forever.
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

const cwd = input.cwd || process.cwd();
const stateFile = path.join(cwd, ".claude", ".crun-state.json");

let state;
try {
  state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
} catch {
  process.exit(0); // no active /crun flow
}

if (!state.active) process.exit(0);

if ((state.count || 0) < 2 && (state.blocks || 0) < 6) {
  state.blocks = (state.blocks || 0) + 1;
  fs.writeFileSync(stateFile, JSON.stringify(state));
  const msg =
    `The implementer agent "${state.agent}" has been invoked ${state.count || 0} time(s) so far in this ` +
    `/crun flow; the workflow requires it to implement AND then revise after reviewer feedback ` +
    `(minimum 2 invocations) before finishing. Get reviewer feedback and call "${state.agent}" again to address it.`;
  console.log(JSON.stringify({ decision: "block", reason: msg }));
} else {
  state.active = false;
  fs.writeFileSync(stateFile, JSON.stringify(state));
}
