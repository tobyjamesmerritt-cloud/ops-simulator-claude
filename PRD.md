# Ops Simulator — Engineering Requirements

Version 2.0 · 2026-11-09 · Supersedes the Godot-era PRD (v1, archived in git history).

Product scope, audience and roadmap live in Confluence (space SIM). This document
covers what engineers need to build the prototype correctly. Where the two disagree,
raise it with the Product Owner.

## 1. Prototype goal (target 2026-12-31)
Answer, credibly and in plain language:
- How many people do I need tomorrow, and by hour?
- What happens to my backlog and customers if I lose a person?
- What does realistic shrinkage do to my staffing?

## 2. Domain model
| Concept | Meaning |
|---|---|
| Persona | An actor. **Demand** Personas create work (clients, third parties). **Capacity** Personas do work (employees, later automation). One visual concept, two engine roles. |
| Connector | A channel carrying work between Personas (phone, email, web form) with a share of demand. |
| Work type | A unit of work with handle time, quality outcomes and routing. |
| Work step | Where a capacity Persona performs a work type. Holds an implicit queue. |
| Queue order | Oldest first (default), Rework first, By priority. |
| Routing | Percent split (channel mix; IGO / NIGO / escalate, must total 100%), By work type, To least busy. |
| Staffing mode | **Generic** — headcount with speed and quality variability. **Detailed** — named people with calendars. Same engine. |
| Shift template | Named shift (e.g. 09:00–17:00) with a headcount per shift. |
| Shrinkage | Paid time not available for work. Planned (vacation, training, meetings, breaks) and unplanned (sickness). Built from components; never zero by default. |
| Calendar | Real dates. World clock runs 24/7; each Persona has its own working calendar. |
| Case | A work item with a lifecycle: stages, touch time, external waits that use no staff, diary follow-ups. |

## 3. Simulation engine (src/simulation)
- Discrete-event simulation: a future-event list processes events in time order.
- Seeded pseudo-random generator; runs are reproducible.
- Arrivals: daily volume × hourly profile (presets plus custom), randomised (Poisson process by default).
- Handle times: entered in plain language ("usually 10, easy 5, hard 30") and mapped to a right-skewed distribution (log-normal or triangular).
- Quality: a NIGO rate per step generates rework; rework may be prioritised.
- Two work patterns: transactional (minutes, single touch) and case lifecycle (days to months).
- Starting state: an initial open inventory, by stage and age.
- Overload rule: a step is flagged overloaded when its backlog reaches N × its daily intake (default N = 10, configurable).
- Replications: default 30; results are reported as ranges (e.g. P10 / P50 / P90).
- Staffing recommendation: search the minimum staff per hour that meets a target (prototype: simple search; may report "short by about N at hour H").
- Performance target: one simulated year of a 50-person shop × 30 replications in under 10 seconds on a mid-range laptop. Run the engine in a Web Worker so the UI stays responsive.
- Event log: a compact in-memory structure per run, summarised into metrics. The full log is optional (debug or export). No disk writes; browsers do not allow them.

## 4. Results — three views from one event log
| View | Prototype metrics (minimum) |
|---|---|
| Customer | End-to-end time per named journey vs target; % within target; worst 10% |
| Employee | Utilisation by team and hour; overload hours; effective vs rostered headcount (shrinkage) |
| Business | End-of-period backlog or inventory with ageing; throughput; staff needed vs actual by hour |

Headline answer above the charts, e.g. "Add 2 people 10:00–14:00: within target 62% → 91%; utilisation 97% → 84%."

## 5. Data model
- Workflow JSON with a `schemaVersion` field. The prototype schema is finalised in SIM-16 and documented in `docs/schema.md`.
- Validation on load: types, required fields, routing totals, connection validity.
- Scenario save and load to a local file; CSV and JSON export of results.

## 6. AI Model Builder (SIM-12)
- Bring-your-own-key (Gemini first) behind a provider adapter; direct browser calls; no server.
- Flow: text interview → draft workflow JSON → assumption review screen (every AI-supplied value visible and editable) → load.
- The simulator works fully without AI. Show a notice to use demo or synthetic data only.

## 7. Quality bar
- Validation suite (SIM-17): M/M/1 and M/M/c wait and utilisation within tolerance; Little's Law; conservation (arrived = waiting + in service + completed); determinism per seed; calendar edge cases.
- CI (SIM-15): typecheck, lint, test and build on every PR.

## 8. Out of prototype scope
Named skills and pools, multi-site, holidays beyond basic calendar, scenario branching, forecasting, actual-data import, accuracy tracking, initiatives, workforce lifecycle, budgeting, cloud and multi-user, mobile, isometric mode. See Jira labels post-prototype, v2 and future.
