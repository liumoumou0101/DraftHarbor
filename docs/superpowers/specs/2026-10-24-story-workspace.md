# Story workspace

The user approved the research direction and delegated design, refactoring, implementation, validation, packaging and final computer shutdown. No further approval gates are needed for routine reversible development. Shutdown is the final operation, after durable results and handoff are saved; never force-close applications.

## Product outcome

Replace the primary workflow experience with a readable, scene-centered writing workspace. The author can begin with an intention, a piece of dialogue, or direct trial prose; optionally explore three genuinely different causal directions; generate a candidate; inspect evidence-linked findings and knowledge proposals; make a bounded local revision; adopt the candidate and selected knowledge; undo adoption without reverting unrelated project work. Existing batch creation, rewrite, graph, provider and transfer features remain available as advanced tools, not a competing appearance.

The first complete release must deliver this loop, not merely a static demo. It must work with existing projects and the application's configured provider. Literary quality improvements are hypotheses until author/provider comparisons are performed; fixture success proves behavior, not prose quality.

## Experience

- Warm paper and quiet ink, restrained terracotta emphasis, generous 2K-readable body typography (22–24 px), 16 px or larger main action labels, comfortable targets, responsive at 1280/1440/1920 widths. Day/night appearance, reduced-motion support, keyboard focus and no animation required for comprehension.
- Main scene rail, central manuscript/candidate, context-sensitive author decisions and review. Empty state explains a useful next action. Controls use Chinese reader-facing copy, not schema/node terminology.
- Intent is the only initial author input; outcome, boundaries, seed dialogue/prose, protected sentences, explicit style example and style note are optional. No mandatory questionnaire. Approval of prose never implicitly makes it a style example.
- Candidate remains separate from manuscript until explicit adoption. Source/candidate view, editable candidate with saved revisions, selected-text repair with visible range, protected original sentences and a clear adoption/undo bar.
- Directions explain action, cost and later consequence. The user can choose one or generate directly. Near-term scene focus avoids imposing an entire fixed novel outline.
- Review findings quote exact candidate text; subjective suggestions are distinct from concrete consistency concerns. Knowledge distinguishes world facts, character beliefs and reader-visible information, with explicit/claim/implied/undecided certainty. An author can keep ambiguity. No numeric literary pass score.
- Selected accepted knowledge becomes usable only when its candidate is adopted. Every entry retains scene, candidate and exact source quote. Later changed source makes evidence stale; it is excluded from authoritative context. Draft candidates and cancelled/failed requests never become canon.
- Local repair only changes the exact selected range. Preserve all text outside it byte-for-byte. Protected sentences are deterministically validated for draft/edit/repair/adopt, not just requested in the prompt.
- Existing scene selection and a new-scene affordance allow a complete next-scene loop. Existing advanced workflow remains accessible.
- Authors can start a new revision directly from the current saved manuscript without calling a model. This creates a fresh separate candidate, preserves all older candidates and provenance, and supports continued work after adoption. Adopted versions have explicit labels rather than appearing as unexplained stale drafts.
- Evidence is located by program: exact valid offsets are accepted; otherwise an exact unique quote can be resolved automatically. Missing or ambiguous quotes are rejected, with no fuzzy substitution. Models need not count UTF-16 positions for unique quotes.

## Reliability and boundaries

- Use only existing runtime dependencies, Electron and plain browser JavaScript/CSS. No frameworks or remote assets.
- Author data stays in the existing data root. Never use the real library for acceptance tests or send its contents to a provider during development.
- Persist session drafts, candidates, findings, history and adoption records atomically under the owning project. Project locks and optimistic revisions protect concurrent updates. Scope all lookups to projectId/sessionId and validate IDs.
- Reuse existing provider bridge and settings binding; do not accept provider secrets/endpoints from session API payloads. Respect cancellation and error sanitization. Each requested action has bounded provider calls; no recursive self-review or automatic retries.
- Model output is untrusted: parse and validate structured replies, validate evidence against actual source, use textContent/escaped HTML, cap sizes and do not silently adopt generated facts.
- Snapshot relevant source context when generation starts. If source, instructions or session changed, the output must not silently become applicable. A provider failure preserves prior candidate and author inputs. Reload recovers persisted state and reports interrupted jobs.
- Adoption reuses approved artifact revisions and workflow application backups under the project write lock. Undo is scene-scoped and conflict-aware; never invoke whole-project restore for ordinary undo. Adoption retries and crash recovery must be idempotent.
- Project/scene switches and reload must not lose unsaved author edits or accept a late response into another project's view. Keep current writer unsaved/candidate protections.
- Existing writer desk, reader and legacy workflow behavior must remain operational. Preserve the unrelated untracked files in the main checkout.

## Verification and delivery

Meaningful domain and service regression tests, loopback-provider integration tests, full npm test, CUA visual/interaction walkthrough at multiple widths and themes, packaged smoke with isolated data, before/after real-library hash comparison. Commit locally, integrate tested work into main, package to a new release directory and update the launcher. Save a Chinese handoff with verified behavior, limitations, backup location and rollback steps. Do not push to GitHub unless this work's authorization is explicit. Finally issue normal Windows shutdown without forced application closure.
