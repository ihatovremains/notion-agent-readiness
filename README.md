# notion-agent-readiness

**An explainable, Notion-native prototype for turning AI-agent readiness scores into a reviewable Workflow Charter.**

> Status: public-demo prototype. It is designed for conversation and testing, not production authorization, compliance certification, or automated risk approval.

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="assets/notion-opening-still.webp">
  <img src="assets/notion-opening.gif" alt="In the fictional invoice workflow, escalation and decision review scores of 1/1 and 2/1 give a draft ceiling of L3. At 2/2 it rises to L4. The prototype grants no permissions." width="520">
</picture>

When could an agent post an invoice entry under ¥100,000 before a person reviews it? In this demo, raising the escalation score alone kept prior approval in the draft. Only when the decision-review score rose too did the draft propose an audit after posting. The team still decides whether the evidence supports that change.

[Invoice demo](assets/demo.gif) · [Decision model](#decision-model) · [Scoring code](src/model.js)

## One example: invoice processing

- **Input.** A team records 12 self-assessed control scores (0–3) in Notion for a fictional invoice workflow.
- **Rule.** Escalation and decision review each score 1, so local code caps the draft at L3: “AI acts after human approval.”
- **Output.** The Workflow Charter is a review draft listing operations within that limit, operations above it, and controls to improve.
- **Change.** Raising both scores to 2 brings the two L4 operations within the limit: posting entries under ¥100,000 and replying to vendors, with human audit afterward.
- **Still limited.** Raising only one score leaves L3; entries of ¥100,000 or more remain outside the limit at their proposed L5 mode.
- **Human decision.** People review the scores, evidence notes, and Charter; this prototype neither grants real permissions nor executes invoice operations.

*A person chooses the fictional scores. The agent records them through Notion MCP, and local code regenerates the draft on the same Charter page. A person decides whether the evidence supports using that draft. The prototype does not verify the scores, enforce a review, or grant permissions.*

## Why

An enterprise agent needs more than a capable model. Teams still have to make its responsibility boundary explicit: what operating mode is proposed, which controls are weak, where a human remains in the loop, and what must be auditable.

This project keeps those concerns separate and reviewable:

```mermaid
flowchart LR
  A["Scores<br/>in a Notion data source"] --> B["Deterministic<br/>weakest-link rule"]
  F["Evidence notes<br/>for human review"] -. context .-> D
  B --> C["Draft ceiling<br/>L2–L5 in this demo"]
  C --> D["Human-readable<br/>Workflow Charter"]
  D --> E["Control follow-ups"]
  E --> A
```

Scores are editable data. The derivation is deterministic code. The output is a page a non-engineer can challenge. That separation—not the sample scoring formula—is the main design idea.

## What it creates

`npm run provision` creates two artifacts under a sandbox Notion page:

1. **Readiness Assessment** — 12 illustrative items across six governance categories, scored 0–3, with fields for evidence and follow-up.
2. **Workflow Charter** — a generated draft containing:
   - the current autonomy ceiling and weakest categories;
   - category-level readiness;
   - operations whose proposed mode falls within the draft ceiling;
   - operations whose proposed mode is above the ceiling;
   - audit expectations; and
   - the low-scoring controls flagged for follow-up.

`npm run regenerate` then reads the current scores back from Notion and replaces only the blocks managed by this tool on the same Charter page. User-authored blocks elsewhere on the page are preserved.

## Decision model

Assessment scores use a deliberately small vocabulary:

| Score | Meaning |
|---:|---|
| 0 | Absent |
| 1 | Ad hoc |
| 2 | Defined |
| 3 | Operationalized |

The public-demo rule is:

```text
category readiness = minimum item score in that category
weakest score      = minimum category readiness
autonomy ceiling   = min(weakest score + 2, L5)
```

The draft ceiling is the highest delegation mode suggested by the current scores. Each workflow operation has a `targetLevel`: its proposed human/AI operating mode, not a risk score.

| Level | Operating mode |
|---:|---|
| L0 | Human only |
| L1 | AI assists |
| L2 | AI drafts; human executes |
| L3 | AI acts after human approval |
| L4 | AI acts; human audits afterward |
| L5 | AI operates autonomously within policy |

For operations within the draft ceiling, the Charter lists the human involvement specified by each target level. For operations above it, the Charter proposes lowering the target level or strengthening the controls. The illustrative `score + 2` mapping yields L2–L5; L0 and L1 remain useful operating modes but are not derived as ceilings by this sample rule.

### Expected sample result

The seed data has two bottlenecks: `AP-02` and `AU-02`, both scored 1. The initial ceiling is therefore **L3**. Raising both to 2 moves the ceiling to **L4**, so the two L4 demo operations fall within the draft ceiling and the L5 high-value posting stays above it. Raising only one does not change the ceiling—an intentional weakest-link behavior.

## Run locally first

Requirements: Node.js 20 or later.

```bash
npm install
npm run preview   # no token and no network access
npm test
```

`preview` prints the sample ceiling, operation split, and follow-ups without reading or changing Notion.

## Provision a Notion sandbox

1. Create a dedicated sandbox page.
2. Create an [internal Notion integration](https://www.notion.so/my-integrations) with **Read content**, **Insert content**, and **Update content** capabilities.
3. Share only the sandbox page with that integration.
4. Configure the local environment and run the provisioner:

```bash
cp .env.example .env
# Add the integration token and sandbox page URL/ID to .env
npm run provision
```

The command stores only object IDs and managed block IDs in `.notion-agent-readiness.json`. Both that state file and `.env` are ignored by Git. The state lets an interrupted initial run resume without creating another database, prevents a completed project from being provisioned twice accidentally, and records a recoverable managed-block set if cleanup is interrupted.

To derive a new draft from the scores currently in Notion:

```bash
npm run regenerate
```

Generation fails closed if an expected row is missing, duplicated, or unscored. It paginates through all top-level Charter blocks, preserves user-authored blocks, and refuses replacement if the tool-managed blocks no longer match local state. If appending succeeds but old-block cleanup fails, recovery state is saved so the same command can safely finish cleanup on retry.

## Agent-assisted demo with Notion MCP

The provisioning script uses a narrowly shared internal integration token. The agent demo uses Notion's separately authenticated, hosted MCP service. The separation is intentional.

1. Connect Codex, Claude Code, or another supported client to `https://mcp.notion.com/mcp` using Notion's [official setup guide](https://developers.notion.com/guides/mcp/get-started-with-mcp).
2. Ask the agent to update only the two fictional demo rows, for example:

   > In the “Readiness Assessment — Invoice Processing Agent (fictional example)” data source, update AP-02 and AU-02 from “1 — Ad hoc” to “2 — Defined”. Add a short Evidence note beginning “Fictional demo evidence:”. Do not change any other row or property.

3. Run `npm run regenerate` and show the same Charter page move from L3 to L4.

The agent edits scores and evidence notes; deterministic local code derives the Charter. This makes the boundary between agent action and governance logic visible in the demo.

## 30–45 second recording sequence

1. Run `npm run preview` and briefly show the initial L3 result.
2. Run `npm run provision`; reveal the Notion database and generated Charter, cropping all workspace and account identifiers.
3. Use Notion MCP to update AP-02 and AU-02.
4. Run `npm run regenerate`; show L4 and the L4 operations now within the draft ceiling on the same Charter URL.
5. End on the L5 operation still above the draft ceiling.

Never show `.env`, an integration token, private workspace names, real vendor data, or browser account chrome in a recording.

## Project structure

```text
data/                Illustrative assessment and fictional workflow
src/model.js         Validation and deterministic derivation
src/notion.js        Current Notion API payloads and read/write adapter
src/state.js         Local, ignored run state
src/cli.js           preview / provision / regenerate commands
test/                 Offline model and mocked API-contract tests
```

The implementation targets Notion API `2026-03-11` with `@notionhq/client` v5.12 or later, including the database/data-source split introduced in 2025. See Notion's [current database API](https://developers.notion.com/reference/create-database) and [API upgrade notes](https://developers.notion.com/guides/get-started/upgrade-guide-2026-03-11).

## Honest scope

- The assessment items were created independently for this public demo. They are simplified examples, not employer or client material and not a validated production framework.
- The invoice workflow, thresholds, scores, and evidence are fictional.
- Scores are user assertions; this prototype does not verify that evidence is sufficient or true.
- The generated Charter is a draft for human review. It is not a security, legal, compliance, or risk approval.
- This is a personal prototype built with AI coding agents as pair programmers. It is not affiliated with Notion or any employer.

## License

[MIT](LICENSE)
