"use strict";

const {
  SCORE_OPTIONS,
  itemScore,
  levelName,
  scoreFromSelectName,
  scoreOption,
} = require("./model");

const CATEGORY_COLORS = ["blue", "purple", "pink", "yellow", "orange", "green", "brown", "gray"];

const richText = (content) => [{ type: "text", text: { content } }];
const plainText = (property) => (property?.rich_text ?? property?.title ?? []).map((part) => part.plain_text ?? part.text?.content ?? "").join("");

function databaseProperties(items) {
  const categories = [...new Set(items.map((item) => item.category))];
  return {
    Item: { title: {} },
    ID: { rich_text: {} },
    Category: {
      select: {
        options: categories.map((category, index) => ({
          name: category,
          color: CATEGORY_COLORS[index % CATEGORY_COLORS.length],
        })),
      },
    },
    Question: { rich_text: {} },
    Score: {
      select: {
        options: SCORE_OPTIONS.map(({ name, color }) => ({ name, color })),
      },
    },
    Evidence: { rich_text: {} },
    "Follow-up": { checkbox: {} },
  };
}

async function createAssessmentDatabase(client, parentPageId, assessment, workflow) {
  return client.databases.create({
    parent: { type: "page_id", page_id: parentPageId },
    title: richText(`Readiness Assessment — ${workflow.name}`),
    is_inline: true,
    initial_data_source: { properties: databaseProperties(assessment.items) },
  });
}

async function retrieveSingleDataSourceId(client, databaseId) {
  const retrieved = await client.databases.retrieve({ database_id: databaseId });
  const dataSources = retrieved.data_sources ?? [];
  if (dataSources.length !== 1) {
    throw new Error(`Expected one data source after database creation; received ${dataSources.length}.`);
  }
  return dataSources[0].id;
}

async function queryAllPages(client, dataSourceId) {
  const pages = [];
  let startCursor;
  do {
    const response = await client.dataSources.query({
      data_source_id: dataSourceId,
      page_size: 100,
      ...(startCursor ? { start_cursor: startCursor } : {}),
    });
    pages.push(...response.results.filter((result) => result.object === "page"));
    startCursor = response.has_more ? response.next_cursor : undefined;
  } while (startCursor);
  return pages;
}

async function listAllBlockChildren(client, blockId) {
  const blocks = [];
  const seenCursors = new Set();
  let startCursor;
  while (true) {
    const response = await client.blocks.children.list({
      block_id: blockId,
      page_size: 100,
      ...(startCursor ? { start_cursor: startCursor } : {}),
    });
    blocks.push(...response.results);
    if (!response.has_more) break;
    if (!response.next_cursor || seenCursors.has(response.next_cursor)) {
      throw new Error("Notion returned an invalid block pagination cursor.");
    }
    seenCursors.add(response.next_cursor);
    startCursor = response.next_cursor;
  }
  return blocks;
}

function assessmentIdFromPage(page) {
  const explicitId = plainText(page.properties?.ID).trim();
  if (explicitId) return explicitId;
  const title = plainText(page.properties?.Item);
  return title.split("·", 1)[0].trim();
}

async function seedMissingItems(client, dataSourceId, items) {
  const existingPages = await queryAllPages(client, dataSourceId);
  const existingIds = new Set(existingPages.map(assessmentIdFromPage).filter(Boolean));
  let created = 0;

  for (const item of items) {
    if (existingIds.has(item.id)) continue;
    await client.pages.create({
      parent: { type: "data_source_id", data_source_id: dataSourceId },
      properties: {
        Item: { title: richText(`${item.id} · ${item.item}`) },
        ID: { rich_text: richText(item.id) },
        Category: { select: { name: item.category } },
        Question: { rich_text: richText(item.question) },
        Score: { select: { name: scoreOption(item.sampleScore).name } },
        "Follow-up": { checkbox: item.sampleScore <= 1 },
      },
    });
    created += 1;
  }

  return { created, existing: items.length - created };
}

