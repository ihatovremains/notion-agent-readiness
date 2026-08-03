"use strict";

const SCORE_OPTIONS = [
  { score: 0, name: "0 — Absent", color: "red" },
  { score: 1, name: "1 — Ad hoc", color: "orange" },
  { score: 2, name: "2 — Defined", color: "yellow" },
  { score: 3, name: "3 — Operationalized", color: "green" },
];

const LEVELS = [
  { level: 0, name: "L0 — Human only", color: "gray" },
  { level: 1, name: "L1 — AI assists", color: "brown" },
  { level: 2, name: "L2 — AI drafts, human executes", color: "orange" },
  { level: 3, name: "L3 — AI acts, human approves first", color: "yellow" },
  { level: 4, name: "L4 — AI acts, human audits after", color: "blue" },
  { level: 5, name: "L5 — AI autonomous within policy", color: "green" },
];

function nonEmptyString(value, label, maxLength = 2000) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${label} must be a non-empty string.`);
  }
  const normalized = value.trim();
  if (normalized.length > maxLength) {
    throw new Error(`${label} must be ${maxLength} characters or fewer.`);
  }
  return normalized;
}

function itemScore(item) {
  return item.score ?? item.sampleScore;
}

function validateAssessment(input, { requireScores = true } = {}) {
  if (!input || !Array.isArray(input.items) || input.items.length === 0) {
    throw new Error("Assessment must contain at least one item.");
  }

  let requiredCategories = null;
  if (input.categories !== undefined) {
    if (!Array.isArray(input.categories) || input.categories.length === 0) {
      throw new Error("Assessment categories must be a non-empty array when provided.");
    }
    requiredCategories = input.categories.map((category, index) =>
      nonEmptyString(category, `Assessment category ${index + 1}`, 100),
    );
    if (new Set(requiredCategories.map((category) => category.toLowerCase())).size !== requiredCategories.length) {
      throw new Error("Assessment category names must be unique.");
    }
  }

  const ids = new Set();
  const categoriesSeen = new Set();
  for (const [index, item] of input.items.entries()) {
    const prefix = `Assessment item ${index + 1}`;
    const id = nonEmptyString(item.id, `${prefix} id`, 100);
    const category = nonEmptyString(item.category, `${prefix} category`, 100);
    nonEmptyString(item.item, `${prefix} item`, 1800);
    nonEmptyString(item.question, `${prefix} question`);

    const normalizedId = id.toLowerCase();
    if (ids.has(normalizedId)) {
      throw new Error(`Assessment item id must be unique: ${id}.`);
    }
    ids.add(normalizedId);
    categoriesSeen.add(category);

    if (requiredCategories && !requiredCategories.includes(category)) {
      throw new Error(`${prefix} (${id}) uses an undeclared category: ${category}.`);
    }

    const score = itemScore(item);
    if (requireScores && (!Number.isInteger(score) || score < 0 || score > 3)) {
      throw new Error(`${prefix} (${id}) score must be an integer from 0 to 3.`);
    }
  }

  if (requiredCategories) {
    const missingCategories = requiredCategories.filter((category) => !categoriesSeen.has(category));
    if (missingCategories.length) {
      throw new Error(`Assessment has no items for required categories: ${missingCategories.join(", ")}.`);
    }
  }

  return input;
}

function validateWorkflow(workflow) {
  if (!workflow || typeof workflow !== "object") {
    throw new Error("Workflow must be an object.");
  }
  nonEmptyString(workflow.name, "Workflow name", 200);
  nonEmptyString(workflow.description, "Workflow description");
  if (!Array.isArray(workflow.operations) || workflow.operations.length === 0) {
    throw new Error("Workflow must contain at least one operation.");
  }

  const names = new Set();
  for (const [index, operation] of workflow.operations.entries()) {
    const name = nonEmptyString(operation.name, `Workflow operation ${index + 1} name`, 1800);
    const normalizedName = name.toLowerCase();
    if (names.has(normalizedName)) {
      throw new Error(`Workflow operation name must be unique: ${name}.`);
    }
    names.add(normalizedName);

    if (!Number.isInteger(operation.targetLevel) || operation.targetLevel < 0 || operation.targetLevel > 5) {
      throw new Error(`Workflow operation "${name}" targetLevel must be an integer from 0 to 5.`);
    }
  }

  return workflow;
}

function deriveCharter(items, workflow, requiredCategories) {
  validateAssessment({ items, ...(requiredCategories ? { categories: requiredCategories } : {}) });
  validateWorkflow(workflow);

  const categories = requiredCategories ?? [...new Set(items.map((item) => item.category))];
  const byCategory = categories.map((category) => {
    const categoryItems = items.filter((item) => item.category === category);
    const readiness = Math.min(...categoryItems.map(itemScore));
    return { category, readiness, itemCount: categoryItems.length };
  });

  const weakestScore = Math.min(...byCategory.map((category) => category.readiness));
  const weakestCategories = byCategory
    .filter((category) => category.readiness === weakestScore)
    .map((category) => category.category);

  // Illustrative public rule: the weakest category score (0–3) maps to L2–L5.
  // This is intentionally deterministic and conservative, not a claim that the
  // sample assessment is a validated production risk model.
  const ceiling = Math.min(weakestScore + 2, 5);
  const withinCeiling = workflow.operations.filter((operation) => operation.targetLevel <= ceiling);
  const aboveCeiling = workflow.operations.filter((operation) => operation.targetLevel > ceiling);
  const followUps = items.filter((item) => itemScore(item) <= 1);

  return {
    byCategory,
    weakestScore,
    weakestCategories,
    ceiling,
    withinCeiling,
    aboveCeiling,
    followUps,
  };
}

function scoreOption(score) {
  const option = SCORE_OPTIONS.find((candidate) => candidate.score === score);
  if (!option) {
    throw new Error(`Unknown assessment score: ${score}.`);
  }
  return option;
}

function scoreFromSelectName(name) {
  if (typeof name !== "string") return null;
  const match = name.match(/^([0-3])(?:\s|—|-)/u);
  return match ? Number(match[1]) : null;
}

function levelName(level) {
  const definition = LEVELS[level];
  if (!definition) {
    throw new Error(`Unknown autonomy level: ${level}.`);
  }
  return definition.name;
}

module.exports = {
  LEVELS,
  SCORE_OPTIONS,
  deriveCharter,
  itemScore,
  levelName,
  scoreFromSelectName,
  scoreOption,
  validateAssessment,
  validateWorkflow,
};
