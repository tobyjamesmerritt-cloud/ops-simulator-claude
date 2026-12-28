# Project file format, version 2

One file holds one project: an operation, its teams, its work types, how it runs today and any
future states (REQ-064). It is JSON text, saved as `<project name>.project.json`. The code is in
`src/project/`. A complete example is `examples/reference-auto-pd.project.json`.
`examples/simple.project.json` is the small one the app offers while the map is empty; its numbers are illustrative.

## Top level

| Field | Type | Meaning |
|---|---|---|
| `format` | `"ops-simulator-project"` | Marks the file as ours. |
| `schemaVersion` | `2` | Version of this format. |
| `name` | text | Project name, also used as the file name. |
| `teams` | list | See below. May be empty. |
| `workTypes` | list | See below. May be empty. |
| `currentState` | object | The map as the operation runs today. |
| `futureStates` | list | What-ifs beside the current state. May be empty. |
| `settings` | object | Run settings, shared by every state so that comparisons are like for like. |

Every entry in a list has an `id` that is unique in that list. Names can repeat and change; ids do not.

## Teams
| Field | Type | Meaning |
|---|---|---|
| `id`, `name` | text | |
| `headcount` | number | People on the team. No person names are stored (REQ-012). |
| `shrinkagePercent` | number | Paid time not available for work. |
| `shifts` | list | When the team is on duty: `days` (`"mon"` to `"sun"`, the day the shift starts), `start` and `end` (`"HH:MM"`). An `end` before the `start` runs past midnight; `"24:00"` is the end of the day. |

## Work types
| Field | Type | Meaning |
|---|---|---|
| `id`, `name` | text | |
| `sharePercent` | number | Share of volume. All work types together total exactly 100. |
| `touches` | number | Times someone works on it, on average. |
| `touchTime` | curve | Hands-on minutes for the whole piece of work. |

## Current state
- `nodes`: the boxes. Each has `id`, `type`, `position` (`x`, `y`), `label` and `params`.
  The types are `input`, `processor` (a step), `junction` and `endpoint`.
- `connections`: the arrows. Each has `id`, `fromNode`, `fromPort`, `toNode` and `toPort`.

| Type | Leaves by | Arrives by | Main `params` |
|---|---|---|---|
| `input` | `claims` | | `demandRate`, `demandUnit` (`"hour"` or `"day"`) |
| `processor` | `igo`, `nigo`, `escalate` | `claims` | `staffCount`, `handleTimeCurve` (minutes) or `meanHandleTime` with `handleTimeDist`, and `igoRate`, `nigoRate`, `escalationRate`, which total exactly 1 |
| `junction` | `merged` | `flowA`, `flowB` | |
| `endpoint` | | `claims` | |

### Missing documents (optional, on a `processor`)
`missingDocuments`, when present, sends part of the step's finished work to wait for the customer (SIM-32).
Absent means off. A new optional field, so not a breaking change.

| Field | Meaning |
|---|---|
| `sharePercent` | Percent of all finished work that is missing documents, 0 to under 100. Taken first; the rest keeps the `igoRate` / `nigoRate` / `escalationRate` split. |
| `replyTimeCurve` | Curve, in **days**: how long the customer takes to reply to a request or a chase. |
| `replyPercent` | Chance (%) of a reply within each wait. |
| `chases` | Chases at most after the first request (whole number). The work waits `chases + 1` times. |
| `chaseTimeCurve` | Curve, in minutes: hands-on time of one chase, done by the step's people. |
| `unansweredTo` | Node id of a step or end point for work that never gets a reply. `""` means where the step's in-good-order work goes. |

Work that gets a reply comes back to the same step as rework.

## Future states
Each has an `id`, a `name` and `changes`: a list of differences from the current state, each with a
`kind`. It is not a copy of the map, so correcting a number in the current state carries through to
every future state that did not change it. SIM-81 defines the kinds of change.

## Settings
`granularity` (`"minute"`, `"hour"` or `"day"`) and `runDuration` give the run length: 30 with `"day"` is
30 days. `shrinkagePercent` applies to every step until steps use teams (10 when missing). `speed` is not used.

## Curves
`{ "type": …, … }` with one of these types. Numbers are 0 or more.

| `type` | Fields |
|---|---|
| `constant` | `value` |
| `uniform` | `min`, `max` |
| `exponential` | `mean` |
| `triangular` | `min`, `mode`, `max` |
| `lognormal` | `mean`, `cv` (spread relative to the mean) |
| `histogram` | `bins`: a list of `from`, `to` and `share`; shares total exactly 100 |

## What a run uses today
A run uses `currentState` and `settings` only. Teams (SIM-53), work types (SIM-54) and future states
(SIM-81) have a place in the file but no screen yet. The app says so when it opens a file with teams or work types.

## Opening a file
1. **Read.** Text that is not JSON, or JSON that is not a project, is refused.
2. **Migrate.** An older version is brought up to date, one version at a time. A newer version is refused.
3. **Check the shape.** Missing parts, text where a number belongs, repeated ids, and connections to
   boxes or ports that do not exist are refused. The message names the place, counting from 1:
   `teams[2] needs headcount as a number`. The project already on screen stays.
4. **List what is unfinished.** An empty box or a split that totals 90% does not stop a file from
   opening, because people save half-done work. The app lists these after opening, and Run stays
   blocked until the map and settings are fixed.

An empty number box is saved as `null` and comes back empty.

## Changing this format
- A new optional field is not a breaking change. Fields the app does not know are kept when it saves.
- Anything else is breaking: raise `PROJECT_SCHEMA_VERSION`, add a step to `MIGRATIONS`, keep a file of
  the old version in `tests/fixtures/` with a test that opens it, and update this page. The PO merges it.

## History
| Version | What changed |
|---|---|
| 1.0 | `version`, `nodes`, `connections` and `settings` at the top level. |
| 2 | One file for the whole project. The map moves into `currentState`; `format`, `schemaVersion`, `name`, `teams`, `workTypes` and `futureStates` are new. A 1.0 file takes its project name from its file name. |
