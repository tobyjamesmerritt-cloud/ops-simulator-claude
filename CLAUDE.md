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
Focus: SIM-14 docs refresh → SIM-16 discrete-event engine → SIM-17 validation.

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
- The PO reviews demos at sprint end, not every PR.
- Merging needs the PO's explicit approval in chat, for every PR. Keep PRs small so a quick
  approval is safe; give each one a short summary.
- Keep Jira status current; record decisions in Confluence.

## Repository
GitHub: tobyjamesmerritt-cloud/ops-simulator-claude
PO local path: C:\Projects\ops-simulator-claude (outside OneDrive — intentional)

## Commands
npm install · npm run dev · npm run build · npm run test · npm run typecheck · npm run lint
npm run check = typecheck + lint + test + build (the same steps CI runs on every PR; run it before pushing).
CI: .github/workflows/ci.yml (SIM-15). The lint config enforces hard constraint 1 for src/simulation/.
