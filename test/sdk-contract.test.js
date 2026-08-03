"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { Client } = require("@notionhq/client");
const assessment = require("../data/sample-assessment.json");
const workflow = require("../data/sample-workflow.json");
const { createAssessmentDatabase, retrieveSingleDataSourceId } = require("../src/notion");

function createFixtureFetch() {
  const requests = [];
  const fixtureFetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    requests.push({
      method: init.method,
      url: url.pathname,
      headers,
      body: init.body ? JSON.parse(String(init.body)) : null,
    });

    if (init.method === "POST" && url.pathname === "/v1/databases") {
      return Response.json({ object: "database", id: "11111111-1111-1111-1111-111111111111" });
    }
    if (init.method === "GET" && url.pathname === "/v1/databases/11111111-1111-1111-1111-111111111111") {
      return Response.json({
        object: "database",
        id: "11111111-1111-1111-1111-111111111111",
        data_sources: [{ id: "22222222-2222-2222-2222-222222222222", name: "Readiness" }],
      });
    }
    return Response.json(
      { object: "error", code: "object_not_found", message: "fixture route missing" },
      { status: 404 },
    );
  };
  return { requests, fixtureFetch };
}

test("official SDK serializes the current database/data-source contract", async () => {
  const fixture = createFixtureFetch();
  const client = new Client({
    auth: "secret_fixture_only",
    notionVersion: "2026-03-11",
    baseUrl: "https://fixture.invalid",
    fetch: fixture.fixtureFetch,
    maxRetries: 0,
  });

  const database = await createAssessmentDatabase(
    client,
    "33333333-3333-3333-3333-333333333333",
    assessment,
    workflow,
  );
  const dataSourceId = await retrieveSingleDataSourceId(client, database.id);

  assert.equal(dataSourceId, "22222222-2222-2222-2222-222222222222");
  assert.equal(fixture.requests.length, 2);
  assert.equal(fixture.requests[0].method, "POST");
  assert.equal(fixture.requests[0].url, "/v1/databases");
  assert.equal(fixture.requests[0].headers["notion-version"], "2026-03-11");
  assert.equal(fixture.requests[0].headers.authorization, "Bearer secret_fixture_only");
  assert.ok(fixture.requests[0].body.initial_data_source.properties.Score.select);
  assert.equal(fixture.requests[0].body.properties, undefined);
  assert.equal(fixture.requests[1].url, "/v1/databases/11111111-1111-1111-1111-111111111111");
});
