# Unified Authoring Workflow Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development. Track task completion in this plan and its ledger.

**Goal:** Replace the competing workflow surfaces with a complete prepare/write/finish authoring loop.
**Architecture:** Retain protected project/session services but repair version transactions. Rebuild the visible workflow around a single stage controller and retire legacy UI bootstrap/routes. Keep old persisted data and unrelated modules intact.
**Tech Stack:** Existing vanilla JavaScript/CSS, Electron, Node test harnesses, CUA and loopback provider.
**Spec:** `docs/superpowers/specs/2026-10-26-unified-workflow.md`

## Global Constraints
- No legacy workflow drawer, alternative appearance, or compatibility launcher in the new workflow screen.
- Real data and unrelated untracked files remain untouched. Use isolated fixture data and no real provider calls.
- No new framework/dependencies, no remote push, no shutdown.
- Package from main with actual node_modules, not the worktree dependency junction.

## Review Focus
- Adopt -> inspect -> revise -> adopt -> undo -> undo preserves correct prose and evidence, while external edits still block stale writes.
- Typing during autosave/polling and switching project/scene cannot lose or misattribute a buffer or exact-range selection.
- Retired reader/workflow routes cannot expose obsolete controls or break reader/writer startup.
- Stage, visible candidate, model and context strip agree after history selection or reload.
- Day/night and narrow/2K layouts keep primary tasks readable without stacked applications.

## Task 1 — Service transactions and generation settings
**Owner files:** `desktop/services/story-session-service.js`, relevant story service tests, optionally `src/core/workflow/story-session.js`.
- [x] Add failing regressions for post-adoption source, subsequent review/draft, two-step undo/memory, extract retaining findings, direction invalidation, and effective workflow config.
- [x] Implement reconciled current source with immutable generation basis; restore causal undo provenance; split review result updates; use established workflow settings resolution.
- [x] Run service/controller/integration tests and provide reviewable diff.

## Task 2 — Unified front-end state and stage controller
**Owner files:** `src/desktop/shell/story-workspace.js`, `src/desktop/shell/story-workspace-integration.js`, their unit tests.
**DOM contract:** Root `data-story-root` gains `data-phase=prepare|write|finish`; phase buttons `data-story-phase`, navigation buttons `data-story-go`; panels `data-story-stage` contain space-separated allowed phases. Existing field/action/history/prose/repair/findings/knowledge/adopt selectors remain. `tab=source` means comparison alongside candidate, not hiding candidate. Optional `data-story-model`, `data-story-settings`, `data-story-open-library`, `data-story-open-writer` have safe handlers. No advanced selectors remain.
- [x] Regress phase transitions and autosave selection ownership; source comparison must leave working candidate visible; source-only actions disabled; context synchronization safe.
- [x] Implement stage-aware renderer/navigation, valid saved-range migration, stage completion behavior and clear Chinese labels. Coordinate markup contract with root.
- [x] Run workspace/integration tests; preserve buffering, project fencing and concurrent-save safeguards.

## Task 3 — Retire legacy UI shell and routes
**Owner files:** `desktop.html`, shell bootstrap/foundation and reader transfer frontend routes, package scripts and targeted shell/entry tests; not workflow.html, story-workspace*.js or service files.
- [x] Find old entry routes/bootstrap assumptions and add assertions proving the workflow mounts only the new surface.
- [x] Remove legacy UI loading where safe; guard or retire obsolete entry routes, keeping reader/writer core usable and backend old-data storage intact.
- [x] Update maintained UI tests/scripts to validate current product rather than requiring retired controls. Preserve unrelated reader functionality.
- [x] Run targeted shell/reader tests and list any integration touchpoints for root.

## Task 4 — Authoring layout
**Owner:** Root; `desktop/fragments/workflow.html`, `src/styles/desktop/story-workspace.css`, current UI acceptance fixtures/tests.
- [x] Replace the fragment with one stage-based authoring surface; physically remove old form/graph markup and use readable, consistent actions and empty state.
- [x] Build coherent theme/typography/scrolling, context-sensitive review, range feedback and comparison layouts from the existing visual language.
- [x] Exercise the full cross-step journey through CUA at 1280/1440/2K in day/night; capture screenshots and repair failures.

## Task 5 — Review, integration and release
- [x] Independent whole-change review; resolve material findings with targeted regressions.
- [x] Run lint and maintained tests. Retired UI tests must be explicitly separated, not silently skipped to hide unrelated failures.
- [x] Integrate committed work into main; build fresh release; isolated packaged smoke and source match; update launcher.
- [x] Save handoff and commit local final state. Attempted managed-worktree archival after verifying integration and copying ignored evidence; the app refuses removal of its primary checkout, so retain the clean worktree. No push or shutdown.
