# Ops Simulator — Claude Code Reference
# Auto-read every session. Keep this current.

## Product
Visual digital twin of an operations shop (claims first). Users build their shop
(Personas + Connectors), run it, and get an answer: "how many people do I need?"
Tagline: Balance your customers, your people and your business.

Source of truth for product scope: Confluence space SIM
- Product Brief:      https://tobyjamesmerritt.atlassian.net/wiki/spaces/SIM/pages/66037
- Vision & Roadmap:   https://tobyjamesmerritt.atlassian.net/wiki/spaces/SIM/pages/66100
- Market Research:    https://tobyjamesmerritt.atlassian.net/wiki/spaces/SIM/pages/66054
Engineering requirements: PRD.md (this repo).

## Team
- Toby Merritt — Product Owner and tester
- Claude — PM and developer (Jira user "Claude")

## Stack
TypeScript + React 18 + React Flow v12 + Vite + Zustand + Vitest. Browser only.
No server for the prototype. Desktop wrapper (Tauri) and cloud: deferred.

## Current Work
Prototype target: 2026-12-31. Jira project SIM.
See Jira for the active task; update this line when the focus changes.
Focus: engine slices and Run button merged to main (Dec 13). Next: per Jira priority; SIM-17 validation ongoing.

## Hard Constraints — DO NOT VIOLATE
1. src/simulation/ is pure TypeScript: zero UI, React, DOM or browser-storage imports.
2. Engine is discrete-event with a seeded RNG. Same seed + same model = identical results.
3. Results come from multiple replications and are reported as ranges, never a single run.
4. Every engine change passes the validation suite (SIM-17) before merge.
5. Routing splits from a step (e.g. IGO + NIGO + escalate) must total exactly 100%. Enforce in UI and validate on load.
6. Connections are typed and validated before they are accepted.
7. Shrinkage is never zero by default.
8. The workflow JSON schema is versioned. Breaking changes bump the version and ship a migration.
9. AI (SIM-12) only builds or explains models; it never calculates results. AI output is validated against the schema before loading.
10. Never store AI API keys anywhere but browser local storage; never log them.
11. Jira issue types: Epic and Task only (no Story).
12. Cross-platform paths only.
13. The engine is generic. src/simulation/ holds no logic, defaults or identifiers specific to claims (or any one industry). Claims is the example: its steps, percentages and times live in scenario data and templates (tests/fixtures, later the workflow JSON), never in engine code. New behaviour goes in as a configurable building block.
14. Model behaviour as distribution curves. Anywhere the engine takes a time or a rate, the user can pick a ready-made curve or define their own (curve library, SIM-41). Curves are scenario data, validated on load, and sampled from the seeded RNG.

## DO NOT
- Add product features not in the Product Brief, Roadmap or a Jira task without asking the PO.
- Ship placeholder logic that silently does nothing.
- Hard-code real people's names or real company data; use synthetic data.
- Start post-prototype epics (labels: post-prototype, v2, future) before the prototype ships.

## Naming Conventions
Files: kebab-case.ts / kebab-case.tsx (React components may use PascalCase.tsx)
Types/interfaces/classes: PascalCase · functions/variables: camelCase · constants: UPPER_SNAKE_CASE
Tests: *.test.ts
Engine term for a unit of work: "work item" (WorkItem). Claims is only a scenario label.

## Workflow
- Branch per Jira task: sim-<n>-short-name. PR title starts with the key (e.g. "SIM-16: ...").
- One commit per working change; squash-merge to main.
- The PO reviews demos at sprint end (a demo script every Friday), not every PR.
- Keep Jira status current; record decisions in Confluence.

## Merge Policy (PO decision, 2026-12-13)
Claude may squash-merge its own PR to main without asking when ALL of these hold:
1. `npm run check` passes locally and CI is green on the PR's current head.
2. The PR is small, does one thing, and belongs to a Jira task in prototype scope.
3. If it touches src/simulation/: the queueing validation tests stay green, and a separate
   reviewer agent that has not seen the work reviews the diff first. Fix every real
   finding before merging; note the review in the PR.
4. It does not contain anything from the "PO decides" list below.

PO decides (open the PR, ask in the PR and the Jira comment, do not merge):
- Features or behaviour not in the Product Brief, Roadmap or a Jira task.
- Product behaviour the PO has not settled (record the question; a clearly safe,
  reversible default may merge if it is listed as an open question in the daily push).
- Breaking workflow-schema changes, changes to the Hard Constraints, or to this policy.
- Anything irreversible: deleting branches or data, repo or Jira settings, new paid services.

Working rules:
- Merge as you go. Do not stack PRs on unmerged PRs.
- If the PO objects to a merged change, revert it the same session.
- After each session: one push notification (what merged, what is next, questions for the PO).

## Repository
GitHub: tobyjamesmerritt-cloud/ops-simulator-claude
PO local path: C:\Projects\ops-simulator-claude (outside OneDrive — intentional)

## Commands
npm install · npm run dev · npm run build · npm run test · npm run typecheck · npm run lint
npm run check = typecheck + lint + test + build (the same steps CI runs on every PR; run it before pushing).
CI: .github/workflows/ci.yml (SIM-15). The lint config enforces hard constraint 1 for src/simulation/.
