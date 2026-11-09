# OPS Simulator — Claude Code Reference
# Auto-read by Claude Code every session. Keep this current.

## Project
Business Operations Simulator. Visual node-graph tool for modelling claims
operations workflows. Users place nodes on a canvas, wire them together,
configure parameters, and run a time-stepped simulation. See PRD.md for
full requirements.

## Stack
TypeScript + React 18 + React Flow v12 + Vite + Zustand
Desktop wrapper: DEFERRED — build in browser first, add Tauri when v1 is complete.

## Entry Point
npm run dev

## Current Work
Epic:   OPS-1 — Canvas & Node Foundation
Task:   Canvas, node types, drag/connect, port wiring, workflow JSON round-trips
Status: Scaffold complete — npm install + npm run dev works; 6/6 tests pass

## Hard Constraints — DO NOT VIOLATE
1. No in-memory token storage during simulation. Event log to disk only (PRD 4.4).
2. JSON workflow schema is fixed (PRD 10.1). Do not rename or add fields.
3. Nodes must be instantiated dynamically at runtime from type config.
4. Port connections must be typed and validated before being accepted.
5. Simulation engine (src/simulation/) has zero UI imports — pure logic only.
6. igoRate + nigoRate + escalationRate must equal exactly 1.0. Enforce in UI.
7. Jira issue type is Task only. Story does not exist in this project.
8. File paths must be cross-platform. No hard-coded Windows separators.

## Naming Conventions
Files:      kebab-case.ts / kebab-case.tsx
Classes:    PascalCase
Functions:  camelCase
Constants:  UPPER_SNAKE_CASE
Interfaces: PascalCase (e.g. Token, WorkflowNode, Connection)
CSS:        kebab-case BEM (e.g. node-card--critical)
Tests:      *.test.ts

## Target Directory Structure
ops-simulator-claude/
├── CLAUDE.md
├── PRD.md
├── package.json
├── tsconfig.json
├── vite.config.ts
├── tailwind.config.ts
├── src/
│   ├── main.tsx                 # Entry point
│   ├── App.tsx                  # Root — mode switch Build/Run
│   ├── canvas/
│   │   ├── Canvas.tsx
│   │   └── edges/
│   ├── nodes/
│   │   ├── InputNode.tsx
│   │   ├── ProcessorNode.tsx
│   │   ├── JunctionNode.tsx
│   │   └── EndpointNode.tsx
│   ├── simulation/              # NO UI imports in this folder
│   │   ├── engine.ts
│   │   ├── tick.ts
│   │   └── eventLog.ts
│   ├── inspector/
│   │   └── Inspector.tsx
│   ├── store/
│   │   └── workflowStore.ts
│   ├── types/
│   │   └── index.ts
│   └── utils/
│       ├── csvExport.ts
│       └── workflowIO.ts
└── tests/

## Key Interfaces (from PRD 4.8 — these are fixed)
interface Token {
  id: string;
  createdTick: number;
  state: 'queued' | 'processing' | 'complete' | 'failed';
}

interface WorkflowNode {
  id: string;
  type: 'input' | 'processor' | 'junction' | 'endpoint';
  position: { x: number; y: number };
  label: string;
}

interface Connection {
  id: string;
  fromNode: string;
  fromPort: 'igo' | 'nigo' | 'escalate' | 'claims' | 'merged';
  toNode: string;
  toPort: 'claims' | 'flowA' | 'flowB';
}

interface Workflow {
  version: string;
  nodes: WorkflowNode[];
  connections: Connection[];
  settings: {
    granularity: 'minute' | 'hour' | 'day';
    speed: 1 | 2 | 5 | 10 | 50;
    runDuration: number;
  };
}

interface EventLogEntry {
  tokenId: string;
  event: 'created' | 'routed' | 'processed' | 'failed' | 'completed';
  nodeId: string;
  tick: number;
  timestamp: number;
  queueDepth: number;
}

## DO NOT
- Generate placeholder/lorem ipsum data or stubs that silently do nothing
- Add features not in PRD.md without asking
- Modify the workflow JSON schema
- Store tokens in RAM during simulation
- Import UI modules into src/simulation/
- Create Jira issues of type Story
- Use Tauri yet — browser-first until v1 is feature complete

## Repository
GitHub: github.com/tobyjamesmerritt-cloud
Local:  C:\Projects\ops-simulator-claude  (outside OneDrive — intentional)
Commits: one per working feature, not per file

## Development Commands
npm install          — install dependencies
npm run dev          — start dev server
npm run build        — production build
npm run test         — run unit tests (Vitest)
