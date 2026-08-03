#!/usr/bin/env node
"use strict";

// Backward-compatible entrypoint for the original prototype command.
process.argv.splice(2, 0, "provision");
require("./cli").main().catch((error) => {
  console.error(`Error: ${error.message}`);
  process.exitCode = 1;
});
