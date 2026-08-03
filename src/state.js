"use strict";

const fs = require("node:fs");
const path = require("node:path");

const DEFAULT_STATE_PATH = path.resolve(__dirname, "..", ".notion-agent-readiness.json");

function readState(statePath = DEFAULT_STATE_PATH) {
  if (!fs.existsSync(statePath)) return null;
  let state;
  try {
    state = JSON.parse(fs.readFileSync(statePath, "utf8"));
  } catch (error) {
    throw new Error(`Could not read state file ${statePath}: ${error.message}`);
  }
  if (state.schemaVersion !== 1) {
    throw new Error(`Unsupported state schema version: ${state.schemaVersion ?? "missing"}.`);
  }
  return state;
}

function writeState(state, statePath = DEFAULT_STATE_PATH) {
  const temporaryPath = `${statePath}.tmp`;
  fs.writeFileSync(temporaryPath, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temporaryPath, statePath);
}

module.exports = { DEFAULT_STATE_PATH, readState, writeState };