function parseAssessmentPage(page, expectedById) {
  const id = assessmentIdFromPage(page);
  if (!id || !expectedById.has(id)) return null;

  const scoreName = page.properties?.Score?.select?.name;
  const score = scoreFromSelectName(scoreName);
  const itemTitle = plainText(page.properties?.Item).replace(/^.*?\s·\s/u, "").trim();
  const category = page.properties?.Category?.select?.name;
  const expected = expectedById.get(id);

  return {
    ...expected,
    id,
    item: itemTitle || expected.item,
    category: category || expected.category,
    question: plainText(page.properties?.Question).trim() || expected.question,
    score,
    scoreName,
    evidence: plainText(page.properties?.Evidence).trim(),
    followUpChecked: Boolean(page.properties?.["Follow-up"]?.checkbox),
    pageId: page.id,
  };
}

async function readAssessment(client, dataSourceId, expectedItems) {
  const expectedById = new Map(expectedItems.map((item) => [item.id, item]));
  const pages = await queryAllPages(client, dataSourceId);
  const parsed = pages.map((page) => parseAssessmentPage(page, expectedById)).filter(Boolean);

  const seen = new Set();
  const duplicates = [];
  for (const item of parsed) {
    if (seen.has(item.id)) duplicates.push(item.id);
    seen.add(item.id);
  }
  if (duplicates.length) {
    throw new Error(`Duplicate assessment rows in Notion: ${[...new Set(duplicates)].join(", ")}.`);
  }

  const missing = expectedItems.filter((item) => !seen.has(item.id)).map((item) => item.id);
  if (missing.length) {
    throw new Error(`Assessment rows missing from Notion: ${missing.join(", ")}. Restore them before regenerating.`);
  }

  const unscored = parsed.filter((item) => item.score === null).map((item) => item.id);
  if (unscored.length) {
    throw new Error(`Assessment rows have no valid 0–3 Score: ${unscored.join(", ")}. Charter generation stopped safely.`);
  }

  const byId = new Map(parsed.map((item) => [item.id, item]));
  return expectedItems.map((item) => byId.get(item.id));
}

async function syncFollowUpFlags(client, items) {
  let updated = 0;
  for (const item of items) {
    const shouldBeChecked = item.score <= 1;
    if (item.followUpChecked === shouldBeChecked) continue;
    await client.pages.update({
      page_id: item.pageId,
      properties: { "Follow-up": { checkbox: shouldBeChecked } },
    });
    updated += 1;
  }
  return updated;
}

const heading2 = (content) => ({
  type: "heading_2",
  heading_2: { rich_text: richText(content) },
});
const paragraph = (content) => ({
  type: "paragraph",
  paragraph: { rich_text: richText(content) },
});
const bullet = (content) => ({
  type: "bulleted_list_item",
  bulleted_list_item: { rich_text: richText(content) },
});
const todo = (content) => ({
  type: "to_do",
  to_do: { rich_text: richText(content), checked: false },
});

function charterBlocks(charter, workflow) {
  const weakest = charter.weakestCategories.join(", ");
  const blocks = [
    {
      type: "callout",
      callout: {
        icon: { type: "emoji", emoji: "🧭" },
        rich_text: richText(
          `Autonomy ceiling: ${levelName(charter.ceiling)}. ` +
            `Weakest control: ${weakest} (score ${charter.weakestScore}/3).`,
        ),
      },
    },
    paragraph(workflow.description),
    paragraph("Decision rule: each category takes its lowest item score; the workflow takes its lowest category score; the public demo maps that score deterministically to L2–L5."),
    { type: "divider", divider: {} },
    heading2("Category readiness"),
    ...charter.byCategory.map((category) =>
      bullet(`${category.category} — ${category.readiness}/3 (${category.itemCount} items)`),
    ),
    heading2("✅ Authorized at the proposed operating mode"),
  ];

  if (charter.withinCeiling.length) {
    blocks.push(
      ...charter.withinCeiling.map((operation) =>
        bullet(`${operation.name} — target ${levelName(operation.targetLevel)}`),
      ),
    );
  } else {
    blocks.push(paragraph("None of the proposed operating modes are within the current ceiling."));
  }

  blocks.push(heading2("✋ Not authorized at the proposed operating mode"));
  if (charter.aboveCeiling.length) {
    blocks.push(
      ...charter.aboveCeiling.map((operation) =>
        bullet(
          `${operation.name} — target ${levelName(operation.targetLevel)} is above the ceiling; ` +
            `downgrade to ${levelName(charter.ceiling)} or strengthen the listed controls`,
        ),
      ),
    );
  } else {
    blocks.push(paragraph("None. Every proposed operating mode is within the current ceiling."));
  }

  blocks.push(
    heading2("🧾 Audit-trail requirements"),
    bullet("Every agent action: timestamp, acting identity, input reference, and outcome"),
    bullet("Approval events: approver, decision, and reason captured at the gate"),
    bullet("Prompt and policy version recorded so a reviewer can reconstruct the decision"),
    heading2("🔧 Follow-ups to raise the ceiling"),
  );

  if (charter.followUps.length) {
    blocks.push(
      ...charter.followUps.map((item) =>
        todo(`${item.id} ${item.item} (${item.category}) — currently "${scoreOption(itemScore(item)).name}"`),
      ),
    );
  } else {
    blocks.push(paragraph("No items are currently scored 0 or 1."));
  }

  blocks.push(
    { type: "divider", divider: {} },
    paragraph("Prototype note: fictional example data. Personal project — a conceptual prototype, not a production system."),
  );
  return blocks;
}

