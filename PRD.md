# OPS Simulator — Product Requirements Document
Version 3.0 | May 2026 | Platform: TypeScript + React + React Flow

---

## 1. Purpose & Scope

The Business Operations Simulator (OPS Simulator) is a visual workflow modelling tool.
Users chain configurable role nodes on a canvas, set parameters, and run a time-stepped
simulation to observe throughput, backlog growth, and failure conditions.

**Two modes of use:**
- Analysis — can a staffing model sustain a given demand rate?
- Planning — model the effect of adding staff, changing SLAs, or introducing rework.

---

## 2. Goals & Non-Goals

### Goals
- Visual drag-and-drop workflow canvas (Visio-style)
- Configurable role nodes with realistic operational parameters
- Simulation engine with configurable time granularity and speed control
- Clear pass/fail outcomes with animated visual feedback
- Save/load workflows; export results to CSV
- Windows-first with web browser export compatibility

### Non-Goals (v1)
- Multi-user or cloud collaboration
- Real-time data ingestion from live systems
- 3D visualisation
- Policy creation workflows (v2)
- BigQuery export (future)
- Tauri desktop wrapper (deferred until v1 feature-complete)

---

## 3. User Stories

| ID    | As a...            | I want to...                                      | So that...                              |
|-------|--------------------|---------------------------------------------------|-----------------------------------------|
| US-01 | Operations Manager | Design a workflow with multiple role nodes        | I can model my team's process visually  |
| US-02 | Operations Manager | Set intake rate as claims per hour/day            | I can simulate realistic demand volumes |
| US-03 | Operations Manager | Connect nodes so output feeds next node's intake  | I can model end-to-end pipelines        |
| US-04 | Operations Manager | Configure staff count and handle time per role    | I can test staffing assumptions         |
| US-05 | Operations Manager | Set routing rates (IGO / NIGO / Escalate)         | I can model quality and rework loops    |
| US-06 | Operations Manager | Run the simulation and watch it animate           | I can see where bottlenecks emerge      |
| US-07 | Operations Manager | See a failure state when backlog is critical      | I know when a model is unsustainable    |
| US-08 | Operations Manager | Save and reload a workflow                        | I can iterate designs across sessions   |
| US-09 | Operations Manager | Export results to CSV                             | I can share findings with stakeholders  |
| US-10 | Operations Manager | Control simulation speed                          | I can observe fast or slow scenarios    |

---

## 4. Architecture

### 4.1 Application Modes
- **Build Mode** — drag, connect, configure nodes. No simulation runs.
- **Run Mode** — simulation executes. Canvas read-only. Animated backlog feedback.

