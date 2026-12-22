# Manuscript Version History Implementation Plan

**Goal:** Fast, durable scene/whole-novel recovery from retained saved versions with a bounded local footprint.

**Spec:** `docs/superpowers/specs/2026-11-06-manuscript-version-history-design.md`

**Architecture:** Immutable chunk references and a bounded SQLite history ledger around all manuscript mutations. The frontend uses one visible version dialog and revision-checked restore API.

## Ownership and interfaces

- Storage owner: new `desktop/storage/manuscript-history-store.js`, `project-file-store.js` integration and storage tests. All store calls take `projectPath`; caller holds the project lock. Mutation API: `prepareMutation(projectPath,{before,after,operationId,source,restoreFrom})`, `commitMutation(projectPath,transactionId)`, `rollbackMutation(projectPath,transactionId)`, `listPendingMutations(projectPath)`; query/config API: `listVersions`, `readVersion`, `setVersionMetadata`, `getStorageStats`, `configureStorage`, `collectGarbage`.
- API/root owner: new manuscript-version service/controller, local protocol registration, project save reason plumbing, test scripts and release.
- Frontend owner: new shared version dialog/JS/CSS, visible writer/workflow buttons, unsaved-input and stale-response guards, browser tests.
- Direct-writes owner: companion file mutation hook and fault/rollback tests. Do not edit central storage or frontend files.

## Work

- [ ] Storage: meaningful failing dedup/restore/retention/pin/quota/failure tests; implement immutable snapshots, durable pending transactions, strict capture and central write integration.
- [ ] Direct writes: failing companion apply/undo/failure tests; integrate the same history mutation boundary.
- [ ] API: baseline/list/preview/restore/pin/config endpoints with identity/path validation and writer-revision conflicts.
- [ ] Frontend: visible entry points, scene/book scope, timeline, read-only compare, pin/name, bounded-space settings and safe restore.
- [ ] Integration: independent cross-review, source regressions, full project checks, capacity stress and restart fault checks.
- [ ] Release: new package, source hashes and isolated packaged history acceptance; switch the existing launcher, retain previous programs.

## Rulings

- Work in the existing checkout because it contains intentionally uncommitted provider/summary improvements that must be included; ownership is disjoint and no existing novel is used as a test fixture.
- Automatic pruning applies only to this new manuscript-version store, never to existing generation records, manuscript files or backups.
- Capacity is explicitly per novel; novel count and author-written current text are outside this history budget.
- No additional dependency is installed: both actual runtimes have the required SQLite builtin.
