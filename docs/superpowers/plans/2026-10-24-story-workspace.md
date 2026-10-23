# Story Workspace Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans. Steps use checkbox syntax for tracking.

**Goal:** Deliver a scene-centered semi-automatic fiction workflow with explicit author decisions, isolated candidates, evidence-linked review/state, bounded repair, safe adoption and undo.

**Architecture:** A dedicated story session service persists scene sessions while reusing project locks, provider bridge, immutable workflow artifacts and application backups. A new primary workflow workspace consumes a narrow JSON API; existing advanced workflow remains functional in its own subtree. Domain validation and prompting are isolated from persistence and browser rendering.

**Tech Stack:** Existing Node/Electron, plain JavaScript, CSS, existing Node test scripts and CUA browser acceptance.

**Spec:** `docs/superpowers/specs/2026-10-24-story-workspace.md`

## Global Constraints

- Use only existing runtime dependencies, Electron and plain browser JavaScript/CSS. No frameworks or remote assets.
- Never use the real library for acceptance tests or send its contents to a provider during development.
- Candidate remains separate from manuscript until explicit adoption.
- Local repair only changes the exact selected range; preserve outside text byte-for-byte.
- Approval of prose never implicitly makes it a style example.
- Model output is untrusted; exact evidence and protected text must be validated.
- Undo is scene-scoped and conflict-aware; never invoke whole-project restore for ordinary undo.
- No automatic provider retry loops; errors and cancellation preserve prior saved work.
- Preserve existing writer, reader and advanced workflow capabilities.

## Review Focus

- Source/brief changes during a held provider request cannot authorize stale adoption (Task 1/3).
- Ambiguous or fabricated evidence and characters' claims cannot silently become objective facts (Task 1).
- Repeated adoption and interrupted writes cannot duplicate manuscript changes; undo cannot erase later independent edits (Task 1/3).
- A project switch, failed save or late poll cannot replace another project's inputs or candidate (Task 2/3).
- Arbitrary text containing HTML, long paragraphs, empty scenes and non-ASCII paths remains safe and readable (Task 1/2/3).

## Shared HTTP contract

Base `/api/story-sessions`. All successes contain `{ok:true}`; session responses contain `{session,knowledge}`. All mutations carry `projectId`; existing-session mutations also carry `sessionId,expectedRevision` except cancel. Conflict responses are HTTP 409 with a readable error. No secrets in returned data.

- GET base `?projectId`: `{sessions:[summary],knowledge:[entry]}`.
- GET `/session?projectId&sessionId`: session details.
- POST `/create` `{projectId,sceneId,brief?}`: create/resume separate scene session.
- POST `/new-scene` `{projectId,afterSceneId,title?}`: creates an empty scene in same chapter and starts a session; returns `{session,knowledge,project}`.
- POST `/update` `{projectId,sessionId,expectedRevision,brief?,selectedDecisionId?,activeCandidateId?,candidateText?}`: save inputs or create manual candidate revision.
- POST `/start` `{projectId,sessionId,expectedRevision,action,range?,instruction?}` starts a background job and returns immediately. Actions: `prepare`, `draft`, `review`, `repair`, `extract`. Each is one bounded generation call. Poll GET session while job runs. `review` supplies findings and knowledge proposals; `extract` can inspect existing source when no candidate exists.
- POST `/cancel` `{projectId,sessionId}` cancels its job.
- POST `/refresh` `{projectId,sessionId,expectedRevision}` refreshes source/context; previous history stays, old candidates are not silently rebased.
- POST `/revise` `{projectId,sessionId,expectedRevision}` explicitly creates a new candidate from the current authoritative source with fresh provenance, no model call and no manuscript write; old candidates remain unchanged.
- POST `/adopt` `{projectId,sessionId,expectedRevision,candidateId,acceptedKnowledgeIds:[]}` adopts exact candidate and chosen proposals. Returns updated project.
- POST `/undo` `{projectId,sessionId,expectedRevision,adoptionId}` restores only the target scene if unchanged since adoption. Returns updated project.

Session shape: `{id,projectId,sceneId,title,revision,status,source:{text,digest,updatedAt},brief,decisions,selectedDecisionId,candidates,activeCandidateId,adoptions,job,updatedAt}`. Brief: `{intent,outcome,boundaries,seedText,entryMode:'intent'|'dialogue'|'freewrite',protectedText,styleExample,styleNotes,targetChars}`. Protected text is newline-delimited literal passages, optional. Decision: `{id,title,action,cost,consequence,beats:[]}`. Candidate: `{id,text,parentId,origin,createdAt,sourceDigest,briefDigest,review:{findings,knowledge},stale,protectionIssues:[]}`. Finding: `{id,kind:'consistency'|'craft',message,quote,start,end,suggestion}`. Knowledge: `{id,kind:'world'|'belief'|'reader',text,character,certainty:'explicit'|'claim'|'implied'|'undecided',quote,start,end,source:{sceneId,candidateId,digest},status}`. Job: null or `{id,action,status:'running'|'completed'|'cancelled'|'failed'|'interrupted',partialText,error}`. Adoption: `{id,candidateId,createdAt,undoneAt}`. Extra backend metadata is allowed, but these names are stable. `knowledge` in responses is the validated cross-session accepted project memory, with stale entries distinguishable and excluded from generation.

