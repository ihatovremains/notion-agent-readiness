"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const assessment = require("../data/sample-assessment.json");
const workflow = require("../data/sample-workflow.json");
const { deriveCharter } = require("../src/model");
const {
  charterBlocks,
  createAssessmentDatabase,
  listAllBlockChildren,
  readAssessment,
  replaceCharterPage,
  resumePendingReplacement,
  retrieveSingleDataSourceId,
  seedMissingItems,
} = require("../src/notion");

function pageFor(item, overrides = {}) {
  const score = Object.hasOwn(overrides, "score") ? overrides.score : item.sampleScore;
  return {
    object: "page",
    id: overrides.id ?? `page-${item.id}`,
    properties: {
      Item: { title: [{ plain_text: `${item.id} · ${item.item}` }] },
      ID: { rich_text: [{ plain_text: item.id }] },
      Category: { select: { name: item.category } },
      Question: { rich_text: [{ plain_text: item.question }] },
      Score: { select: score === null ? null : { name: `${score} — Label` } },
      Evidence: { rich_text: [] },
      "Follow-up": { checkbox: score <= 1 },
    },
  };
}

test("the generated Charter identifies its proposed limits as a draft", () => {
  const charter = deriveCharter(assessment.items, workflow, assessment.categories);
  const blocks = charterBlocks(charter, workflow);
  assert.match(blocks[0].callout.rich_text[0].text.content, /^Draft for human review\. Proposed ceiling: L3/);
  const headings = blocks.filter((block) => block.type === "heading_2")
    .map((block) => block.heading_2.rich_text[0].text.content);
  assert.ok(headings.includes("Within the draft ceiling"));
  assert.ok(headings.includes("Above the draft ceiling"));
});

test("database creation uses a 2025+ initial data source schema", async () => {
  let createPayload;
  const client = {
    databases: {
      create: async (payload) => {
        createPayload = payload;
        return { id: "database-id", url: "https://notion.example/database" };
      },
      retrieve: async () => ({ data_sources: [{ id: "data-source-id" }] }),
    },
  };

  const database = await createAssessmentDatabase(client, "parent-id", assessment, workflow);
  const dataSourceId = await retrieveSingleDataSourceId(client, database.id);
  assert.equal(dataSourceId, "data-source-id");
  assert.ok(createPayload.initial_data_source.properties.Score.select);
  assert.ok(createPayload.initial_data_source.properties.ID.rich_text);
  assert.equal(createPayload.properties, undefined);
});

test("seeding parents rows to a data source and skips existing IDs", async () => {
  const created = [];
  const client = {
    dataSources: {
      query: async () => ({ results: [pageFor(assessment.items[0])], has_more: false, next_cursor: null }),
    },
    pages: { create: async (payload) => created.push(payload) },
  };
  const result = await seedMissingItems(client, "data-source-id", assessment.items.slice(0, 2));
  assert.deepEqual(result, { created: 1, existing: 1 });
  assert.deepEqual(created[0].parent, { type: "data_source_id", data_source_id: "data-source-id" });
});

test("current Notion scores are read and ordered by the local definition", async () => {
  const reversed = [...assessment.items].reverse().map((item) => pageFor(item, { score: 2 }));
  const client = {
    dataSources: { query: async () => ({ results: reversed, has_more: false, next_cursor: null }) },
  };
  const items = await readAssessment(client, "data-source-id", assessment.items);
  assert.equal(items[0].id, assessment.items[0].id);
  assert.ok(items.every((item) => item.score === 2));
  assert.equal(deriveCharter(items, workflow, assessment.categories).ceiling, 4);
});

test("an unscored Notion row stops charter generation", async () => {
  const pages = assessment.items.map((item, index) => pageFor(item, { score: index === 0 ? null : 2 }));
  const client = {
    dataSources: { query: async () => ({ results: pages, has_more: false, next_cursor: null }) },
  };
  await assert.rejects(
    () => readAssessment(client, "data-source-id", assessment.items),
    /no valid 0–3 Score.*Charter generation stopped safely/,
  );
});

test("regeneration preserves user-authored blocks and removes only managed blocks", async () => {
  const deleted = [];
  const client = {
    blocks: {
      children: {
        list: async () => ({ results: [{ id: "old-1" }, { id: "user-note" }, { id: "old-2" }] }),
        append: async () => ({ results: [{ id: "new-1" }, { id: "new-2" }] }),
      },
      delete: async ({ block_id: blockId }) => deleted.push(blockId),
    },
  };
  const charter = deriveCharter(assessment.items, workflow, assessment.categories);
  const result = await replaceCharterPage(client, "charter-page", ["old-1", "old-2"], charter, workflow);
  assert.deepEqual(result, ["new-1", "new-2"]);
  assert.deepEqual(deleted, ["old-1", "old-2"]);
});

