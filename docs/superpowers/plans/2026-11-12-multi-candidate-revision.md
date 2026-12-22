# Multi-candidate revision implementation plan

The user approved this design in the current chat on 2026-11-12 and requested development and a working desktop build.

Goal
Support 1–4 independent revision candidates, default 3, with two concurrent requests, preserved groups, per-candidate retry, complete-group regeneration, explicit mode-specific actions and safe adoption.

Architecture
A dedicated revision-batch controller owns its requests and results separately from continuation generation and ideation. Existing provider, privacy, task history, selection snapshots, acceptance undo and autosave remain the normal entry points. The desk routes revision results to a dedicated side panel and a two-column comparison dialog.

Global constraints
- Preserve all existing in-progress work in this checkout, including the November 7 writer and manuscript history features.
- Each candidate uses the same frozen original range, instruction, context and selected model configuration. Variant expression may differ while plot facts and author constraints stay binding.
- Default candidate count 3, options 1–4, remember the preference. Two requests at a time.
- Buttons identify their mode and scope. Continuation uses 续写下一段, ideation uses 生成剧情走向, revision uses 生成 N 份修订稿.
- Provide individual retry, regenerate-all, stop, previous/next group, compare, adopt and close actions.
- Generation never writes manuscript content. Adoption revalidates the captured source and writes exactly one selected candidate once. It stops siblings and rejects late responses.
- Completed and partial candidate records persist in project history. Saved group recovery validates its original target and model identity.
- Use isolated project data and loopback provider fixtures during verification.
- Build to release/multi-revision-20261112 and update the normal launcher only after packaged validation.

Review focus
- Mode changes and shared legacy controls must never route a revision action to continuation.
- New groups, retries, cancellation and stale callbacks must keep independent candidate states.
- Original text, project and selection changes must block unsafe adoption.
- Failure paths and switching projects must release editor locks and preserve successful records.
- Long 200–1000-character candidates must fit compact, focus, night and comparison views.

Tasks
- [x] Add tested independent revision-batch controller, bounded concurrency, candidate histories and source-safe adoption.
- [x] Add revision controls, side panel, comparison dialog and mode-specific labels, with keyboard and selection integration.
- [x] Add loopback end-to-end coverage for count persistence, partial failure, retry, regenerate-all, prior-group navigation and adoption/undo.
- [x] Run appropriate existing writer, save, reasoning, version and packaging checks, fix regressions and obtain independent review.
- [x] Build Windows desktop output, validate source/archive equality, smoke-test the actual package and update normal launcher.

Rulings
- Work in the existing feature checkout because its uncommitted changes form the current shipped application. Before-images are saved under .ai_state/multi-revision-20261112/before.
- User authorization covers implementation and packaging. Continue without a second design approval.
- The working tree is already dirty, so preserve its existing commits and unrelated changes.

Verification completed
- Source lint, writer/save/protection, companion, story and manuscript version checks passed across focused runs.
- The full writer group exposed a 12px close-button regression after the layout change. The button is now 15px and the preserved 16-request end-to-end test passed.
- Independent review found history-action routing and saved selection metadata gaps. Both were fixed, tested and re-reviewed clean.
- Final Windows executable 1.2.7 passed startup, manuscript restore/restart, and the eight-request multi-revision lifecycle with isolated data/profile.
- All 309 packaged application files match current source byte for byte. Normal launcher points to the verified executable.
