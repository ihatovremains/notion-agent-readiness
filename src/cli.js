#!/usr/bin/env node
"use strict";

const assessment = require("../data/sample-assessment.json");
const workflow = require("../data/sample-workflow.json");
const { deriveCharter, levelName, scoreOption, validateAssessment, validateWorkflow } = require("./model");
const {
  appendManagedBlocks,
  charterBlocks,
  createAssessmentDatabase,
  createCharterPage,
  readAssessment,
  replaceCharterPage,
  resumePendingReplacement,
  retrieveSingleDataSourceId,
  seedMissingItems,
  syncFollowUpFlags,
} = require("./notion");
const { DEFAULT_STATE_PATH, readState, writeState } = require("./state");

const NOTION_VERSION = "2026-03-11";

function normalizeNotionId(value, label) {
  if (typeof value !== "string") throw new Error(`${label} is required.`);
  const compactMatches = value.match(/[0-9a-f]{32}/giu) ?? [];
  const dashedMatches = value.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/giu) ?? [];
  const raw = dashedMatches.at(-1) ?? compactMatches.at(-1);
  if (!raw) {
    throw new Error(`${label} must be a Notion page ID or a URL containing one.`);
  }
  const compact = raw.replaceAll("-", "").toLowerCase();
  return `${compact.slice(0, 8)}-${compact.slice(8, 12)}-${compact.slice(12, 16)}-${compact.slice(16, 20)}-${compact.slice(20)}`;
}

function notionUrl(id) {
  return `https://www.notion.so/${id.replaceAll("-", "")}`;
}

function loadEnvironment() {
  require("dotenv").config({ quiet: true });
}

function createClient() {
  const token = process.env.NOTION_TOKEN;
  if (!token || token.includes("xxxxxxxx")) {
    throw new Error("Set NOTION_TOKEN in .env first (see .env.example). Never commit the token.");
  }
  const { Client } = require("@notionhq/client");
  return new Client({ auth: token, notionVersion: NOTION_VERSION });
}

function printPreview() {
  const charter = deriveCharter(assessment.items, workflow, assessment.categories);
  console.log(`Workflow: ${workflow.name}`);
  console.log(`Autonomy ceiling: ${levelName(charter.ceiling)}`);
  console.log(`Weakest control: ${charter.weakestCategories.join(", ")} (${charter.weakestScore}/3)`);
  console.log("\nCategory readiness");
  for (const category of charter.byCategory) {
    console.log(`  ${category.readiness}/3  ${category.category}`);
  }
  console.log("\nAuthorized at the proposed operating mode");
  for (const operation of charter.withinCeiling) {
    console.log(`  ✓ ${operation.name} (${levelName(operation.targetLevel)})`);
  }
  console.log("\nNot authorized at the proposed operating mode");
  for (const operation of charter.aboveCeiling) {
    console.log(`  ! ${operation.name} (${levelName(operation.targetLevel)})`);
  }
  console.log("\nFollow-ups");
  for (const item of charter.followUps) {
    console.log(`  [ ] ${item.id} ${item.item} — ${scoreOption(item.sampleScore).name}`);
  }
  console.log("\nPreview only — no Notion content was read or changed.");
}

