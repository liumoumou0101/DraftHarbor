# Model thought summaries for novel creation

The author needs to inspect model-provided thought summaries while drafting and later compare them with the creative requirements to adjust prompts. The existing writer already separates reasoning from prose; scene creation and the companion currently discard it.

## Approach

Extend the current provider adapters and existing scene/companion interfaces. Each generation keeps its own summary, status, and model identity. A visible, collapsible summary panel supports copying and revisiting previous generations. Use the provider's supported summary API; never manufacture a reasoning transcript or ask for private internal reasoning.

Alternatives considered: only exposing the writer's existing panel would leave scene creation broken; requesting an explanatory essay in the novel output would mix commentary with prose. The selected approach preserves separate streams and the current author workflow. These are implementation choices under the user's request to complete the existing integration.

## Behavior

- Show summaries during generation when returned, retain them after success, cancellation, and failure, and allow review after reopening.
- The scene workspace exposes current generation plus the latest 20 generation records, newest first, independently of the candidate prose selector.
- Keep summaries out of prose, structured creative results, adoption, and future prompts unless the author explicitly copies them.
- Clearly distinguish waiting, no summary returned, and a partial/truncated summary. Existing records without summaries remain readable.
- Preserve text selection, manual scrolling, panel collapse, and unsaved author input during polling.
- The companion's model summary remains distinct from its tool activity record.
- Gemini requests and parsing must match primary documentation and a small synthetic live verification when credentials are available; other models retain their protocol behavior.
- Bound retained text, render as text, and never save credentials or encrypted thought signatures.

## Delivery

Keep the current data/profile roots and all pre-existing edits. Build to a new release folder, verify the packaged interfaces using isolated data, and update the existing launcher script used by Nest. Retain the previous packages. Do not terminate a user's running writer with potentially unsaved changes.
