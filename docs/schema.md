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
| `closedWithoutPayment` | object | Optional. See below. |
| `currentState` | object | The map as the operation runs today. |
| `futureStates` | list | What-ifs beside the current state. May be empty. |
| `settings` | object | Run settings, shared by every state so that comparisons are like for like. |

Every entry in a list has an `id` that is unique in that list. Names can repeat and change; ids do not.

## Teams
Called roles on screen. A step names its team in `teamId`; a team can do many steps, and its people count once.
| Field | Type | Meaning |
|---|---|---|
| `id`, `name` | text | |
| `headcount` | number | Everyone on the team, each counted once. When the shifts have a `headcount`, it is their total. No person names are stored (REQ-012). |
| `shrinkagePercent` | number | Paid time not available for work. |
| `shifts` | list | When the team is on duty: `days` (`"mon"` to `"sun"`, the day the shift starts), `start` and `end` (`"HH:MM"`). An `end` before the `start` runs past midnight; `"24:00"` is the end of the day. Optional `headcount`: how many of the people work this shift, for groups that start at different times. Missing means all of them. |
| `goesFirst` | list | Optional. Ids of steps whose work goes first, the most urgent first. Steps left out come after them. Missing means the oldest item goes first, whichever step it is at. A step the team does not do is ignored. |
| `split` | object | Optional. Divides the people between two kinds of work: `name` and `restName` (what they are called), `steps` (ids of the steps of the first kind) and `percent`, the share of the people on duty who do those steps. `percent` is one number for the whole week, or 7 lists, Monday first, of 24 numbers, one for each hour. Missing means everyone does every step. |

## Work types
| Field | Type | Meaning |
|---|---|---|
| `id`, `name` | text | |
| `groupId` | text | Optional. The group it is in. Missing means the first in `workTypeGroups`. |
| `sharePercent` | number | Share of volume, at every input without a `workTypeMix` of its own. All work types of a group together total exactly 100. |
| `touches` | number | Times someone works on it, on average. |
| `touchTime` | curve | Hands-on minutes for the whole piece of work. |
| `target` | object | Optional. `halfClosedDays` and `mostClosedDays` (90%): days by which the work should be closed. Kept to compare results with; a run never uses it. |

`workTypeGroups` is the optional list of groups, each with an `id` and a `name`, for example claims and calls. Missing, or
fewer than two, means all work types are one group. An input brings in one group, and a step can create work of another.

`closedWithoutPayment` is work that ends early, the same share of every work type of one group: `groupId` (optional;
missing means the first group), `sharePercent` of its volume, `touchTime` (a curve in minutes), `stepId` (the step that closes it) and `endId` (the end point it
leaves by). An empty id means the only one on the map. Until that step the work is treated like the rest.

## Parties
`parties` is the optional list of who work can wait on, each with an `id` and a `name`. Missing means us, customer,
our vendor, vendor's supplier and outside organization. The id `"us"` is always there: time in our own queues waits on it.

## Current state
- `nodes`: the boxes. Each has `id`, `type`, `position` (`x`, `y`), `label` and `params`.
  The types are `input`, `processor` (a step), `junction` and `endpoint`. A `processor` with an `inside` is a
  sub-process, see below.
- `connections`: the arrows. Each has `id`, `fromNode`, `fromPort`, `toNode` and `toPort`.
- `stages` and `lanes` (swimlanes): optional lists that divide the map, left to right and top to bottom. Each
  entry has an `id`, a `name` and `from`, where its line is (`x` for a stage, `y` for a swimlane). The first has no
  `from`, and each later one starts after the one before. They are for reading the map; a run never uses them.

| Type | Leaves by | Arrives by | Main `params` |
|---|---|---|---|
| `input` | `claims` | | `demandRate`, `demandUnit` (`"hour"`, `"day"`, `"week"` or `"month"`; a month is one twelfth of a year). Optional `volumes`, used instead of `demandRate`: `per` (`"week"` or `"month"`) and `values`, the total for each week (52, the first week of the year first) or month (12, January first), the same every year. A 53rd week is as busy as the week or month before it. Optional `arrivalShape`: `hourly` (24 numbers, midnight first) and `weekly` (7 numbers, Monday first), either or both. They are relative weights, so they never change the average volume. A missing one means evenly. Optional `workTypeMix`: this input's own share of each work type, a percentage by work type id, totalling exactly 100; a type not listed is 0. Missing means the shares in `workTypes`. Optional `groupId`: the group of work types it brings in; missing means the first |
| `processor` | `igo`, `nigo`, `escalate`, `overflow` | `claims` | `staffCount`, `handleTimeCurve` (minutes) or `meanHandleTime` with `handleTimeDist`, and `igoRate`, `nigoRate`, `escalationRate`, which total exactly 1. Optional `teamId`: the team that does this step; `staffCount` and `workingHours` are then kept but not used. Optional `workingHours`: this step's own hours, as in the settings. Optional `timeByType`: handle time by work type id, either `"touch"` (the type's `touchTime` divided by its `touches`) or a curve in minutes; a type not listed takes the step's handle time. Optional `creates`: work of other groups that finishes here ends, and new work takes its place. It has `groupId` (the group of the new work), `except` (ids of work types that end without creating anything) and `endId` (the end point those leave by; empty means the only one). Optional `newWorkLimit`, `sendOut` and `outside`, see below |
| `junction` | `merged` | `flowA`, `flowB` | |
| `endpoint` | | `claims` | |