test("managed block verification paginates beyond the first 100 blocks", async () => {
  const listCalls = [];
  const deleted = [];
  const client = {
    blocks: {
      children: {
        list: async (payload) => {
          listCalls.push(payload);
          if (!payload.start_cursor) {
            return {
              results: Array.from({ length: 100 }, (_, index) => ({ id: `user-${index}` })),
              has_more: true,
              next_cursor: "page-2",
            };
          }
          return { results: [{ id: "old-managed" }], has_more: false, next_cursor: null };
        },
        append: async () => ({ results: [{ id: "new-managed" }] }),
      },
      delete: async ({ block_id: blockId }) => deleted.push(blockId),
    },
  };
  const charter = deriveCharter(assessment.items, workflow, assessment.categories);
  const result = await replaceCharterPage(client, "charter-page", ["old-managed"], charter, workflow);
  assert.deepEqual(result, ["new-managed"]);
  assert.equal(listCalls.length, 2);
  assert.equal(listCalls[1].start_cursor, "page-2");
  assert.deepEqual(deleted, ["old-managed"]);
});

test("replacement checkpoints new blocks before deleting old blocks", async () => {
  const events = [];
  const client = {
    blocks: {
      children: {
        list: async () => ({
          results: [{ id: "old-1" }, { id: "old-2" }, { id: "user-note" }],
          has_more: false,
          next_cursor: null,
        }),
        append: async () => {
          events.push("append");
          return { results: [{ id: "new-1" }, { id: "new-2" }] };
        },
      },
      delete: async ({ block_id: blockId }) => {
        events.push(`delete:${blockId}`);
        if (blockId === "old-2") throw new Error("fixture delete failure");
      },
    },
  };
  const charter = deriveCharter(assessment.items, workflow, assessment.categories);
  await assert.rejects(
    async () => {
      try {
        await replaceCharterPage(client, "charter-page", ["old-1", "old-2"], charter, workflow, {
          checkpoint: async (newIds) => {
            events.push(`checkpoint:${newIds.join(",")}`);
          },
        });
      } catch (error) {
        assert.equal(error.recoveryStateSaved, true);
        throw error;
      }
    },
    /fixture delete failure/,
  );
  assert.deepEqual(events, ["append", "checkpoint:new-1,new-2", "delete:old-1", "delete:old-2"]);
});

test("checkpoint failure leaves every old managed block untouched", async () => {
  const deleted = [];
  const client = {
    blocks: {
      children: {
        list: async () => ({ results: [{ id: "old-1" }], has_more: false, next_cursor: null }),
        append: async () => ({ results: [{ id: "new-1" }] }),
      },
      delete: async ({ block_id: blockId }) => deleted.push(blockId),
    },
  };
  const charter = deriveCharter(assessment.items, workflow, assessment.categories);
  await assert.rejects(
    () =>
      replaceCharterPage(client, "charter-page", ["old-1"], charter, workflow, {
        checkpoint: async () => {
          throw new Error("fixture checkpoint failure");
        },
      }),
    /fixture checkpoint failure/,
  );
  assert.deepEqual(deleted, []);
});

test("block pagination helper returns every top-level block", async () => {
  const client = {
    blocks: {
      children: {
        list: async ({ start_cursor: startCursor }) =>
          startCursor
            ? { results: [{ id: "second" }], has_more: false, next_cursor: null }
            : { results: [{ id: "first" }], has_more: true, next_cursor: "next" },
      },
    },
  };
  assert.deepEqual(await listAllBlockChildren(client, "page"), [{ id: "first" }, { id: "second" }]);
});

test("invalid block pagination fails closed before replacement", async () => {
  const client = {
    blocks: {
      children: {
        list: async () => ({ results: [], has_more: true, next_cursor: null }),
      },
    },
  };
  await assert.rejects(() => listAllBlockChildren(client, "page"), /invalid block pagination cursor/);
});

test("pending replacement recovery deletes only surviving old managed blocks", async () => {
  const deleted = [];
  const client = {
    blocks: {
      children: {
        list: async () => ({
          results: [{ id: "old-2" }, { id: "new-1" }, { id: "new-2" }, { id: "user-note" }],
          has_more: false,
          next_cursor: null,
        }),
      },
      delete: async ({ block_id: blockId }) => deleted.push(blockId),
    },
  };
  const result = await resumePendingReplacement(client, "page", {
    oldManagedBlockIds: ["old-1", "old-2"],
    newManagedBlockIds: ["new-1", "new-2"],
  });
  assert.deepEqual(result, ["new-1", "new-2"]);
  assert.deepEqual(deleted, ["old-2"]);
});

test("pending replacement recovery preserves old blocks when new blocks are missing", async () => {
  const deleted = [];
  const client = {
    blocks: {
      children: {
        list: async () => ({
          results: [{ id: "old-1" }, { id: "old-2" }, { id: "new-1" }],
          has_more: false,
          next_cursor: null,
        }),
      },
      delete: async ({ block_id: blockId }) => deleted.push(blockId),
    },
  };
  await assert.rejects(
    () =>
      resumePendingReplacement(client, "page", {
        oldManagedBlockIds: ["old-1", "old-2"],
        newManagedBlockIds: ["new-1", "new-2"],
      }),
    /missing new managed blocks/,
  );
  assert.deepEqual(deleted, []);
});

test("regeneration refuses to overwrite when managed state and page diverge", async () => {
  const client = {
    blocks: {
      children: { list: async () => ({ results: [{ id: "old-1" }] }) },
    },
  };
  const charter = deriveCharter(assessment.items, workflow, assessment.categories);
  await assert.rejects(
    () => replaceCharterPage(client, "charter-page", ["old-1", "old-2"], charter, workflow),
    /edited outside the tool/,
  );
});
