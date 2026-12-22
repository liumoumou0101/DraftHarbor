const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

(async () => {
    for (const reason of [undefined, 'autosave', 'version-restore']) {
        const editor = { value: '尚未保存的作者稿' };
        const snapshot = { project: { id: 'p' }, scenes: [{ id: 's' }], sceneContents: { s: '上一稿' }, writerRevision: 'r1' };
        let body;
        const c = vm.createContext({
            nativeEditorState: { snapshot, activeSceneId: 's', dirty: true, generation: {} },
            nativeEditorElements: () => ({ editor }),
            window: { clearTimeout() {}, setTimeout() {} }, console,
            fetch: async (_url, options) => { body = JSON.parse(options.body); return { ok: true, json: async () => ({ ok: true, writerRevision: 'r2' }) }; },
            loadReaderFromProjectSnapshot: async () => {}, loadProjectLibrary: async () => {}
        });
        vm.runInContext(fs.readFileSync('src/desktop/shell/writer-core.js', 'utf8'), c);
        c.currentNativeScene = () => snapshot.scenes[0]; c.normalizeNativeOrders = () => {}; c.setNativeSaveStatus = () => {};
        c.flushNativeEditorFields = () => { snapshot.sceneContents.s = editor.value; };
        assert.equal(await c.saveNativeScene(reason ? { reason } : {}), true);
        assert.equal(body.versionReason, reason || 'manual', 'save requests must identify their actual checkpoint source');
        assert.equal(Object.hasOwn(snapshot, 'versionReason'), false, 'transport metadata must not become manuscript content');
    }
    console.log('Manuscript version save reasons passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