async function provision() {
  loadEnvironment();
  const client = createClient();
  let state = readState();

  if (state?.managedBlockIds?.length) {
    throw new Error(`This project is already provisioned. Run "npm run regenerate" instead, or inspect ${DEFAULT_STATE_PATH}.`);
  }

  if (!state) {
    const parentPageId = normalizeNotionId(process.env.NOTION_PARENT_PAGE_ID, "NOTION_PARENT_PAGE_ID");
    console.log("Creating the assessment database…");
    const database = await createAssessmentDatabase(client, parentPageId, assessment, workflow);
    state = {
      schemaVersion: 1,
      apiVersion: NOTION_VERSION,
      parentPageId,
      databaseId: database.id,
      databaseUrl: database.url ?? notionUrl(database.id),
      expectedItemIds: assessment.items.map((item) => item.id),
      workflowName: workflow.name,
    };
    writeState(state);
    console.log(`  ✔ ${state.databaseUrl}`);
  } else {
    console.log("Resuming from the local state file…");
  }

  if (!state.dataSourceId) {
    console.log("Discovering the initial data source…");
    state = { ...state, dataSourceId: await retrieveSingleDataSourceId(client, state.databaseId) };
    writeState(state);
    console.log(`  ✔ ${state.dataSourceId}`);
  }

  console.log("Seeding missing assessment items…");
  const seeded = await seedMissingItems(client, state.dataSourceId, assessment.items);
  console.log(`  ✔ ${seeded.created} created, ${seeded.existing} already present`);

  console.log("Reading current Notion scores and deriving the charter…");
  const currentItems = await readAssessment(client, state.dataSourceId, assessment.items);
  const charter = deriveCharter(currentItems, workflow, assessment.categories);
  if (!state.charterPageId) {
    const page = await createCharterPage(client, state.parentPageId, workflow);
    state = { ...state, charterPageId: page.id, charterUrl: page.url ?? notionUrl(page.id) };
    writeState(state);
  }

  const existingBlocks = await client.blocks.children.list({ block_id: state.charterPageId, page_size: 1 });
  if (existingBlocks.results.length) {
    throw new Error("The unfinished Charter page is not empty. Refusing to append duplicate or overwrite user-authored content.");
  }
  const managedBlockIds = await appendManagedBlocks(
    client,
    state.charterPageId,
    charterBlocks(charter, workflow),
  );
  state = { ...state, managedBlockIds };
  writeState(state);
  console.log(`  ✔ ${state.charterUrl}`);
  console.log(`Done. Current ceiling: ${levelName(charter.ceiling)}.`);
}

async function regenerate() {
  loadEnvironment();
  const client = createClient();
  let state = readState();
  if (!state?.dataSourceId || !state?.charterPageId) {
    throw new Error(`No complete provision state found at ${DEFAULT_STATE_PATH}. Run "npm run provision" first.`);
  }
  if (state.workflowName !== workflow.name) {
    throw new Error("The local workflow no longer matches the provisioned state. Review the state before continuing.");
  }

  if (state.pendingReplacement) {
    console.log("Resuming interrupted Charter cleanup…");
    const recoveredManagedBlockIds = await resumePendingReplacement(
      client,
      state.charterPageId,
      state.pendingReplacement,
    );
    state = { ...state, managedBlockIds: recoveredManagedBlockIds };
    delete state.pendingReplacement;
    writeState(state);
    console.log("  ✔ recovery complete");
  }

  console.log("Reading current assessment scores from Notion…");
  const currentItems = await readAssessment(client, state.dataSourceId, assessment.items);
  const charter = deriveCharter(currentItems, workflow, assessment.categories);
  const flagUpdates = await syncFollowUpFlags(client, currentItems);

  console.log("Replacing the tool-managed charter blocks…");
  const managedBlockIds = await replaceCharterPage(
    client,
    state.charterPageId,
    state.managedBlockIds,
    charter,
    workflow,
    {
      checkpoint: async (newManagedBlockIds) => {
        writeState({
          ...state,
          pendingReplacement: {
            oldManagedBlockIds: state.managedBlockIds,
            newManagedBlockIds,
          },
        });
      },
    },
  );
  const completedState = { ...state, managedBlockIds };
  delete completedState.pendingReplacement;
  writeState(completedState);
  console.log(`  ✔ ${state.charterUrl ?? notionUrl(state.charterPageId)}`);
  console.log(`Done. Current ceiling: ${levelName(charter.ceiling)}; ${flagUpdates} follow-up flag(s) synchronized.`);
}

function printHelp() {
  console.log(`notion-agent-readiness

Usage:
  node src/cli.js preview       Derive the sample charter locally; no token required
  node src/cli.js provision     Create and seed the Notion assessment and charter
  node src/cli.js regenerate    Read current Notion scores and update the charter
`);
}

async function main(argv = process.argv.slice(2)) {
  validateAssessment(assessment);
  validateWorkflow(workflow);
  const command = argv[0] ?? "help";
  if (command === "preview") return printPreview();
  if (command === "provision") return provision();
  if (command === "regenerate") return regenerate();
  if (command === "help" || command === "--help" || command === "-h") return printHelp();
  throw new Error(`Unknown command: ${command}. Run with --help.`);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`Error: ${error.message}`);
    if (error.recoveryStateSaved) {
      console.error('Recovery state was saved. Re-run "npm run regenerate" to finish cleanup safely.');
    } else if (error.newManagedBlockIds) {
      console.error("New charter blocks were appended before cleanup failed. Review the page and state before retrying.");
    }
    process.exitCode = 1;
  });
}

module.exports = { main, normalizeNotionId, notionUrl };
