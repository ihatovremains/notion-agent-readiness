"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const assessment = require("../data/sample-assessment.json");
const workflow = require("../data/sample-workflow.json");
const {
  deriveCharter,
  scoreFromSelectName,
  validateAssessment,
  validateWorkflow,
} = require("../src/model");

test("sample data derives an L3 weakest-link ceiling", () => {
  const charter = deriveCharter(assessment.items, workflow, assessment.categories);
  assert.equal(charter.ceiling, 3);
  assert.equal(charter.weakestScore, 1);
  assert.deepEqual(charter.weakestCategories, [
    "Approval & escalation",
    "Audit & traceability",
  ]);
  assert.equal(charter.withinCeiling.length, 3);
  assert.equal(charter.aboveCeiling.length, 3);
  assert.equal(charter.followUps.length, 2);
});

test("boundary scores map deterministically to L2 and L5", () => {
  const allZero = assessment.items.map((item) => ({ ...item, sampleScore: 0 }));
  const allThree = assessment.items.map((item) => ({ ...item, sampleScore: 3 }));
  assert.equal(deriveCharter(allZero, workflow, assessment.categories).ceiling, 2);
  assert.equal(deriveCharter(allThree, workflow, assessment.categories).ceiling, 5);
});

test("runtime score overrides the seed sampleScore", () => {
  const scored = assessment.items.map((item) => ({ ...item, score: 2 }));
  assert.equal(deriveCharter(scored, workflow, assessment.categories).ceiling, 4);
});

test("the ceiling rises only after the final weakest category improves", () => {
  const oneImproved = assessment.items.map((item) =>
    item.id === "AP-02" ? { ...item, sampleScore: 2 } : item,
  );
  const bothImproved = oneImproved.map((item) =>
    item.id === "AU-02" ? { ...item, sampleScore: 2 } : item,
  );
  assert.equal(deriveCharter(oneImproved, workflow, assessment.categories).ceiling, 3);
  assert.equal(deriveCharter(bothImproved, workflow, assessment.categories).ceiling, 4);
});

test("invalid and missing scores fail closed", () => {
  assert.throws(
    () => validateAssessment({ items: [{ ...assessment.items[0], sampleScore: null }] }),
    /score must be an integer from 0 to 3/,
  );
  assert.throws(
    () => validateAssessment({ items: [assessment.items[0], { ...assessment.items[0] }] }),
    /id must be unique/,
  );
});

test("workflow operation target levels are constrained to L0–L5", () => {
  assert.throws(
    () => validateWorkflow({ ...workflow, operations: [{ name: "Unsafe", targetLevel: 6 }] }),
    /targetLevel must be an integer from 0 to 5/,
  );
});

test("declared governance categories cannot disappear silently", () => {
  assert.throws(
    () => validateAssessment({ ...assessment, items: assessment.items.filter((item) => item.category !== assessment.categories[0]) }),
    /no items for required categories/,
  );
});

test("Notion-bound text is validated before an API call", () => {
  assert.throws(
    () => validateAssessment({ items: [{ ...assessment.items[0], question: "x".repeat(2001) }] }),
    /2000 characters or fewer/,
  );
});

test("score select names parse only the supported vocabulary", () => {
  assert.equal(scoreFromSelectName("2 — Defined"), 2);
  assert.equal(scoreFromSelectName("3 - Operationalized"), 3);
  assert.equal(scoreFromSelectName("Defined"), null);
  assert.equal(scoreFromSelectName(null), null);
});
