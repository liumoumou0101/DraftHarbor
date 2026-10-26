# Workflow model selection and language follow-up

The user requests convenient model switching directly in the workflow and reports an unexpected English novel. Existing authorization covers implementation, local integration, tests, repackaging and launcher updates; no remote push or shutdown.

## Decisions

- Turn the header model indicator into a compact picker with connection, model catalogue and optional custom model ID. Keep connection management in settings. Avoid a permanent configuration panel in the writing surface.
- Persist only `workflowGeneration.providerProfileId` and `workflowGeneration.model` through the existing partial settings API. Empty model inherits the selected connection default. Changing connection clears an override from the old connection. Do not change writer defaults or replace unsaved settings fields.
- A shared settings mutation guard must prevent older responses from undoing a newly confirmed choice. Bind picker after the asynchronous fragments are ready. Preserve failed-save choices and provide retry.
- Default all five workflow generation tasks to Simplified Chinese; explicit author language requests remain authoritative within the task. Preserve JSON keys/enums, exact evidence quotes, protected text, proper names and required foreign dialogue.
- Tests use isolated local fixtures; no real provider request or editing of existing novels. A prompt-contract fix is not a guarantee of compliance by every model.

## Acceptance

- [x] Observe regression failures for missing picker, persisted model override, missing Chinese prompt contract and delayed fragment binding.
- [x] Add scoped selection persistence, actual generation model forwarding, custom ID retention and settings-form override retention tests.
- [x] Add language coverage for prepare, draft, repair, review, extract and explicit English requests.
- [x] Resolve independent review finding about overlapping settings saves; verify new shared guard.
- [x] Verify picker in the running interface, both palettes and compact layout; keep screenshots and transmitted-request metadata without credentials.
- [x] Run relevant workflow/settings/provider/writer checks and lint, integrate locally, package from main real dependencies, validate shipped files, and update launcher.

## Delivery evidence

- Code commit `9834d22` is fast-forwarded into local `main`; no remote push.
- Lint, story tests, workflow shell and picker browser tests, settings service, generation bridge, model capabilities and writer save tests passed. The final shared-settings guard also passed style-guard and writer save/export regressions.
- The packaged smoke test passed with a real packaged-model selection and persistence check. Eleven shipped source files match the tested source byte for byte.
- `启动新版稿湾.cmd` now starts `release/workflow-model-language-20261027/win-unpacked/DraftHarbor.exe`, preserving the existing data and profile directories.
- Screenshots and verification logs are kept locally in `.ai_state/workflow-model-language-20261027/`. No real external model was called; language behavior was verified at the transmitted prompt contract.
