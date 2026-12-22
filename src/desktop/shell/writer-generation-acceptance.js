/* global isNativePendingInlineValueStable, reportNativeGenerationEditorChanged,
          syncNativeGenerationLayer, syncInlineGenerationToEditor, formatInlineGeneratedText,
          nativeSelectionTargetStable */
    let nativeGenerationAcceptanceUndo = null;

    function rememberNativeGenerationAcceptance(beforeText, afterText, start, end) {
        const snapshot = nativeEditorState.snapshot;
        nativeGenerationAcceptanceUndo = {
            snapshot, projectId: snapshot && snapshot.project && snapshot.project.id,
            sceneId: currentNativeScene() && currentNativeScene().id,
            beforeText, afterText, start, end
        };
    }

    function getNativeGenerationAcceptanceUndo() {
        const accepted = nativeGenerationAcceptanceUndo;
        const snapshot = nativeEditorState.snapshot;
        const scene = currentNativeScene();
        const editor = nativeEditorElements().editor;
        let reason = '';
        if (!accepted) reason = '当前会话还没有可撤销的采纳。';
        else if (snapshot !== accepted.snapshot || (snapshot.project && snapshot.project.id) !== accepted.projectId
            || !scene || scene.id !== accepted.sceneId) reason = '已切换项目或场景，请回到采纳所在的场景。';
        else if (!editor || editor.value !== accepted.afterText
            || (snapshot.sceneContents && snapshot.sceneContents[scene.id] !== accepted.afterText)) {
            reason = '采纳后正文已修改，无法撤销，以免覆盖后续编辑。';
        } else if (nativeEditorState.generation.inProgress || nativeEditorState.generation.text || window.NativeRevisionBatches?.busy()) {
            reason = '请先处理当前候选，再撤销上次采纳。';
        }
        return { available: !reason, reason };
    }

    function undoNativeGenerationAcceptance() {
        const state = getNativeGenerationAcceptanceUndo();
        if (!state.available) {
            setNativeSaveStatus(state.reason, 'info');
            renderNativeGeneration();
            return { ok: false, reason: state.reason };
        }
        const accepted = nativeGenerationAcceptanceUndo;
        const editor = nativeEditorElements().editor;
        editor.value = accepted.beforeText;
        editor.selectionStart = accepted.start;
        editor.selectionEnd = accepted.end;
        nativeGenerationAcceptanceUndo = null;
        flushNativeEditorFields();
        markNativeDirty('已撤销最近一次采纳，未保存');
        renderNativeEditor();
        renderNativeGeneration();
        return { ok: true };
    }

    window.getNativeGenerationAcceptanceUndo = getNativeGenerationAcceptanceUndo;
    window.undoNativeGenerationAcceptance = undoNativeGenerationAcceptance;

    function acceptNativeGeneration() {
        const elements = nativeEditorElements();
        const scene = currentNativeScene();
        const generation = nativeEditorState.generation;
        if (!scene || !generation.text || !elements.editor || generation.inProgress || window.NativeRevisionBatches?.busy()) return;
        if (!isNativePendingInlineValueStable(elements)) {
            reportNativeGenerationEditorChanged();
            syncNativeGenerationLayer();
            renderNativeGeneration();
            return;
        }
        const beforeText = elements.editor.value;
        const start = generation.insertionStart;
        const end = generation.insertionEnd;
        if (!syncInlineGenerationToEditor({ preserveFocus: true })) return;
        rememberNativeGenerationAcceptance(beforeText, elements.editor.value, start, end);
        elements.editor.selectionStart = generation.insertionStart + formatInlineGeneratedText(generation.text || '').length;
        elements.editor.selectionEnd = elements.editor.selectionStart;
        generation.lastAcceptedSceneId = scene.id;
        generation.text = '';
        resetNativeGenerationStreamFlags(generation);
        generation.inlineBaseText = '';
        generation.pendingSceneId = '';
        generation.pendingEditorChanged = false;
        // Consume only this candidate's requirement, preserving a newer draft
        // entered during preview, a frozen retry, a conceive-origin prompt, or a failed replacement.
        if (generation.originMode !== 'conceive') {
            const currentBeat = elements.beatInput ? elements.beatInput.value : generation.beat;
            generation.beat = currentBeat === generation.continuationBeat ? '' : currentBeat;
        }
        generation.originMode = '';
        flushNativeEditorFields();
        markNativeDirty('已采纳候选，未保存');
        renderNativeEditor();
        renderNativeGeneration();
    }

    function discardNativeGeneration() {
        const elements = nativeEditorElements();
        const generation = nativeEditorState.generation;
        if (generation.inProgress) return;
        const editorChanged = !!generation.pendingSceneId && !isNativePendingInlineValueStable(elements);
        if (editorChanged) reportNativeGenerationEditorChanged();
        // A changed manuscript is now owned by the user. Closing its result
        // only releases the pending state; the complete output stays in history.
        if (editorChanged && generation.text && !generation.record) {
            const snapshot = generation.pendingSnapshot || nativeEditorState.snapshot;
            if (snapshot) {
                snapshot.promptHistory = snapshot.promptHistory || [];
                snapshot.promptHistory.push({
                    id: `generation-${Date.now()}`, sceneId: generation.pendingSceneId,
                    task: generation.task, beat: generation.beat, resultText: generation.text,
                    reasoning: generation.reasoning || '', createdAt: new Date().toISOString()
                });
            }
        }
        generation.text = '';
        resetNativeGenerationStreamFlags(generation);
        generation.inlineBaseText = '';
        generation.pendingSceneId = '';
        generation.pendingSnapshot = null;
        generation.pendingEditorChanged = false;
        generation.task = '';
        generation.originMode = '';
        generation.selectionTarget = null;
        generation.selectionRequest = null;
        generation.continuationRequest = null;
        renderNativeGeneration();
        if (editorChanged) markNativeDirty('正文编辑未改变，候选可在历史中找回');
        setNativeSaveStatus(editorChanged ? '正文编辑未改变，候选可在历史中找回。' : '已放弃候选', 'info');
    }

    function acceptNativeRewrite() {
        var elements = nativeEditorElements();
        var scene = currentNativeScene();
        var generation = nativeEditorState.generation;
        if (!scene || !generation.text || !elements.editor) return;
        if (generation.inProgress || window.NativeRevisionBatches?.busy()) return;
        const target = generation.selectionTarget;
        if (!nativeSelectionTargetStable(target)) {
            setNativeSaveStatus('原文或项目已变化，无法安全替换。请复制候选，或放弃候选后重新选择文本。', 'error');
            return;
        }
        if (generation.lastAcceptedSceneId && generation.lastAcceptedSceneId !== scene.id) {
            setNativeSaveStatus('已切换场景，改写结果已失效。请回到原场景或重新执行改写。', 'error');
            return;
        }
        var origStart = target.start;
        var origEnd = target.end;
        var origText = target.selectedText;
        var currentSelection = elements.editor.value.slice(origStart, origEnd);
        if (origText && currentSelection !== origText) {
            setNativeSaveStatus('原文已发生变化，无法安全替换。请重新选中并执行改写。', 'error');
            return;
        }
        if (origStart < origEnd) {
            var before = elements.editor.value.slice(0, origStart);
            var after = elements.editor.value.slice(origEnd);
            var replacement = generation.text || '';
            rememberNativeGenerationAcceptance(elements.editor.value, before + replacement + after, origStart, origEnd);
            elements.editor.value = before + replacement + after;
            elements.editor.selectionStart = origStart;
            elements.editor.selectionEnd = origStart + replacement.length;
            flushNativeEditorFields();
            markNativeDirty('已采纳改写候选，未保存');
        }
        generation.lastAcceptedSceneId = scene.id;
        generation.text = '';
        resetNativeGenerationStreamFlags(generation);
        generation.inlineBaseText = '';
        generation.pendingSceneId = '';
        generation.pendingEditorChanged = false;
        generation.task = '';
        generation.originMode = '';
        generation.selectionTarget = null;
        generation.selectionRequest = null;
        nativeEditorState.rewrite.originalText = '';
        nativeEditorState.rewrite.selectionStart = 0;
        nativeEditorState.rewrite.selectionEnd = 0;
        renderNativeEditor();
        renderNativeGeneration();
        setNativeSaveStatus('已采纳改写候选', 'ok');
    }