async function appendManagedBlocks(client, pageId, blocks) {
  if (blocks.length > 100) {
    throw new Error(`Charter contains ${blocks.length} blocks; the Notion append limit is 100.`);
  }
  const response = await client.blocks.children.append({
    block_id: pageId,
    children: blocks,
    position: { type: "end" },
  });
  return response.results.map((block) => block.id);
}

async function createCharterPage(client, parentPageId, workflow) {
  return client.pages.create({
    parent: { type: "page_id", page_id: parentPageId },
    icon: { type: "emoji", emoji: "📜" },
    properties: {
      title: { title: richText(`Workflow Charter — ${workflow.name}`) },
    },
  });
}

async function replaceCharterPage(client, pageId, managedBlockIds, charter, workflow, options = {}) {
  if (!Array.isArray(managedBlockIds) || managedBlockIds.length === 0) {
    throw new Error("State has no managed charter block IDs; refusing to replace possibly user-authored page content.");
  }

  const existing = await listAllBlockChildren(client, pageId);
  const existingIds = new Set(existing.map((block) => block.id));
  const missingManaged = managedBlockIds.filter((id) => !existingIds.has(id));
  if (missingManaged.length) {
    throw new Error("The charter page was edited outside the tool. Refusing to replace content until state is reconciled.");
  }

  const newManagedBlockIds = await appendManagedBlocks(client, pageId, charterBlocks(charter, workflow));
  let checkpointCompleted = false;
  try {
    if (options.checkpoint) {
      await options.checkpoint(newManagedBlockIds);
    }
    checkpointCompleted = true;
    for (const blockId of managedBlockIds) {
      await client.blocks.delete({ block_id: blockId });
    }
  } catch (error) {
    error.newManagedBlockIds = newManagedBlockIds;
    error.recoveryStateSaved = checkpointCompleted && Boolean(options.checkpoint);
    throw error;
  }

  return newManagedBlockIds;
}

async function resumePendingReplacement(client, pageId, pendingReplacement) {
  const oldManagedBlockIds = pendingReplacement?.oldManagedBlockIds;
  const newManagedBlockIds = pendingReplacement?.newManagedBlockIds;
  if (!Array.isArray(oldManagedBlockIds) || !Array.isArray(newManagedBlockIds) || newManagedBlockIds.length === 0) {
    throw new Error("Pending replacement state is invalid; refusing cleanup.");
  }

  const existing = await listAllBlockChildren(client, pageId);
  const existingIds = new Set(existing.map((block) => block.id));
  const missingNew = newManagedBlockIds.filter((id) => !existingIds.has(id));
  if (missingNew.length) {
    throw new Error("Pending replacement is missing new managed blocks; refusing cleanup.");
  }

  const newIds = new Set(newManagedBlockIds);
  for (const oldBlockId of oldManagedBlockIds) {
    if (existingIds.has(oldBlockId) && !newIds.has(oldBlockId)) {
      await client.blocks.delete({ block_id: oldBlockId });
    }
  }
  return newManagedBlockIds;
}

module.exports = {
  appendManagedBlocks,
  assessmentIdFromPage,
  charterBlocks,
  createAssessmentDatabase,
  createCharterPage,
  databaseProperties,
  listAllBlockChildren,
  queryAllPages,
  readAssessment,
  replaceCharterPage,
  resumePendingReplacement,
  retrieveSingleDataSourceId,
  seedMissingItems,
  syncFollowUpFlags,
};
