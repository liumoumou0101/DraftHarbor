# Manuscript version history

The author needs to return quickly to any retained saved version of either the current scene or the whole novel. Existing generation records and in-memory undo do not provide this. The author explicitly chose both restore scopes and automatic cleanup of the oldest unpinned versions when history reaches its capacity.

## Selected approach

Store durable, immutable manuscript snapshots as complete references to compressed, content-addressed text chunks in a per-project SQLite database. Node 24.12 and the installed Electron Node 24.16 have been verified to provide `node:sqlite`. Stable paragraph/line chunks with a bounded byte length reuse unchanged text; version manifests do not include the history itself and do not depend on replaying an unbounded delta chain.

Alternatives: full project backup per edit wastes space and copies unrelated data; generation-history replay cannot faithfully recover manual edits or complete manuscripts. The selected design covers all successful application saves at one storage boundary, plus the companion's direct file transaction path.

## Version semantics

- Capture the existing complete manuscript as the initial baseline when history is first used, before a new edit can replace it.
- Each successful persisted change to novel title, chapter/scene identity, ordering, scene title or body produces a retained version. Unchanged saves and timestamp/selection/prompt-history-only changes do not create versions.
- Continuous typing follows the application's autosave checkpoints. AI adoption and restore are meaningful save checkpoints. Unsaved keystrokes use the editor's ordinary undo until saved.
- Scene restore changes only the selected scene. Whole-novel restore changes manuscript structure and text. Prompt libraries, model settings, discussions and the version history are separate stores.
- Restoring an old version creates a new operation and retains the pre-restore state, allowing a return to the state before recovery. It never destructively moves history backward.
- Versions created before installation cannot be manufactured retroactively. Previously exported reconstruction copies remain separate from verified full snapshots.

## Space policy

- Default budget is 256 MiB of history per novel, including the database, journal and temporary history files, with a default maximum of 1000 retained versions. These limits are adjustable.
- The usable payload budget reserves space for preparing, committing and recovering a transaction; do not rely on SQLite's main-file page cap alone.
- Automatically remove the oldest eligible unpinned versions and unreachable chunks. Current version, pending transaction snapshots, the latest protected pre-restore state and user-pinned versions are roots. Parent IDs describe provenance and are not reconstruction dependencies.
- Report actual occupied bytes, quota, version count, and the earliest retained timestamp. The interface must make the retained recovery window explicit.
- If protected data or a single change cannot fit, stop the save with an actionable quota error and preserve editor input and all protected versions. Never silently save without a version or remove pinned versions.
- Cleanup must not discard old history merely to attempt a save that may fail. Use a durable preparation/commit/cleanup protocol and bounded maintenance batches.

## Data safety

Capture snapshots using strict reads: a missing body or corrupt metadata is an error, not an empty manuscript. Validate checksums, IDs and paths. Prepare durable before/after state before overwriting files; recover incomplete operations before allowing reads or writes. A process-safe active-operation gate prevents a second instance from treating a live operation as a crash.

Every restore uses a current writer-revision precondition under the project lock. Reject stale previews. Preserve unsaved writer/story buffers and pending candidates; a late response cannot replace a newly selected project or newer input. Summaries/candidates referring to restored text must become stale through new timestamps/revisions.

External changes are versioned when observed by the application; independent external editors cannot promise every intermediate state between observations.

## Interface

Add an always-visible **版本历史** button next to writer Save and in the creation-workflow header. Both open the same dialog: current-scene/whole-novel scope, paged dated timeline, names and pins, full read-only text comparison, and explicit restore scope. Whole-novel preview lets the author choose a scene and shows structural changes. Show space usage and a compact history-limit editor. After restore, provide a persistent route back to the protected pre-restore version.

## Delivery

Keep all existing local changes and novel data. Test normal edits, AI adoption, companion apply/undo, whole/scene restores, cancellation, stale writers, failures and restart recovery, deduplication, retention and protected-quota failures. Run the application suite and packaged acceptance with isolated data; publish a new local package through the existing Nest launcher without terminating an unsaved user instance.
