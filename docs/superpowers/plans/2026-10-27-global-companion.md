# Global Creative Companion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship a usable global creative companion with nonblocking window states, grounded agent proposals, durable author decisions, quiet reminders and workflow handoff.

**Architecture:** Reuse workshop sessions and the existing bounded tool agent/edit transactions. Replace the loaded discussion fragment with a companion shell; extend the agent final protocol with validated artifacts and add an integration layer for task scope, decisions, settings and workflow preparation.

**Tech Stack:** Existing Electron, plain JavaScript, CSS, Node services, Playwright isolated loopback tests. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-10-27-global-companion-design.md`

## Global Constraints

- UI and default generated prose use Simplified Chinese; explicit requested languages remain supported.
- Evidence requires exact quotes from read sources; hypothetical branches never become canon without author action.
- Reminders stay within the companion and never open a modal, steal focus or make background model requests.
- Unsaved author input and project boundaries must survive delayed responses and failed saves.
- Package from H:/soft/DraftHarbor because this worktree shares its node_modules junction.

## Review Focus

- Switching projects during start/poll/save cannot attach results or drafts to another project.
- Window close/minimize and scene navigation cannot cancel a valid task or lose the pinned source.
- Editing a cited source after analysis produces a deduplicated review notice, not a fabricated contradiction.
- Workflow handoff cannot overwrite existing brief content or lose candidate/editor edits.
- Model configuration and author decisions cannot be reverted by overlapping full settings/session responses.

## Task 1: Grounded agent contract

Files: `desktop/services/workshop-agent-service.js`, new `desktop/services/companion-artifacts.js`, tests `tests/companion-agent.js`.

Interfaces: optional start `context:{kind,sceneId?,entryId?,title,text,truncated?}`. Optional `final.args.artifacts:{evidence:[{kind,id,quote,note?}],branches:[{title,action,cost,consequence,beats:[]}],handoff:{intent,notes},reminders:[{text,kind,id,quote}]}`. Public `run.artifacts` contains validated values and server-assigned branch IDs. `session.companion.decisions` enters every task as author planning memory, explicitly separate from established manuscript.

- [x] Write regressions for ungrounded quotes, cross-project scopes, explicit Chinese requirement, durable decisions in prompt and validated branches.
- [x] Observe failures; implement protocol and provider override while retaining old final calls.
- [x] Run new tests plus workshop-agent service/controller regressions and review scope.

## Task 2: Global window and new visual surface

Files: new `desktop/fragments/companion.html`, `src/desktop/shell/companion-shell.js`, `src/styles/desktop/companion.css`; root integrates desktop.html and bootstrap.

Interfaces: `window.CompanionShell.bind()`, `.open()`, `.close()`, `.setMode('float'|'dock'|'expand')`, `.isOpen()`, `.refresh()`. Reuse workshop selectors for sessions/messages/composer. Dispatch `companion:opened`, `companion:context-request`, `companion:tab`, `companion:model`, `companion:handoff` on user actions. New elements prefixed `data-companion-*`.

- [x] Verify window state persistence, resize/clamping, keyboard/focus and no view navigation.
- [x] Build a polished code-native surface using existing palette/fonts; no blocking backdrop.
- [x] Review shell behavior at compact/large viewports and both palettes.

## Task 3: Durable task integration and actions

Files: new `src/desktop/shell/companion-integration.js`, `src/core/workshop/workshop-schema.js`, existing workshop.js, workshop-agent.js, settings schema/settings.js, shell-foundation.js, navigation/chrome, story workspace handoff.

Interfaces: `session.companion:{context,decisions,notices}` normalized additively; persist through existing serialized session saves. `window.Companion` exports context capture, artifact render, decision actions, reminder refresh and handoff. Scope is pinned per task; decisions remain plan memory. `settings.companionGeneration:{providerProfileId,model}` uses existing mutation gate.

- [x] Add failing tests for persistent companion state and real user journeys including unsaved text, ignored notices and handoff conflicts.
- [x] Integrate global entry points and rich artifact actions; keep old standalone workshop fixtures backward-compatible.
- [x] Ensure task/decision saves finish before sending new requests; failed saves remain retryable and visible.
- [x] Verify project switches, late replies, mutation protection and independent module regression tests.

## Task 4: Review, package and handoff

- [x] Independently review combined code; resolve material findings with regressions.
- [x] Run lint, companion tests, workshop experiences, workflow and writer save tests; broaden only for integration risk.
- [x] Visually exercise the actual app using isolated test data, keep screenshots.
- [x] Commit locally, integrate into main, package, run packaged smoke, verify shipped files, update launcher and Chinese handoff.

## Execution record

- Baseline `900d5b2`; existing isolated branch `codex/workflow-unified-authoring` is clean.
- `npm run workshop-agent-test` passed before changes.
- Ruling: execute directly with parallel scoped implementers and independent final review — user explicitly delegated implementation and decisions; no approval stop.

- Final review: project boundary, delayed start, failed decision persistence/retry, bounded dismissed notices and last-task deletion received regression coverage.
- Actual-app visual review used isolated local fixture; screenshot: `.ai_state/global-companion-20261027/companion-decisions.png`.
- Final verification: `npm test` exited 0 on 2026-10-27, covering lint, smoke, unit/storage, desktop mainline, companion, reader, workflow and story suites. Log: `.ai_state/global-companion-20261027/full-test-final.log`.
- Delivery: implementation `6474f98`, Chinese IME regression/fix `8fd8bd9`; fast-forward integrated locally. Final package and packaged smoke exited 0; 23 critical app.asar files match main bytes. Launcher points to `release/global-companion-20261027/win-unpacked/DraftHarbor.exe`.
