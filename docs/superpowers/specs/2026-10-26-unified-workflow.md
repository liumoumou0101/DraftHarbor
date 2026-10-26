# Unified authoring workflow

The user explicitly rejects preserving the old workflow UI at the expense of a coherent new product. This specification supersedes the October 24 requirements to expose legacy batch/graph/compatibility tools in the authoring screen. The earlier one-time shutdown request has already been fulfilled and does not apply to this work. Proceed autonomously within the existing authorized development, testing and local packaging scope; no remote push.

## Product contract

One workflow, one current project/scene, one visible working manuscript. The main navigation remains 工作流. The workspace has three task stages: 准备 (intention, optional constraints, optional causal directions), 写稿 (editable separate candidate, local revisions, optional saved-manuscript comparison), 定稿 (evidence-linked review, independent memory proposals, explicit adoption and undo). The user can move back without discarding drafts. Generation, saving and failure do not masquerade as stage completion.

The old launcher, compatibility action, locks/run dashboards and graph editor are removed from the current workflow UI, not placed in another advanced drawer. Stored old workflow data and backend formats remain intact. Remove obsolete visible routes into the retired workflow UI; do not damage reader, writer, compendium or discussion use. Reusable service capabilities may remain as source code without influencing the new screen structure.

## State and behavior

- Current scene selection synchronizes the writer/context strip safely after unsaved edits are settled. No different definitions of current scene.
- Adoption and undo reconcile session source with the authoritative saved manuscript. A user can adopt, inspect, continue revising, adopt again and undo twice when no external manuscript edit intervenes. Memory provenance restored by undo stays valid; genuine external edits still block overwrites.
- Existing sessions with stale source reconcile safely on load; preserve independent candidates and mark genuinely obsolete ones. Historical generation basis remains immutable.
- Review findings and extracted knowledge are independent results bound to the exact candidate. Extract never clears findings. Source-only review/extract buttons are not exposed; start a candidate from saved prose first.
- Autosaving identical candidate text may change candidate identity, but must not invalidate a still-exact selected range. Selecting text and typing revision requirements remains reliable across automatic saves. Clear selection/instruction on scene or active-candidate changes, except a same-text save handoff.
- Both review and adoption always refer to the visible candidate. Replace the source-only tab with side-by-side comparison; source is explicitly labeled 已保存正文 · 对照. No candidate action operates on an invisible version.
- Generation respects the configured workflow provider profile and its model through the established settings bridge, without storing secrets in sessions. Expose the effective model with a route to its configuration. No thinking preference existed in persisted workflow settings: use the established enabled default and the bridge's model-capability handling, rather than inventing a saved or per-run override.
- Changing intention invalidates an earlier selected direction unless explicitly selected again. A failed or cancelled generation retains author input and the previous usable candidate.
- Candidate history, bounded exact-range repair, protected text, style references, direction cost/consequence, accepted evidence-linked knowledge, persistence and cancellation remain supported in the unified task flow.

## Presentation

Use existing warm paper/quiet night visual language, with one theme for the whole workspace. A compact top bar identifies project/scene and the current stage. Scene rail stays useful but narrow; manuscript owns most space. Preparation shows only relevant input, writing shows manuscript tools, confirmation shows review and adoption. No second full application below the screen, raw schema fields, run IDs, or developer terminology. Main body 22–24 px; primary action labels >=16 px with >=44 px targets. Clearly visible selected state, focus, status and recovery. Responsive 1280×720, 1440×900, 2560×1440 and both day/night; honor reduced motion.

No remote visual assets or new frameworks. Reuse vanilla JS, CSS, Electron and current dependencies. Existing real library must remain untouched during tests. Changes are reversible with Git and retained packages.

## Completion

Meaningful red/green regression coverage for cross-step state failures; live CUA walkthrough with loopback provider; existing relevant reader/writer regressions; maintained test command no longer depends on retired UI. Package from the main checkout with real node_modules, validate packaged code and isolated smoke, update launcher, save a concise Chinese handoff, commit locally. Do not force-close the user's app or shut down the machine.