### 4.2 Application Structure
- **App.tsx** — root component, owns mode switch (Build / Run)
- **Canvas.tsx** — React Flow canvas, drag-and-drop, port wiring, node instantiation
- **Inspector.tsx** — right panel, parameters for selected node, live validation
- **src/simulation/** — pure logic, zero UI imports, independently testable

### 4.3 Token / Claim Entity
Work items travel between nodes as Token objects:
- Unique ID and creation timestamp
- State: queued / processing / complete / failed

Token history is NOT held in memory. Written to append-only event log on disk.
A "Preparing simulation..." modal gates Run until buffer flush completes.

### 4.4 Event Sourcing
- All token state changes written to append-only disk log
- Log buffered pre-run; playback reads from log only
- No live computation during playback

---

## 5. Node Types

| Node Type | Description                                                              | Ports                              |
|-----------|--------------------------------------------------------------------------|------------------------------------|
| input     | Demand source. Generates tokens at configured rate.                      | Out: claims                        |
| processor | Staff role. Processes tokens. Routes to IGO, NIGO, Escalate.             | In: claims \| Out: igo, nigo, escalate |
| junction  | Merges two inbound flows into one queue.                                 | In: flowA, flowB \| Out: merged    |
| endpoint  | Terminal. Claims here are counted as completed.                          | In: claims                         |

---

## 6. Processor Node Parameters

| Field              | Type    | Default  | Description                                              |
|--------------------|---------|----------|----------------------------------------------------------|
| staffCount         | integer | 1        | Staff working this role simultaneously                   |
| ratePerStaff       | float   | 8/day    | Claims per staff per time unit                           |
| meanHandleTime     | float   | —        | Average time to process one claim                        |
| handleTimeDist     | enum    | bell     | flat (uniform) or bell (normal distribution)             |
| nigoRate           | float   | 0.10     | Proportion routed NIGO                                   |
| igoRate            | float   | 0.85     | Proportion passing straight through                      |
| escalationRate     | float   | 0.05     | Proportion escalated                                     |
| reworkMultiplier   | float   | 1.5      | Handle time multiplier for NIGO rework claims            |
| failThreshold      | float   | 10.0     | Queue / intake ratio that triggers Fail state            |

**Constraint: igoRate + nigoRate + escalationRate must equal exactly 1.0.
UI must enforce this with live validation. Block Run until satisfied.**

---

## 7. Input Node Parameters

| Field         | Description                                                     |
|---------------|-----------------------------------------------------------------|
| demandRate    | Claims per hour OR per day (user selects unit)                  |
| demandProfile | flat (constant) or variable (demand shocks — future feature)    |
| startTime     | Simulation tick at which demand begins                          |

If downstream of another node, demandRate is derived from upstream output.
Manual entry disabled in this case.

---

## 8. Simulation Engine

### 8.1 Time Model
- Discrete, tick-based
- Granularity: 1 tick = 1 minute / 1 hour / 1 day (user sets)
- Speed dial: ticks per second of real time

### 8.2 Per-Tick Loop
1. Generate tokens at Input nodes
2. Route through Processor nodes (handle time + distribution)
3. Route outputs via igo / nigo / escalate ports
4. Update queue depths
5. Evaluate fail conditions
6. Write events to log buffer
7. Update visual feedback

### 8.3 Fail Conditions
- Trigger: queue depth >= failThreshold * intake rate
- Configurable per node
- On fail: node turns red, simulation pauses, summary shown
- User can dismiss or restart

### 8.4 Pre-Run Buffer
- Full event log generated to disk before playback starts
- Modal blocks Run until flush complete
- Playback reads log only — no live computation

---

## 9. UI Layout

### 9.1 Panels
- **Top** — animated simulation view, role cards with colour-coded backlog
- **Bottom** — React Flow canvas, drag-and-drop wiring
- **Right** — Inspector, parameters, live validation

### 9.2 Backlog Colour States

| Colour       | Condition                | Meaning                             |
|--------------|--------------------------|-------------------------------------|
| Green        | queue < 2x intake        | Healthy                             |
| Yellow       | queue 2x–5x intake       | Warning — backlog building          |
| Red          | queue 5x–10x intake      | Critical — approaching fail         |
| Flashing Red | queue >= 10x intake      | FAIL — simulation halted            |

### 9.3 Controls
- Run / Pause / Reset
- Speed dial: 1x, 2x, 5x, 10x, 50x
- Granularity: minute / hour / day
- Save workflow / Load workflow
- Export to CSV (active after sim completes or pauses)

---

## 10. Data Model

### 10.1 Workflow JSON — SCHEMA IS FIXED
```json
{
  "version": "1.0",
  "nodes": [
    {
      "id": "string",
      "type": "input | processor | junction | endpoint",
      "position": { "x": 0, "y": 0 },
      "label": "string",
      "params": {}
    }
  ],
  "connections": [
    {
      "id": "string",
      "fromNode": "string",
      "fromPort": "igo | nigo | escalate | claims | merged",
      "toNode": "string",
      "toPort": "claims | flowA | flowB"
    }
  ],
  "settings": {
    "granularity": "minute | hour | day",
    "speed": 1,
    "runDuration": 100
  }
}
```

### 10.2 Event Log (JSONL, append-only)
One JSON object per line:
```json
{ "tokenId": "string", "event": "created|routed|processed|failed|completed", "nodeId": "string", "tick": 0, "timestamp": 0, "queueDepth": 0 }
```

### 10.3 CSV Export Schema
| Column           | Type    | Description                          |
|------------------|---------|--------------------------------------|
| tick             | integer | Simulation tick number               |
| node_id          | string  | Node identifier                      |
| node_type        | enum    | input/processor/junction/endpoint    |
| tokens_in        | integer | Tokens received this tick            |
| tokens_processed | integer | Tokens completed this tick           |
| tokens_pending   | integer | Queue depth at end of tick           |
| tokens_igo       | integer | Tokens routed IGO                    |
| tokens_nigo      | integer | Tokens routed NIGO                   |
| tokens_escalated | integer | Tokens escalated                     |
| fail_state       | boolean | True if node in fail state this tick |

---

## 11. Epics

| Epic                            | Description                                    | Acceptance Criteria                                                              |
|---------------------------------|------------------------------------------------|----------------------------------------------------------------------------------|
| OPS-1: Canvas & Node Foundation | Canvas, node types, drag/connect, port wiring  | All 4 node types placeable, port-typed connections, workflow JSON round-trips    |
| OPS-2: Token System & Event Log | Token entity, routing, event-sourcing log      | No tokens in RAM after flush; log is valid JSONL matching Section 10.2 schema   |
| OPS-3: Simulation Engine        | Tick loop, routing logic, fail detection       | Unit test: correct queue depths at tick N; fail fires at threshold               |
| OPS-4: Simulation UI & Visuals  | Animated role cards, backlog colour, speed dial| Colour transitions match Section 9.2; speed dial visibly changes tick rate       |
| OPS-5: Inspector, Save & Load   | Inspector panel, JSON save/load, CSV export    | Save > reload identical JSON; CSV columns match Section 10.3                     |

---

## 12. Future (Out of v1 Scope)
- Demand shocks (variable intake)
- Staff skills / competency levels
- Policy creation workflows
- BigQuery export
- Jira integration
- Multi-tenancy / cloud saves
- Tauri desktop wrapper

---

## 13. Constraints — DO NOT VIOLATE

| Constraint              | Detail                                                                         |
|-------------------------|--------------------------------------------------------------------------------|
| No in-memory tokens     | Append-only disk log only during simulation (Section 4.4)                      |
| Fixed JSON schema       | Do not alter field names or structure (Section 10.1)                           |
| Dynamic node creation   | Nodes instantiated at runtime from type config, never statically placed        |
| Typed port connections  | Validate port type compatibility before accepting a connection                 |
| Simulation purity       | src/simulation/ has zero UI imports — pure logic                               |
| Rate constraint         | igoRate + nigoRate + escalationRate === 1.0, enforced in UI                    |
| Jira issue type         | Task only — Story does not exist in this project                               |
| Cross-platform paths    | No hard-coded Windows path separators                                          |
| No Tauri yet            | Browser-first. Add Tauri only when v1 is feature-complete                      |
