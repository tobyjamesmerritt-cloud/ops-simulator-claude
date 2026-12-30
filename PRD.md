# Ops Simulator — Engineering Requirements

Version 3.0 · 2026-12-28 · Matches Requirements v1.0 (agreed 2026-12-20, updated 2026-12-28).
Supersedes version 2.0, which described the dropped December 31, 2026 prototype.

What the product must do, and how each requirement is accepted, lives in Confluence:
[Requirements (main)](https://tobyjamesmerritt.atlassian.net/wiki/spaces/SIM/pages/4882456).
This document covers what engineers need to build it correctly. If the two disagree,
Requirements (main) wins; raise it with the Product Owner. Words are defined in the
[Glossary](https://tobyjamesmerritt.atlassian.net/wiki/spaces/SIM/pages/4784146).

## 1. Target: the May 2027 demo
First live demo to other professionals, Auto claims only (REQ-028, REQ-051). One project must answer:
- What does a process change do to the customer, the employee and the business? (priority, REQ-001)
- How many people does each team need to hit its target?

The demo uses [Reference Scenario v1.0](https://tobyjamesmerritt.atlassian.net/wiki/spaces/SIM/pages/5373955).
Its hand check says roughly what the simulator should show. A result far from it means something is wrong.

## 2. Domain model
| Concept | Meaning | In the code today |
|---|---|---|
| Project | One saved file: one operation, its current state and its future states. | `Project` in `src/project/`; file format in `docs/schema.md` |
| Map | The value stream map. Level 1 shows stages, Level 2 shows steps. | One level: `nodes` and `connections` |
| Current state / future state | The operation today / the current state with changes applied. | Both have a place in the file; no screen for future states yet |
| Stage | A Level 1 box that groups steps. For viewing only; it never changes results. | Not built |
| Step | Where a team does work. Holds a queue. | Node type `processor` |
| Input, end point | Where work arrives and leaves. | Node types `input`, `endpoint` |
| Outside job | Work done by another party, with its own duration and pending reason. Uses none of our staff. | External waits in the engine; not on the map |
| Work type | A kind of work with its own times and routes. | Work types screen; runs use the mix (an input can have its own) and a time per step. Routes and outside waits per type are in the engine only |
| Team | Headcount, shift pattern and shrinkage. No named people (REQ-012). | `Team`, called a role on screen; a step without one has people of its own |
| Shrinkage | Paid time not available for work, planned and unplanned. Never zero by default. | One percentage per project; per step in the engine |
| Routing | Percent split out of a step (IGO / NIGO / escalate). Must total exactly 100%. | On each step |
| Touches, touch time, lead time | Times someone works on it, hands-on time, request to close. Reported separately (REQ-038). | Partly: see the run summary |

The engine's own word for one unit of work is "work item". It is not used on screen.

## 3. Simulation engine (src/simulation)
- Discrete-event simulation: a future-event list processes events in time order.
- Seeded pseudo-random generator. Same seed and same model give identical results.
- Generic: no claims logic, defaults or names in the engine.
- Arrivals: random (Poisson) around a volume, shaped by hour, weekday and month (REQ-046).
- Times and rates: any curve from the curve library, or the user's own.
- Quality: work that is not in good order creates rework.
- Two work patterns on one map: contact-centre work (minutes, one touch) and case work (days to months, few touches, long outside waits).
- Starting state: open work already in progress, by step and age.
- Overload rule: a step is flagged when its backlog reaches N × its daily intake (default N = 10, configurable), or when more work arrives than it can do (SIM-114). In at least half of the runs it reads as overloaded; in fewer, "at times".
- Repeats: default 30. Results are ranges (P10 / P50 / P90).
- Performance target: one simulated year of a 50-person operation × 30 repeats in under 10 seconds on a mid-range laptop. Runs use Web Workers so the screen stays responsive. See `docs/performance.md`.
- Comparisons use the same seeds for every state, so a difference comes from the change and not from luck.

## 4. Results
Every headline number is a range (REQ-039) and leads back to the inputs behind it (REQ-011).

| Lens | May 2027 measures |
|---|---|
| Customer | Lead time, quality pass rate, first-contact resolution, FNOL service level, speed of answer and abandonment |
| Employee | How busy each team is, touches and touch time, hours of each waste type |
| Business | Cost (salary, benefits, outside vendor), staff needed, open work (WIP) |

- Four waste types, measured from the simulation: Waiting, Rework, Hand-offs, Extra steps (REQ-032).
- Every wait names who it is waiting on, from a configurable list (REQ-042).
- The read-out is an in-app presentation: diagrams first, then drill-ins (REQ-030, REQ-034).

## 5. Data
- One saved file holds a whole project (REQ-064). The format is versioned; a breaking change bumps the version and ships a migration.
- Files are checked when opened. A bad file is refused with a message that says what is wrong.
- Local files only, and the app runs with the network off once loaded (REQ-061). Storage goes behind one interface, so a cloud option can be added later (REQ-062).
- A standard CSV folder is the import format for May (REQ-060).

## 6. Configurable by default
Almost every variable is configurable by the user (PO, 2026-12-28). A guess is fine as a default when it is
marked as a default and can be edited. Users enter their own values first; where one is unknown, the default
applies (case work: 1 touch, 1.5 hours of touch time, 2 weeks lead time) and a warning shows while any default
is in use (REQ-065).

## 7. Quality bar
- Validation suite, green on every merge (REQ-080): queueing theory, Little's Law, conservation (arrived = waiting + in service + completed), same seed gives same result, calendar edge cases. See `docs/validation.md`.
- CI on every pull request: typecheck, lint, test and build.
- The PO signs off that the current state looks like a real claims operation before anyone else sees it (REQ-081).

## 8. Not in the May 2027 demo
Requirements (main) gives a release for every requirement. The main ones to leave alone for now:
- Later 2027: suggested fixes, year horizon, configurable display names, onboarding tips, history list and restore, overhead and licence costs, FNOL overflow to the vendor, stand-alone contact centres.
- Backlog: AI interview, PowerPoint export, animation, customer sentiment, cloud, HR module, litigation, other claim types, BigQuery and Excel.