`newWorkLimit` on a step is the most new work it takes: `perPerson`, `per` (`"day"` or `"week"`), `whenFull` and
`costPerItem` (dollars). `whenFull` is what happens to the rest: `"shareOut"` (taken anyway), `"hold"` (waits in the step
before) or `"sendOutside"` (leaves by `overflow`, the purple dot).

`sendOut` on a step sends work outside for two more reasons, also by `overflow`. `afterHours` (true or false): work that
arrives while nobody is on duty leaves at once. `longestWait` (minutes, 0 or more, optional): work still waiting to start
after this long leaves; missing means it never leaves for waiting. `byType` (optional): by work type id, its own longest
wait in minutes, or `"never"` for a type that is never sent outside, not after hours either. `costPerItem`: dollars for
each item, unless `newWorkLimit` also sends work outside, whose cost then counts for both.

A step with
`outside: true` is work done by others, such as a vendor: only its handle time counts, around the clock, and any
people, hours or limit are not used. It has these optional `params`:

- `waitingOn`: the id of the party the work waits on. Missing means `"vendor"`.
- `pendingReason`: why it waits, for the results. Missing or empty means the name of the step.
- `needsPercent`: the percentage of the work that needs the step, 0 to 100. The rest goes straight on. Missing means 100.
- `needsByType`: the same for some work types, by work type id. A type not listed takes `needsPercent`.
- `timeByType`: as on any step, but only as a curve; `"touch"` means the step's own time.
- `creates`: as on any step. A vendor that takes calls for us can create claims from them too.

### Sub-processes
A `processor` with an `inside` is a sub-process: a step with a map of its own (SIM-129). It has no `params`. `inside`
holds `nodes`, `connections` and optional `stages` and `lanes`, like `currentState`, with these differences:

- It has `processor` and `junction` boxes, exactly one `wayin` (leaves by `claims`) and any number of `wayout` boxes
  (arrive by `claims`). It has no `input` or `endpoint`, and no sub-process of its own.
- Each `wayout` has `params.port`: the dot on the outer box that its work leaves by (`igo`, `nigo`, `escalate` or
  `overflow`), each used once. The outer box has only the dots that have a `wayout`.
- Ids are unique across the main map and every `inside`.

A run replaces the box with the steps inside it. Work sent back to a step by the `nigo` way out counts as rework.
Copies of the app from before SIM-129 open the file, but show the box as a step without settings and will not run it.

## Future states
Each has an `id`, a `name` and `changes`: a list of differences from the current state, each with a
`kind`. It is not a copy of the map, so correcting a number in the current state carries through to
every future state that did not change it. SIM-81 defines the kinds of change.

## Settings
`granularity` (`"minute"`, `"hour"` or `"day"`) and `runDuration` give the run length: 30 with `"day"` is
30 days. `startDate` (`"YYYY-MM-DD"`, optional) is the first day; the Run box asks for it. `shrinkagePercent` applies to every step without a team (10 when missing).
Optional `calendar` says how weeks and months fit together: `months` is `"calendar"` (when missing), `"5-4-4"`, `"4-5-4"` or `"4-4-5"`,
and `yearStart` (1 to 12) is the month that the year of whole weeks starts in, on the Monday nearest to the 1st.
`workingHours` (`days`, `start`, `end`, as in a team's shift) is when every step works, unless the step has a team or hours of its own
(8 hours from 09:00, Monday to Friday, when missing). For around the clock, use all seven days, `"00:00"` and `"24:00"`. `speed` is not used.

## Curves
`{ "type": …, … }` with one of these types. Numbers are 0 or more.

| `type` | Fields |
|---|---|
| `constant` | `value` |
| `uniform` | `min`, `max` |
| `exponential` | `mean` |
| `triangular` | `min`, `mode`, `max` |
| `lognormal` | `mean`, `cv` (spread relative to the mean). Optional `typicalSlow`, see below |
| `histogram` | `bins`: a list of `from`, `to` and `share`; shares total exactly 100 |

`typicalSlow` (`typical`, `slow`, `unitMinutes`) is there when the user entered the curve as a typical and
a slow time, such as 12 (40) days: half take 12 days or less, and 1 in 10 take 40 days or more. The two
numbers are kept as typed, and `unitMinutes` is the length of one unit: 1 for minutes, 60 for hours, 480
for days of 8 hours. A run uses `mean` (in minutes) and `cv`, which the app works out from the pair. A
file where they disagree opens, but does not run until the times are entered again.

## What a run uses today
A run uses `currentState`, `workTypes`, `closedWithoutPayment`, `settings` and the `teams` that do steps. Future states
(SIM-81) have a place in the file but no screen yet.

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

In Chrome and Edge, Save writes back to the file that was opened. A file from an older version is the
exception: Save asks where, because saving changes its format.

## Changing this format
- A new optional field is not a breaking change. Fields the app does not know are kept when it saves.
- Anything else is breaking: raise `PROJECT_SCHEMA_VERSION`, add a step to `MIGRATIONS`, keep a file of
  the old version in `tests/fixtures/` with a test that opens it, and update this page. The PO merges it.

## History
| Version | What changed |
|---|---|
| 1.0 | `version`, `nodes`, `connections` and `settings` at the top level. |
| 2 | One file for the whole project. The map moves into `currentState`; `format`, `schemaVersion`, `name`, `teams`, `workTypes` and `futureStates` are new. A 1.0 file takes its project name from its file name. |
