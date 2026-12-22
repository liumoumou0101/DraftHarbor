# Model Thought Summaries Implementation Plan

> **For agentic workers:** Use task ownership and test-driven implementation in this session; independently review the integrated change before release.

**Goal:** Preserve and expose model-provided summaries for novel prompt tuning, including Gemini and scene creation.

**Architecture:** Extend provider normalization, then carry separate reasoning through existing background jobs and persisted conversations. Add small collapsible panels to existing interfaces without changing prose adoption.

**Tech Stack:** Existing Electron/Node application, vanilla JavaScript, Playwright and Node regression tests.

**Spec:** `docs/superpowers/specs/2026-11-05-model-thought-summaries-design.md`

## Global constraints

- Preserve pre-existing dirty changes; use this exact local source tree for the release.
- Parallel owners edit disjoint files; root owns scene frontend, package scripts and release.
- No credentials or user manuscript in diagnostic output or synthetic live prompts.
- A running user instance is not force-closed.

## Review focus

Empty reasoning, reasoning-only errors, cancellation and late tokens, old saved records, polling while selecting/copying text, candidate association, and credential separation all require verification.

## Tasks

- [x] Provider: prove current Gemini endpoint/summary support, write failing adapter tests, implement protocol/request/parser changes, run provider regressions.
- [x] Story backend: write failing lifecycle tests; persist live `job.reasoning` and newest-first `reasoningHistory` (20 entries); preserve partial summaries across failures and restarts.
- [x] Companion: test separate summary persistence and display; preserve tool-step behavior and plain answer content.
- [x] Scene frontend: test live/current/history/empty/copy behavior; add summary panel that preserves author buffers and reading position.
- [x] Integrate: run lint, targeted regressions and the project suite; fix failures within scope and report any unrelated failures.
- [x] Release: independent review; build a new directory, compare bundled source, run packaged smoke and summary UI checks with isolated data, update and verify the existing launcher.

## Execution rulings

- Implement the requested completion in the existing checkout: the local Gemini fix and prior launcher switch are intentionally uncommitted, and a checkout of HEAD would omit them. Keep ownership separate and retain an initial diff/status record.
- Keep display copy focused on provider-returned summaries, with an explicit no-summary state. Do not promise a complete internal reasoning transcript.
- Full lint initially scanned generated `project-backups/` and reported Node globals in archived scripts. Exclude this already Git-ignored data directory, consistently with the existing release/cache exclusions, then rerun the unchanged project test command.
