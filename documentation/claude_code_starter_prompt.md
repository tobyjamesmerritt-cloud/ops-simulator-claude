# OPS Simulator — Claude Code Starter Prompt
# Copy this into Claude Code's first message. Fill in [PLACEHOLDERS] before running.
# ─────────────────────────────────────────────────────────────────────────────

Read CLAUDE.md and OPS_Simulator_Requirements_v3.docx in full before writing any code.
Do not begin implementation until you confirm you have read both documents.

---

## Project
Business Operations Simulator (OPS Simulator).
Visual node-graph tool: users place nodes, wire them, set parameters, run a
time-stepped simulation of claims operations workflows.

## Stack — CHOSEN: 
  TypeScript + React 18 + React Flow v12 + Vite + Zustand + Tauri
 
## Your First Task: SCAFFOLD ONLY
Do not write any simulation logic, node UI, or inspector panels yet.

1. Initialise the project with the exact directory structure from PRD Section 4.6
   (use the tree for stack).

2. Install dependencies:
   npm create vite@latest . -- --template react-ts
             npm install reactflow zustand tailwindcss

3. Create a minimal entry point that:
   - Renders "OPS Simulator — Ready" in the centre of the screen
   - Exits cleanly with no errors or warnings
   - Does nothing else

4. Generate CLAUDE.md from PRD Appendix A. Fill in:
   - Stack (your chosen option)
   - Entry point command
   - Current work: Epic OPS-1, Task OPS-6, Status: in progress

5. Stop. Report back the directory tree and confirm the app runs before
   proceeding to any implementation.

---

## Hard Rules (from PRD Section 13)
- No in-memory token storage during simulation. Disk event log only.
- JSON workflow schema (PRD Section 10.1) is fixed. Do not alter field names.
- Nodes instantiated dynamically at runtime. Never statically placed.
- Port connections must be type-validated before being accepted.
- Simulation engine (src/simulation/ or src/simulation/) has zero UI imports.
- igoRate + nigoRate + escalationRate must equal 1.0. Enforce in UI.
- Jira issue type is 'Task'. Do not create 'Story' issues.

---

## What NOT to Do in This Session
- Do not implement any node types, canvas wiring, simulation logic, or inspector UI.
- Do not generate placeholder data or stub functions that silently do nothing.
- Do not add features not in the PRD without asking first.
- Do not pick a different stack than the one specified above.

---

## After Scaffold Is Confirmed
Next session prompt:

  "Scaffold is confirmed. Begin OPS-1: Canvas & Node Foundation.
   Task: implement the canvas component with React Flow (or QGraphicsScene).
   Place all 4 node types as draggable, labeled cards with correct port definitions.
   No simulation logic yet. No inspector. Just the canvas, nodes, and wiring.
   Reference PRD Section 5 for node types and port names.
   Reference Section 13.1 DO/DO NOT before writing any connection logic."
