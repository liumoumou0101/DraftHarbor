# Retired workflow UI coverage

The October 26 unified authoring workspace replaces the old launch forms, run
dashboard, graph editor and reader-to-workflow dialog. The maintained desktop
suite now runs `workflow-shell-test` and `story-test`, alongside the existing
reader, writer, library, compendium and discussion coverage.

`retired-workflow-ui-test` explicitly groups these historical UI tests:

- `workflow-guided-ui.js`
- `workflow-creation-guided-ui.js`
- `workflow-rewrite-guided-ui.js`
- `workflow-graph-ui.js`

They describe the retired UI and are not acceptance tests for the current
product. Run them only against a pre-retirement checkout when investigating
historical behavior. The similarly named
`retired-workflow-stream-20k-real-provider-acceptance` also targets that UI and
requires separate authorization to use a real provider and its configured data.

Backend workflow schema, storage, service and release tests remain maintained:
retiring the screen does not remove historical data or the service contracts.
`summary-workflow.js` tests writer summaries and remains in the desktop suite.
The mixed library and reader-transfer tests retain their supported behaviors;
their retired sections are replaced by current workspace and route-retirement
checks rather than skipping those complete tests.