Backend module exports default async methods `listSessions(options)`, `getSession(options)`, `createSession(options)`, `newScene(options)`, `updateSession(options)`, `startJob(options)`, `cancelJob(options)`, `refreshSource(options)`, `adoptCandidate(options)`, `undoAdoption(options)`. Options include `dataRoot`. Export factory `createStorySessionService({generate,readSettings}={})` for deterministic tests; generated callback receives prepared prompt/action/context and signal/onToken hooks. Factory details are implementer's choice and documented in report. HTTP controller is root-owned.

### Task 1: Durable story session and evidence engine

**Files:** Create `src/core/workflow/story-session.js`, `desktop/services/story-session-service.js`, optional focused `desktop/services/story-session-*.js` and `desktop/storage/story-session-store.js`; tests `tests/story-session.js`, `tests/story-session-service.js`. Own only these files.

**Interfaces:** Produces the shared HTTP service contract. Consumes existing project service, project write lock, artifact store/application service and generation bridge. Does not edit global controller/server/UI/package files.

- [x] Write failing domain/service tests for protected passages, exact range replacement, evidence validation, semantic categories, invalid model JSON, explicit-only style, no candidate canon, stale source/brief, two projects, failed/cancelled/interrupted generation, idempotent adoption and scene-scoped undo conflicts.
- [x] Run tests and verify missing functionality causes failure.
- [x] Implement persisted sessions, bounded prompt assembly, trusted provider invocation, async jobs and progress, prepare/draft/review/repair/extract, manual candidate history and deterministic validation. Preserve intentional ambiguity and malformed output as a readable failure. Carry selected direction and original author prose explicitly; do not infer style from approved drafts.
- [x] Reuse artifact/application infrastructure for adoption. Store transaction intent before applying and recover cleanly after application success/session-save failure. Only adopted, source-valid selected proposals enter future context. Undo checks current target content/version and leaves unrelated scenes untouched.
- [x] Run focused tests and relevant existing application tests; self-review. Report files, exact interface details and commands. Root handles commits to avoid shared Git index races.

### Task 2: Scene-first primary workflow workspace

**Files:** Create `src/desktop/shell/story-workspace.js`, `src/styles/desktop/story-workspace.css`; modify `desktop/fragments/workflow.html` only. Optional isolated view helper `src/desktop/shell/story-workspace-view.js`. Tests `tests/story-workspace.js` where meaningful. Own only these files.

**Interfaces:** Consumes shared HTTP contract. Exports `window.bindStoryWorkspace()`, `window.renderStoryWorkspace()`, `window.openStoryWorkspace()`, and optional `window.StoryWorkspace` lifecycle guards. Root wires scripts/hooks and project lifecycle. Use unique `data-story-*` attributes. Do not duplicate legacy workflow data attributes.

- [x] Inspect existing writer desk visual language and workflow fragment; design paper/day and ink/night workspace with readable prose and focused author decision controls.
- [x] Implement scene rail/session resume, three optional entry modes, concise brief, explore/direct draft actions, decision choice with cost/consequence, original/candidate view, editable candidate history, persistent visual repair selection, protected passages/style drawer, evidence-linked findings and selectable knowledge proposals, explicit adopt and undo, next scene and advanced-workflow access.
- [x] Preserve author input focus/drafts during polling; serialize saves, fence project/session requests, handle failed save and provider errors without data loss. Never auto-adopt. Add cancellation and accessible busy/status labels. Ensure source/candidate distinction remains unambiguous.
- [x] Keep existing workflow subtree intact under advanced access; reader-transfer elements remain available. No appearance selector between old/new workflow. Theme toggle only changes palette.
- [x] Run syntax/lint and meaningful browser-independent behavior tests where possible. Provide integration needs and verification notes. Root handles commits.

### Task 3: Integration, acceptance and safe delivery

**Files:** Modify `desktop/local-server.js`, add `desktop/controllers/story-session-controller.js`, modify `desktop.html`, `src/desktop/shell/shell-bootstrap.js`, `shell-foundation.js`, `workflow.js` and project-open hooks as needed; package scripts, fixture/integration tests, docs, launcher.

**Interfaces:** Wires Task 1 methods to HTTP contract, Task 2 hooks to project/view lifecycle. Uses existing save guards and refresh mechanisms; does not silently discard writer candidates.

- [x] Write endpoint/integration regression tests and a standalone loopback-provider temporary story fixture. Run to confirm missing route/integration failures.
- [x] Wire narrow controller/server routes with sanitized inputs/errors, body limits from existing server, 409 conflicts and actual project guards. Wire workspace load/render and advanced workflow handoffs.
- [x] Verify full cycle against local fixture: prepare, select, draft, source unchanged, repair exact selected span, review evidence, adopt selected state, undo, repeat/reload, provider failure, cancellation, source conflict, project switch and next scene.
- [x] Run full npm test and package smoke; inspect UI through CUA at 1280/1440/1920 and day/night, save screenshots. Fix issues then re-run affected checks.
- [x] Run independent scoped reviews and final whole-branch review; resolve findings. Update spec/plan to describe shipped behavior, not abandoned ideas.
- [x] Verify library hashes, integrate locally, package new release, update launcher, save Chinese handoff with limitations and rollback. Preserve old package and backup. Normal Windows shutdown without forced close is the final authorized operation after the saved handoff.

