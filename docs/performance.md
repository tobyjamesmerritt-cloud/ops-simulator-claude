# Engine performance budget

PRD §3: **one simulated year of a 50-person shop × 30 replications in under 10 seconds**
on a mid-range laptop. Checked by `tests/des-performance.test.ts`.

## Two levels

| Check | When it runs | Fails when |
|---|---|---|
| Guard | Every `npm run test` (and CI) | One replication of a year takes more than 1 s (3× its 333 ms share of the budget). Catches big slow-downs on any machine without flaking. |
| PRD budget | Opt-in: `SIM_PERF=1` | 30 replications of a year take 10 s or more, for the 24/7 shop, a rostered shop and a run with a daily timeline. |

Run the PRD budget on the laptop the prototype is judged on:

```
# macOS / Linux
SIM_PERF=1 npx vitest run tests/des-performance.test.ts
# Windows PowerShell
$env:SIM_PERF="1"; npx vitest run tests/des-performance.test.ts; Remove-Item Env:SIM_PERF
```

Each case prints a line like `[perf] 24/7 shop: 7.40 s for 30 runs (247 ms each, 74% of budget)`.

## Test shop

Synthetic Reference Auto PD (`tests/fixtures/reference-auto-pd.ts`): 80,000 work items a
year through five steps, 64 workers (50 in handling). The rostered case keeps 50 handlers
on duty at all times but as three 8-hour shifts, so shift changes and shift-end cut-offs
are included. It is a timing case, not a staffing proposal.

## Results so far

Cloud dev container, 2 vCPUs, Node 22, single thread, 2026-12-03 (main at `ede6f14`).

| Case | 30 × 1 year | Share of budget |
|---|---|---|
| 24/7 shop | 7.0–7.4 s | 70–74% |
| Rostered shop (3 shifts) | 7.0 s | 70% |
| 24/7 shop + daily timeline | 7.3–7.9 s | 73–79% |
| Case lifecycle, 8 diary touches per item (PR #21, not merged) | 24.4 s | **244%** |

A CPU profile shows no hot spot that grows with the backlog: time is spread over the
event loop, starting service and routing, i.e. cost per event. Run time grows with the
number of events, so building blocks that add events (diary touches, status contacts,
shrinkage interruptions) eat the headroom directly.

## Known risk

Today's transactional shop fits, with about 25% headroom. The case-lifecycle version of
the same shop (about 8 touches per item instead of 1) is about 2.4× over budget. Options
(PO decision, see SIM-17): spread replications over several Web Workers (one per core),
reduce cost per event in `network.ts`, or accept fewer replications or a shorter horizon
for long-tail case work.
