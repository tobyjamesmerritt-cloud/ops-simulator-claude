# OPS Simulator — Claude Code Starter Prompt
# Copy this into Claude Code's first message. Fill in [PLACEHOLDERS] before running.
# ─────────────────────────────────────────────────────────────────────────────

Read CLAUDE.md and PRD.md in full before writing any code.
Do not begin implementation until you confirm you have read both documents.

---

## Project
Business Operations Simulator (OPS Simulator).
Visual node-graph tool: users place nodes on a canvas, wire them together,
set parameters, and run a time-stepped simulation of claims operations workflows.
Project folder: C:\Projects\ops-simulator-claude

## Stack (decided — do not change)
TypeScript + React 18 + React Flow v12 + Vite + Zustand
No Tauri yet — browser-first until v1 is feature-complete.

## Your First Task: SCAFFOLD ONLY
Do not write any simulation logic, node UI, or inspector panels yet.

1. Initialise the project:
   npm create vite@latest . -- --template react-ts

2. Install dependencies:
   npm install reactflow zustand tailwindcss

3. Create the directory structure from CLAUDE.md exactly.

4. Replace the default Vite entry point with a minimal App.tsx that:
   - Renders "OPS Simulator — Ready" centred on screen
   - Has no other content or logic
   - Produces zero console errors or warnings

5. Confirm it runs: npm run dev

6. Stop. Report the directory tree back to me and wait for confirmation
   before writing any implementation code.

---

## Hard Rules (from PRD Section 13 — read before touching any logic)
- No in-memory token storage during simulation. Disk event log only.
- JSON workflow schema (PRD Section 10.1) is fixed. Do not alter field names.
- Nodes instantiated dynamically at runtime. Never statically placed.
- Port connections must be typed and validated before being accepted.
- src/simulation/ has zero UI imports — pure logic only.
- igoRate + nigoRate + escalationRate must equal exactly 1.0. Enforce in UI.
- Jira issue type is Task only. Story does not exist in this project.

---

## What NOT to Do in This Session
- Do not implement node types, canvas wiring, simulation logic, or inspector UI.
- Do not generate placeholder data or stubs that silently do nothing.
- Do not add features not in PRD.md without asking first.

---

## After Scaffold Is Confirmed — Next Session Prompt
Paste this when scaffold is verified:

  "Scaffold confirmed. Begin OPS-1: Canvas & Node Foundation.
   Implement the React Flow canvas with all 4 node types as draggable,
   labeled cards with correct typed port definitions.
   No simulation logic. No inspector. Canvas, nodes, and wiring only.
   Reference PRD.md Section 5 for node types and port names.
   Reference PRD.md Section 13 DO/DO NOT before writing any connection logic."
