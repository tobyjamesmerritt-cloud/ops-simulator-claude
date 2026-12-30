# Ops Simulator — Claude Code Reference
# Auto-read every session. Keep this current.

## Product
Visual digital twin of an operation (Auto claims first). An expert (workforce planner or
ops analyst) maps how the operation runs today, simulates it, and compares changes.
Tagline: Balance your customers, your people and your business.

Two questions, answered on one model (REQ-001). The first has priority:
1. Continuous improvement: what does a process change, such as removing a hand-off, do to
   the customer (quality), the employee (efficiency) and the business (cost)?
2. Capacity: will the operation keep up with demand, and what change fixes it?

Where Lean and workforce-management practice conflict, Lean wins; log each conflict in the
Decision Log (REQ-003).

Source of truth: Confluence space SIM
- Requirements (main):     https://tobyjamesmerritt.atlassian.net/wiki/spaces/SIM/pages/4882456
- Reference Scenario v1.0: https://tobyjamesmerritt.atlassian.net/wiki/spaces/SIM/pages/5373955
- Glossary:                https://tobyjamesmerritt.atlassian.net/wiki/spaces/SIM/pages/4784146
- Decision Log:            https://tobyjamesmerritt.atlassian.net/wiki/spaces/SIM/pages/3964931
Engineering requirements: PRD.md (this repo).
The Product Brief and Vision & Roadmap pages are archived. Do not take scope from them.

## Team
- Toby Merritt — Product Owner and tester
- Claude — PM and developer (Jira user "Claude")

## Stack
TypeScript + React 18 + React Flow v12 + Vite + Zustand + Vitest. Browser only.
No server; the app runs offline once loaded (REQ-061). Desktop wrapper (Tauri) and cloud: deferred.

## Current Work
Target: first live demo to other professionals in May 2027, Auto claims only (REQ-051).
Then working software by the end of 2027 (REQ-050).
Tasks: Jira project SIM, label may-2027. Each task names the REQ it implements, and its due
date is the Friday demo it belongs to. "Blocks" links give the order. Jira says what is active.

## Hard Constraints — DO NOT VIOLATE
1. src/simulation/ is pure TypeScript: zero UI, React, DOM or browser-storage imports.
2. Engine is discrete-event with a seeded RNG. Same seed + same model = identical results.
3. Results come from multiple replications and are reported as ranges, never a single run.
4. Every engine change passes the validation suite (SIM-17) before merge.
5. Routing splits from a step (e.g. IGO + NIGO + escalate) must total exactly 100%. Enforce in UI and validate on load.
6. Connections are typed and validated before they are accepted.
7. Shrinkage is never zero by default.
8. The saved file format is versioned. Breaking changes bump the version and ship a migration.
9. AI (REQ-027, backlog V2) only builds or explains models; it never calculates results. AI output is validated against the schema before loading.
10. Never store AI API keys anywhere but browser local storage; never log them.
11. Jira issue types: Epic and Task only (no Story).
12. Cross-platform paths only.
13. The engine is generic. src/simulation/ holds no logic, defaults or identifiers specific to claims (or any one industry). Claims is the example: its steps, percentages and times live in project data and templates (tests/fixtures, examples/), never in engine code. New behaviour goes in as a configurable building block.
14. Model behaviour as distribution curves. Anywhere the engine takes a time or a rate, the user can pick a ready-made curve or define their own (curve library, SIM-41). Curves are project data, validated on load, and sampled from the seeded RNG.
15. Almost every variable is configurable by the user (PO, 2026-12-28). Do not ask the PO value by
    value. A guess is fine as a default when it is marked as a default and can be edited (REQ-065).
    Defaults are data, not numbers buried in code.

## DO NOT
- Add product features not in Requirements (main) or a Jira task without asking the PO.
- Ship placeholder logic that silently does nothing.
- Hard-code real people's names or real company data; use synthetic data.
- Start work marked Later 2027 or Backlog in Requirements (main) before the May 2027 demo, unless the PO pulls it forward.

## Naming Conventions
Files: kebab-case.ts / kebab-case.tsx (React components may use PascalCase.tsx)
Types/interfaces/classes: PascalCase · functions/variables: camelCase · constants: UPPER_SNAKE_CASE
Tests: *.test.ts
Engine term for a unit of work: "work item" (WorkItem). Claims is only a label in project data.
Words on screen come from the Glossary: Project, Map, Current state, Future state, Change, Stage,
Step, Sub-process, Work type, Team, Run, Touch time, Touches, Lead time, Cycle time, Pending (WIP), Read-out.
Retired on screen: Persona, Connector, node, work item, Baseline, Scenario. Code keeps its
existing names (for example WorkflowNode) until a task changes them.

## Workflow
- Branch per Jira task: sim-<n>-short-name. PR title starts with the key (e.g. "SIM-16: ...").
- One commit per working change; squash-merge to main.
- Weekly sprints that end on Friday with an async demo: a short script plus screenshots, about
  15 minutes to review (REQ-052). Each quarter also has a live milestone demo.
- The PO reviews the Friday demo, not every PR.
- Tests name the REQ they check where there is one.
- Keep Jira status current; record PO decisions in the Decision Log.

## Merge Policy (PO decision, 2026-12-13)
Claude may squash-merge its own PR to main without asking when ALL of these hold:
1. `npm run check` passes locally and CI is green on the PR's current head.
2. The PR is small, does one thing, and belongs to a Jira task in the current release (label may-2027).
3. If it touches src/simulation/: the queueing validation tests stay green, and a separate
   reviewer agent that has not seen the work reviews the diff first. Fix every real
   finding before merging; note the review in the PR.
4. It does not contain anything from the "PO decides" list below.

PO decides (open the PR, ask in the PR and the Jira comment, do not merge):
- Features or behaviour not in Requirements (main) or a Jira task.
- Product behaviour the PO has not settled (record the question; a clearly safe,
  reversible default may merge if it is listed as an open question in the session's push notification).
- Breaking changes to the saved file format, changes to the Hard Constraints, or to this policy.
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
