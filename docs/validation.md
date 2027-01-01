# Engine validation suite (SIM-17)

Every engine change must keep these tests green (CLAUDE.md, hard constraint 4).
They check the discrete-event engine against queueing theory and basic accounting,
so a wrong answer shows up as a failing test, not as a wrong staffing number.

Run everything: `npm run test`. Run only the validation files:
`npx vitest run tests/des-validation tests/des-network tests/des-calendar`.

## Tolerance rule

Simulated results are means over 30 replications (seeds 1–30). A check passes when
the simulated mean is within **3 × the 95% confidence half-width, or 5%** of the
theory value, whichever is larger. Runs are seeded, so a passing test always passes.
New tests were also checked on other base seeds (1, 1001, 5001); all stayed well
inside the tolerance (worst case 39% of it).

## What is covered

| SIM-17 requirement | Check | File |
|---|---|---|
| M/M/1 wait, time in system, utilisation | 80% busy, 30 runs | `des-validation.test.ts` |
| M/M/c (Erlang C) wait and utilisation | M/M/3 at 83%; textbook Erlang C value | `des-validation.test.ts` |
| M/M/c at shop scale | M/M/50 at 92% busy, 10-minute handle time | `des-validation-general.test.ts` |
| Skewed and fixed handle times (M/G/1) | Fixed (M/D/1), log-normal cv 0.6 and 1.2, triangular 5/8/30, against Pollaczek–Khinchine; more variable handle times give longer waits | `des-validation-general.test.ts` |
| Network engine with non-exponential handle times | One step, fixed and log-normal handle times, against M/G/1 | `des-validation-general.test.ts` |
| Multi-step networks | Tandem M/M/1 → M/M/2, 70/30 split, 40% rework feedback (Jackson theory) | `des-network.test.ts` |
| External waits (e.g. waiting for documents) | Jackson theory plus the delay | `des-external-wait.test.ts` |
| Little's Law | Station L = λW; queue only Lq = λWq per run; rework network; items waiting outside | `des-validation.test.ts`, `des-validation-general.test.ts`, `des-network.test.ts`, `des-external-wait.test.ts` |
| Conservation (arrived = waiting + in service + completed) | Station; network; external waits; shift cut-off; every day of the timeline | most `des-*` files |
| Determinism per seed | Station; network; external waits; cut-off; timeline; replications | most `des-*` files |
| Queue order does not change mean waits | Oldest-first vs first come first served in tandem M/M/3 → M/M/1 | `des-external-wait.test.ts` |
| Calendar edge cases | Overnight shifts across midnight and the week boundary; weekend with no staff; start on a Saturday; 24/7 roster equals fixed staffing; three 8-hour shifts match M/M/c | `des-calendar.test.ts` |
| Work types (SIM-52) | Two types on one step against M/G/1 for the mixed handle times; types with their own routes against Jackson theory | `des-validation-work-types.test.ts` |
| Work types change nothing until they differ | One type, or several that all use the shared values, give results identical to none; conservation per type at every step | `des-work-types.test.ts` |
| Work that turns into other work (SIM-136) | Items that end and create a new one, against Jackson theory; one ends for each one created, by type, with every building block on; identical to one item when the new type behaves like the old | `des-turns-into.test.ts` |
| Shared teams (SIM-53, SIM-38) | Two steps that share a team, against M/M/c for the pooled work, against M/G/1 for mixed handle times, and with one step first against Cobham's formula for priorities | `des-validation-teams.test.ts` |
| A split team (SIM-118) | A constant split, against M/M/c for each side, and identical to two teams of those sizes | `des-validation-teams.test.ts`, `des-team-split.test.ts` |
| A team that does one step changes nothing | Results identical to that step with its own workers, with shifts, cut-off, shrinkage and every other building block on | `des-teams.test.ts` |
| Waiting by party (SIM-56) | Touch time plus waiting by party adds up to the end-to-end time, with every building block on; M/M/1 wait next to an outside delay | `des-time-split.test.ts`, `des-combined-invariants.test.ts` |
| Work that leaves a queue after waiting too long (SIM-137) | Random patience against Erlang A, no patience against Erlang B, for a step's own workers and for a shared team | `des-validation-send-away.test.ts` |
| Work sent away outside opening hours (SIM-65) | Exact cases on the minute; the share outside the reference hours (7.6%) against the hand calculation; conservation per type and with every building block on | `des-send-away.test.ts`, `des-combined-invariants.test.ts` |
| Changes partway through a run (SIM-146) | After people, handle time and volume change: Erlang C. Every day before the change is identical to the run without it; changing to the same values changes nothing; conservation; limits open on the day of the change | `des-changes.test.ts` |
| Shift end | Cut-off boundary, hand-on to the first free worker, no work lost | `des-shift-cutoff.test.ts` |

## Known gaps (next)

- **M/G/c** (several workers, skewed handle times) has no exact formula. An
  approximation (Allen–Cunneen) could be checked with a wider tolerance.
- **Time-varying arrivals** (SIM-43, PR #12) and **shrinkage** (PR #13) bring their
  own checks; they join this table when those PRs merge.
- No test yet checks that the reported 95% range covers the true value about 95% of
  the time (coverage). It needs many more runs, so it may belong in a slower nightly job.
