(function attachReaderIllustrations(global) {
    'use strict';

    let initialized = false;
    let loadRequestId = 0;
    let uploadContext = null;
    let mutation = null;
    let activeImages = [];
    let selectedImageId = '';
    let presentationDocumentId = '';
    let viewerImages = [];
    let viewerIndex = 0;
    let viewerDocumentId = '';
    let viewerRevisionId = '';
    let viewerReturnFocus = null;
    let viewerZoom = 1;
    let renderActivePane = null;
    let resetViewerNavigation = () => {};
    let flowRefreshFrame = null;
    const documentChanges = new Map();
    const prewarmedImageCache = new Map();

    function prewarmIllustrationAssets(items) {
        (Array.isArray(items) ? items : []).slice(0, 24).forEach((item) => {
            if (!item || !item.assetId) return;
            const url = illustrationAssetUrl(item);
            if (prewarmedImageCache.has(url)) return;
            const img = new Image();
            img.decoding = 'async';
            img.src = url;
            prewarmedImageCache.set(url, img);
            while (prewarmedImageCache.size > 32) {
                prewarmedImageCache.delete(prewarmedImageCache.keys().next().value);
            }
        });
    }

    function illustrationElements() {
        return {
            add: document.querySelector('[data-reader-illustration-add]'),
            galleryOpen: document.querySelector('[data-reader-illustration-gallery-open]'),
            file: document.querySelector('[data-reader-illustration-file]'),
            compact: document.querySelector('[data-reader-illustration-compact]'),
            view: document.querySelector('[data-reader-illustration-view]'),
            compactAdd: document.querySelector('[data-reader-illustration-compact-add]'),
            compactGallery: document.querySelector('[data-reader-illustration-compact-gallery]'),
            status: document.querySelector('[data-reader-illustration-status]'),
            viewer: document.querySelector('[data-reader-illustration-viewer]'),
            gallery: document.querySelector('[data-reader-illustration-gallery-dialog]'),
            styleSelect: document.querySelector('[data-reader-illustration-style]')
        };
    }

    function readerIllustrationStyle() {
        return readerState.illustrationStyle === 'inline' ? 'inline' : 'spread';
    }

    function syncIllustrationStyleControls() {
        const style = readerIllustrationStyle();
        const select = illustrationElements().styleSelect;
        if (select && select.value !== style) select.value = style;
        document.querySelectorAll('[data-reader-illustration-style-chip]').forEach((button) => {
            button.setAttribute('aria-pressed', button.dataset.readerIllustrationStyleChip === style ? 'true' : 'false');
        });
    }

    function setReaderIllustrationStyle(nextStyle) {
        const normalized = nextStyle === 'inline' ? 'inline' : 'spread';
        if (readerState.illustrationStyle === normalized) {
            syncIllustrationStyleControls();
            return;
        }
        readerState.illustrationStyle = normalized;
        try { localStorage.setItem('draftharbor.reader.illustrationStyle', normalized); } catch (_) { /* ignore storage errors */ }
        syncIllustrationStyleControls();
        if (typeof global.clearReaderLayoutCache === 'function') global.clearReaderLayoutCache();
        if (readerState.apiMode && readerState.currentChapter) {
            const locator = typeof global.captureReaderPositionLocator === 'function'
                ? global.captureReaderPositionLocator() : readerState.anchorLocator;
            readerState.anchorLocator = locator || readerState.anchorLocator;
            if (typeof global.renderReaderReading === 'function') global.renderReaderReading({ locator: readerState.anchorLocator });
        }
        syncReaderIllustrationControls();
    }

    function validDocumentIllustrations() {
        const revisionId = String(readerState.activeRevisionId || '').trim();
        return (readerState.illustrations || []).filter((item) => (
            item && item.documentId === readerState.activeDocumentId
            && (!item.revisionId || !revisionId || item.revisionId === revisionId)
        ));
    }

    function readerIllustrationById(illustrationId) {
        return validDocumentIllustrations().find((item) => item.illustrationId === illustrationId) || null;
    }

    function readerInlineIllustrationsForBlock(blockId) {
        if (!readerState.currentChapter || !blockId) return [];
        const chapterId = readerState.currentChapter.chapterId;
        const blockIds = new Set((readerState.currentChapter.blocks || []).map((block) => String(block.blockId)));
        return validDocumentIllustrations().filter((item) => {
            if (item.chapterId !== chapterId) return false;
            const anchorBlockId = item.range?.end?.blockId && blockIds.has(item.range.end.blockId)
                ? item.range.end.blockId
                : item.blockId;
            return anchorBlockId === blockId;
        });
    }

    function readerInlineIllustrationSignature() {
        if (!readerState.currentChapter) return '';
        const chapterId = readerState.currentChapter.chapterId;
        return validDocumentIllustrations()
            .filter((item) => item.chapterId === chapterId)
            .map((item) => `${item.illustrationId}:${item.fit || 'contain'}:${item.caption ? 1 : 0}:${item.displayWidth || ''}:${item.displayHeight || ''}:${item.aspectRatio || ''}`)
            .join('|');
    }

    function maxPagedInlineHeight() {
        const content = document.querySelector('[data-reader-content]');
        const stageHeight = content ? content.clientHeight : 700;
        return Math.max(140, Math.min(440, Math.floor((stageHeight - 150) * 0.66)));
    }

    function applyInlineFigureSizing(frame, item, paged) {
        if (!frame) return;
        const widthPct = Number.isFinite(item?.displayWidth) ? Math.max(30, Math.min(100, item.displayWidth)) : null;
        frame.style.width = widthPct ? `${widthPct}%` : '100%';
        const customHeight = Number.isFinite(item?.displayHeight) ? Math.max(110, Math.min(560, item.displayHeight)) : null;
        if (customHeight) {
            const clamped = paged ? Math.min(customHeight, maxPagedInlineHeight()) : customHeight;
            frame.style.aspectRatio = '';
            frame.style.height = `${clamped}px`;
            frame.style.maxHeight = `${clamped}px`;
        } else if (item?.aspectRatio && item.aspectRatio !== 'auto') {
            frame.style.aspectRatio = String(item.aspectRatio).replace(':', ' / ');
            frame.style.height = 'auto';
            frame.style.maxHeight = paged ? `${maxPagedInlineHeight()}px` : 'clamp(220px, 56vh, 520px)';
        } else {
            frame.style.aspectRatio = '';
            frame.style.height = '';
            frame.style.maxHeight = '';
        }
    }

    function readerPageHasActiveIllustrations(page) {
        if (!page || readerIllustrationStyle() === 'inline' || !readerState.currentChapter) return false;
        const api = global.DraftHarborReaderIllustration;
        if (!api) return false;
        const items = api.activeIllustrationsForPage(
            (readerState.illustrations || []).filter((item) => item.documentId === readerState.activeDocumentId),
            readerState.currentChapter,
            page,
            { revisionId: readerState.activeRevisionId }
        );
        return items.length > 0;
    }

    function readerIllustrationMutationAllowed() {
        return !readerState.focusMode;
    }

    function requestedIllustrations() {
        return readerState.layoutMode === 'illustrated';
    }

    function compactIllustrations() {
        return readerIllustrationStyle() === 'inline' || readerState.effectiveLayoutMode !== 'illustrated' || global.innerWidth <= 760;
    }

    function contextCurrent(context) {
        return context.documentId === readerState.activeDocumentId && context.revisionId === readerState.activeRevisionId;
    }

    function setIllustrationStatus(message, context) {
        if (context && !contextCurrent(context)) return;
        const status = illustrationElements().status;
        if (status) status.textContent = message;
    }

    function visibleFlowPage() {
        const content = document.querySelector('[data-reader-content]');
        const chapter = readerState.currentChapter;
        if (!content || !chapter) return null;
        const bounds = content.getBoundingClientRect();
        const visibleTop = typeof global.readerFlowVisibleTop === 'function'
            ? global.readerFlowVisibleTop(content) : bounds.top + 1;
        const visibleBottom = typeof global.readerFlowVisibleBottom === 'function'
            ? global.readerFlowVisibleBottom(content) : bounds.bottom - 1;
        const nodes = Array.from(content.querySelectorAll('[data-reader-block]')).filter(node => {
            const rect = node.getBoundingClientRect();
            return rect.bottom > visibleTop && rect.top < visibleBottom;
        });
        const segments = nodes.map(node => {
            const block = chapter.blocks.find(item => item.blockId === node.dataset.readerBlock);
            const base = Math.max(0, Number(node.dataset.readerStartOffset) || 0);
            const limit = Math.min(block ? block.text.length : base + node.textContent.length, Number(node.dataset.readerEndOffset) || base + node.textContent.length);
            let startOffset = base;
            let endOffset = limit;
            if (typeof global.readerFlowVisibleOffset === 'function') {
                startOffset = Math.max(base, global.readerFlowVisibleOffset(node, visibleTop));
            }
            if (typeof global.readerFlowVisibleEndOffset === 'function') endOffset = Math.min(limit, global.readerFlowVisibleEndOffset(node, visibleBottom));
            return { blockId: node.dataset.readerBlock, startOffset, endOffset };
        }).filter(segment => segment.endOffset > segment.startOffset);
        if (segments.length) return { segments };
        const locator = typeof global.captureReaderPositionLocator === 'function' ? global.captureReaderPositionLocator() : readerState.anchorLocator;
        const block = locator && chapter.blocks.find(item => item.blockId === locator.blockId);
        if (!block || !block.text.length) return null;
        const startOffset = Math.max(0, Math.min(block.text.length - 1, Number(locator.offset) || 0));
        return { segments: [{ blockId: block.blockId, startOffset, endOffset: Math.min(block.text.length, startOffset + 1) }] };
    }

    function captureIllustrationContext(page) {
        if (!readerState.apiMode || !readerState.activeDocumentId || !readerState.currentChapter) return null;
        const sourcePage = page || (readerState.effectiveLayoutMode === 'flow' ? visibleFlowPage() : readerState.pages?.[readerState.pageIndex]);
        const segments = (sourcePage?.segments || []).filter(segment => segment.type !== 'illustration' && Number(segment.endOffset) > Number(segment.startOffset));
        if (!segments.length) return null;
        const first = segments[0];
        const last = segments[segments.length - 1];
        const block = readerState.currentChapter.blocks.find(item => item.blockId === first.blockId);
        if (!block) return null;
        const range = {
            start: { blockId: first.blockId, offset: Math.max(0, Number(first.startOffset) || 0) },
            end: { blockId: last.blockId, offset: Math.max(0, Number(last.endOffset) || 0) }
        };
        return {
            documentId: readerState.activeDocumentId,
            revisionId: readerState.activeRevisionId,
            chapterId: readerState.activeChapterId,
            blockId: range.start.blockId,
            offset: range.start.offset,
            excerpt: String(block.text || '').slice(range.start.offset, range.start.offset + 80),
            range
        };
    }

    function syncReaderIllustrationReadonlyState() {
        const readOnly = !readerIllustrationMutationAllowed();
        document.querySelectorAll('[data-reader-illustration-dropzone], .desktop-reader-illustration-remove, [data-reader-illustration-compact-add], [data-reader-illustration-viewer-remove], [data-reader-illustration-fit], [data-reader-illustration-caption-edit], [data-reader-illustration-gallery-add]').forEach(control => {
            control.disabled = readOnly || !!readerState.illustrationBusy;
            control.setAttribute('aria-hidden', readOnly ? 'true' : 'false');
            if (control.matches('[data-reader-illustration-viewer-remove], [data-reader-illustration-compact-add], [data-reader-illustration-fit], [data-reader-illustration-gallery-add]')) control.hidden = readOnly;
        });
    }

    function syncReaderIllustrationControls() {
        const elements = illustrationElements();
        const available = !!readerState.apiMode && !!readerState.activeDocumentId && requestedIllustrations() && readerIllustrationMutationAllowed() && !!captureIllustrationContext();
        const bookImages = validDocumentIllustrations();
        const inlineMode = readerIllustrationStyle() === 'inline';
        syncIllustrationStyleControls();
        if (elements.add) {
            elements.add.disabled = !available || !!readerState.illustrationBusy;
            elements.add.textContent = readerState.illustrationBusy ? '正在保存…' : '配图';
        }
        if (elements.galleryOpen) {
            elements.galleryOpen.disabled = !readerState.apiMode || !readerState.activeDocumentId;
            elements.galleryOpen.textContent = bookImages.length ? `图集 (${bookImages.length})` : '图集';
        }
        const showCompactView = !inlineMode && compactIllustrations() && activeImages.length > 0;
        const showCompactAdd = available && (inlineMode || compactIllustrations() || !activeImages.length);
        const showCompactGallery = bookImages.length > 0 && (inlineMode || !activeImages.length || compactIllustrations());
        if (elements.compact) elements.compact.hidden = !requestedIllustrations() || (!showCompactView && !showCompactAdd && !showCompactGallery);
        if (elements.view) {
            elements.view.hidden = !showCompactView;
            elements.view.disabled = !showCompactView;
            elements.view.textContent = `查看配图${activeImages.length ? ` ${activeImages.length}` : ''}`;
        }
        if (elements.compactGallery) {
            elements.compactGallery.hidden = !showCompactGallery;
            elements.compactGallery.textContent = `图集 ${bookImages.length}`;
        }
        syncReaderIllustrationReadonlyState();
        if (elements.compactAdd) {
            elements.compactAdd.hidden = !showCompactAdd;
            elements.compactAdd.disabled = !available || !!readerState.illustrationBusy;
        }
        if (elements.viewer?.open && viewerDocumentId !== readerState.activeDocumentId) closeIllustrationViewer(false);
    }

    function illustrationAssetUrl(item) {
        const params = new URLSearchParams({ documentId: item.documentId || readerState.activeDocumentId, assetId: item.assetId });
        return `/api/reader/illustrations/file?${params.toString()}`;
    }

    function imageLabel(item) {
        return item.caption || item.fileName || '阅读配图';
    }

    function isolateIllustrationInput(node) {
        ['wheel', 'pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'touchstart', 'touchmove', 'touchend', 'touchcancel', 'keydown', 'dblclick'].forEach(type => {
            node.addEventListener(type, event => {
                readerState.wheelTurnAccumulator = 0;
                readerState.pointerGesture = null;
                readerState.pendingPageDelta = 0;
                if (readerState.pageTurnFrame) {
                    global.cancelAnimationFrame(readerState.pageTurnFrame);
                    readerState.pageTurnFrame = null;
                }
                event.stopPropagation();
            });
        });
    }

    function bindImageNavigation(node, move, current, canGesture = () => true, gestureNode = node) {
        let wheelAmount = 0;
        let lastWheel = 0;
        let wheelLocked = false;
        let gesture = null;
        let suppressClickUntil = 0;
        const pointers = new Set();
        node.addEventListener('keydown', event => {
            if (!current() || event.ctrlKey || event.metaKey || event.altKey || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
            event.preventDefault();
            move(event.key === 'ArrowRight' ? 1 : -1);
        });
        gestureNode.addEventListener('wheel', event => {
            const now = performance.now();
            if (!current() || !canGesture() || event.ctrlKey || event.metaKey) {
                wheelAmount = 0;
                wheelLocked = false;
                return;
            }
            event.preventDefault();
            if (now - lastWheel > 220) { wheelAmount = 0; wheelLocked = false; }
            lastWheel = now;
            if (wheelLocked) return;
            const raw = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
            const delta = raw * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? gestureNode.clientHeight : 1);
            if (wheelAmount * delta < 0) wheelAmount = 0;
            wheelAmount += delta;
            if (Math.abs(wheelAmount) < 80) return;
            move(wheelAmount > 0 ? 1 : -1);
            wheelAmount = 0;
            wheelLocked = true;
        }, { passive: false });
        gestureNode.addEventListener('pointerdown', event => {
            if (event.pointerType !== 'touch') return;
            pointers.add(event.pointerId);
            if (pointers.size > 1) { gesture = null; return; }
            if (!current() || !canGesture()) return;
            gesture = { id: event.pointerId, x: event.clientX, y: event.clientY,
                documentId: readerState.activeDocumentId, revisionId: readerState.activeRevisionId };
            try { gestureNode.setPointerCapture(event.pointerId); } catch (_) { /* Synthetic or cancelled pointer. */ }
        });
        gestureNode.addEventListener('pointermove', event => {
            if (!gesture || gesture.id !== event.pointerId || !current() || !canGesture()) return;
            const dx = event.clientX - gesture.x;
            const dy = event.clientY - gesture.y;
            if (Math.abs(dx) > 16 && Math.abs(dx) > Math.abs(dy) * 1.2) event.preventDefault();
        }, { passive: false });
        const finish = event => {
            const started = gesture;
            gesture = null;
            pointers.delete(event.pointerId);
            if (event.type === 'pointercancel' || !started || started.id !== event.pointerId || pointers.size
                || !current() || !canGesture() || started.documentId !== readerState.activeDocumentId || started.revisionId !== readerState.activeRevisionId) return;
            const dx = event.clientX - started.x;
            const dy = event.clientY - started.y;
            if (Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
            event.preventDefault();
            move(dx < 0 ? 1 : -1);
            suppressClickUntil = performance.now() + 400;
        };
        gestureNode.addEventListener('pointerup', finish);
        gestureNode.addEventListener('pointercancel', finish);
        gestureNode.addEventListener('lostpointercapture', () => { gesture = null; });
        gestureNode.addEventListener('click', event => {
            if (event.detail > 0 && performance.now() < suppressClickUntil) {
                suppressClickUntil = 0;
                event.preventDefault();
                event.stopImmediatePropagation();
            }
        }, true);
        return () => {
            wheelAmount = 0;
            lastWheel = 0;
            wheelLocked = false;
            gesture = null;
            pointers.clear();
            suppressClickUntil = 0;
        };
    }

    function fillImageThumbnails(strip, images, select) {
        if (!strip) return;
        strip.hidden = images.length < 2;
        strip.replaceChildren();
        const context = { documentId: readerState.activeDocumentId, revisionId: readerState.activeRevisionId };
        images.forEach((item, index) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'desktop-reader-illustration-thumbnail';
            button.dataset.readerIllustrationThumbnail = item.illustrationId;
            button.setAttribute('aria-label', `配图 ${index + 1}：${imageLabel(item)}`);
            const image = document.createElement('img');
            image.alt = '';
            image.loading = 'lazy';
            image.decoding = 'async';
            image.src = illustrationAssetUrl(item);
            button.appendChild(image);
            button.addEventListener('click', () => {
                if (button.isConnected && strip.contains(button) && contextCurrent(context)) select(index);
            });
            strip.appendChild(button);
        });
    }

    function syncImageThumbnails(strip, id) {
        if (!strip) return;
        strip.querySelectorAll('[data-reader-illustration-thumbnail]').forEach(button => {
            const selected = button.dataset.readerIllustrationThumbnail === id;
            button.setAttribute('aria-current', selected ? 'true' : 'false');
            if (!selected) return;
            const bounds = button.getBoundingClientRect();
            const viewport = strip.getBoundingClientRect();
            if (bounds.left < viewport.left) strip.scrollLeft += bounds.left - viewport.left;
            else if (bounds.right > viewport.right) strip.scrollLeft += bounds.right - viewport.right;
        });
    }

    function showImage(image, status, retry, item) {
        status.textContent = '正在载入图片…';
        retry.hidden = true;
        image.alt = imageLabel(item);
        image.dataset.readerIllustrationId = item.illustrationId;
        image.hidden = false;
        image.onload = () => { status.textContent = ''; image.hidden = false; };
        image.onerror = () => { image.hidden = true; status.textContent = '图片加载失败。'; retry.hidden = false; };
        const url = illustrationAssetUrl(item);
        retry.onclick = () => { image.src = ''; image.src = url; status.textContent = '正在载入图片…'; retry.hidden = true; };
        image.src = url;
    }

    function selectActiveImages(page) {
        const api = global.DraftHarborReaderIllustration;
        if (presentationDocumentId !== readerState.activeDocumentId) selectedImageId = '';
        presentationDocumentId = readerState.activeDocumentId;
        activeImages = api && readerState.currentChapter && page
            ? api.activeIllustrationsForPage((readerState.illustrations || []).filter(item => item.documentId === readerState.activeDocumentId), readerState.currentChapter, page, { revisionId: readerState.activeRevisionId }) : [];
        if (!activeImages.some(item => item.illustrationId === selectedImageId)) selectedImageId = activeImages[0]?.illustrationId || '';
        return activeImages;
    }

    function chooseFiles(page) {
        if (!readerIllustrationMutationAllowed() || readerState.illustrationBusy) return;
        uploadContext = captureIllustrationContext(page);
        if (uploadContext) illustrationElements().file?.click();
    }

    function bindIllustrationDropTarget(node, page) {
        node.addEventListener('dragover', event => {
            if (!readerIllustrationMutationAllowed()) return;
            event.preventDefault();
            event.stopPropagation();
            if (!readerState.illustrationBusy) node.classList.add('is-reader-dragover');
        });
        node.addEventListener('dragleave', () => node.classList.remove('is-reader-dragover'));
        node.addEventListener('drop', async event => {
            event.preventDefault();
            event.stopPropagation();
            node.classList.remove('is-reader-dragover');
            await importReaderIllustrationFiles(event.dataTransfer?.files, captureIllustrationContext(page));
        });
    }

    function createReaderInlineIllustrationProbeNode(item) {
        const figure = document.createElement('figure');
        figure.className = 'desktop-reader-inline-figure is-paged';
        figure.setAttribute('aria-hidden', 'true');
        const frame = document.createElement('div');
        frame.className = 'desktop-reader-inline-frame';
        applyInlineFigureSizing(frame, item, true);
        figure.appendChild(frame);
        if (item?.caption) {
            const caption = document.createElement('figcaption');
            caption.className = 'desktop-reader-inline-caption';
            caption.textContent = item.caption;
            figure.appendChild(caption);
        }
        return figure;
    }

    function attachInlineResizeHandle(figure, frame, badge, item, mode, paged) {
        const handle = document.createElement('button');
        handle.type = 'button';
        handle.className = `desktop-reader-inline-resize is-${mode}`;
        handle.dataset.readerInlineResize = mode;
        const labels = {
            width: '左右拖动调整宽度（双击还原）',
            height: '上下拖动调整高度（双击还原）',
            both: '拖动同时调整宽高（双击还原）'
        };
        handle.title = labels[mode] || '拖动调整尺寸';
        handle.setAttribute('aria-label', handle.title);
        handle.addEventListener('dblclick', (event) => {
            event.preventDefault();
            event.stopPropagation();
            if (!readerIllustrationMutationAllowed()) return;
            updateReaderIllustration(item, { displayWidth: null, displayHeight: null, aspectRatio: 'auto' });
        });
        handle.addEventListener('pointerdown', (event) => {
            if (event.button !== 0 || !readerIllustrationMutationAllowed() || mutation) return;
            event.preventDefault();
            event.stopPropagation();
            const startRect = frame.getBoundingClientRect();
            const parentWidth = Math.max(180, figure.getBoundingClientRect().width);
            const startX = event.clientX;
            const startY = event.clientY;
            const maxHeight = paged ? maxPagedInlineHeight() : 560;
            let nextWidth = Number.isFinite(item.displayWidth)
                ? item.displayWidth
                : Math.round((startRect.width / parentWidth) * 100);
            let nextHeight = Math.round(startRect.height);
            let changed = false;
            figure.classList.add('is-resizing');
            badge.hidden = false;
            badge.textContent = `${nextWidth}% × ${nextHeight}px`;
            try { handle.setPointerCapture(event.pointerId); } catch (_) { /* ignore */ }
            const onMove = (moveEvent) => {
                if (moveEvent.pointerId !== event.pointerId) return;
                moveEvent.preventDefault();
                const dx = moveEvent.clientX - startX;
                const dy = moveEvent.clientY - startY;
                if (mode === 'width' || mode === 'both') {
                    const widthPx = startRect.width + dx * 2;
                    nextWidth = Math.round(Math.max(30, Math.min(100, (widthPx / parentWidth) * 100)));
                    frame.style.width = `${nextWidth}%`;
                    changed = true;
                }
                if (mode === 'height' || mode === 'both') {
                    nextHeight = Math.round(Math.max(110, Math.min(maxHeight, startRect.height + dy)));
                    frame.style.aspectRatio = '';
                    frame.style.height = `${nextHeight}px`;
                    frame.style.maxHeight = `${nextHeight}px`;
                    changed = true;
                }
                badge.textContent = `${nextWidth}% × ${Math.round(frame.getBoundingClientRect().height)}px`;
            };
            const finish = (endEvent) => {
                if (endEvent.pointerId !== event.pointerId) return;
                global.removeEventListener('pointermove', onMove, true);
                global.removeEventListener('pointerup', finish, true);
                global.removeEventListener('pointercancel', finish, true);
                figure.classList.remove('is-resizing');
                badge.hidden = true;
                if (endEvent.type === 'pointercancel' || !changed) {
                    applyInlineFigureSizing(frame, item, paged);
                    return;
                }
                const patch = {};
                if (mode === 'width' || mode === 'both') patch.displayWidth = nextWidth;
                if (mode === 'height' || mode === 'both') {
                    patch.displayHeight = nextHeight;
                    patch.aspectRatio = 'auto';
                }
                updateReaderIllustration(item, patch);
            };
            global.addEventListener('pointermove', onMove, true);
            global.addEventListener('pointerup', finish, true);
            global.addEventListener('pointercancel', finish, true);
        });
        return handle;
    }

    function createReaderInlineIllustrationNode(item, options = {}) {
        const paged = !!options.paged;
        const figure = document.createElement('figure');
        figure.className = `desktop-reader-inline-figure${paged ? ' is-paged' : ''}`;
        figure.dataset.readerIllustrationInline = item.illustrationId;
        figure.dataset.readerIllustrationInput = '';
        figure.dataset.fit = item.fit === 'cover' ? 'cover' : 'contain';
        isolateIllustrationInput(figure);

        const frame = document.createElement('div');
        frame.className = 'desktop-reader-inline-frame';
        applyInlineFigureSizing(frame, item, paged);

        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'desktop-reader-inline-button';
        button.setAttribute('aria-label', `放大插图：${imageLabel(item)}`);
        const image = document.createElement('img');
        image.alt = imageLabel(item);
        image.loading = 'eager';
        image.decoding = 'sync';
        image.src = illustrationAssetUrl(item);
        button.appendChild(image);
        button.addEventListener('click', () => {
            if (figure.classList.contains('is-resizing')) return;
            const chapterImages = validDocumentIllustrations().filter((entry) => entry.chapterId === item.chapterId);
            const list = chapterImages.length ? chapterImages : [item];
            const index = Math.max(0, list.findIndex((entry) => entry.illustrationId === item.illustrationId));
            openIllustrationViewer(list, index, button);
        });
        frame.appendChild(button);

        const actions = document.createElement('div');
        actions.className = 'desktop-reader-inline-actions';
        const fitBtn = document.createElement('button');
        fitBtn.type = 'button';
        fitBtn.className = 'desktop-reader-tool';
        fitBtn.dataset.readerIllustrationFit = '';
        fitBtn.textContent = item.fit === 'cover' ? '完整' : '满幅';
        fitBtn.title = item.fit === 'cover' ? '切换为完整显示' : '切换为满幅裁剪';
        fitBtn.addEventListener('click', (event) => {
            event.stopPropagation();
            updateReaderIllustration(item, { fit: item.fit === 'cover' ? 'contain' : 'cover' });
        });
        const ratioOrder = ['auto', '16:9', '4:3', '1:1', '3:4'];
        const ratioBtn = document.createElement('button');
        ratioBtn.type = 'button';
        ratioBtn.className = 'desktop-reader-tool';
        ratioBtn.dataset.readerIllustrationRatio = '';
        ratioBtn.textContent = item.aspectRatio ? `比例 ${item.aspectRatio}` : '比例';
        ratioBtn.title = '切换画框比例（自适应 / 16:9 / 4:3 / 1:1 / 3:4）';
        ratioBtn.addEventListener('click', (event) => {
            event.stopPropagation();
            const currentRatio = item.aspectRatio || 'auto';
            const nextRatio = ratioOrder[(ratioOrder.indexOf(currentRatio) + 1) % ratioOrder.length];
            const patch = { aspectRatio: nextRatio, displayHeight: null };
            if (nextRatio !== 'auto' && item.fit !== 'cover') patch.fit = 'cover';
            updateReaderIllustration(item, patch);
        });
        const captionBtn = document.createElement('button');
        captionBtn.type = 'button';
        captionBtn.className = 'desktop-reader-tool';
        captionBtn.dataset.readerIllustrationCaptionEdit = '';
        captionBtn.textContent = '图注';
        captionBtn.addEventListener('click', (event) => {
            event.stopPropagation();
            promptEditIllustrationCaption(item);
        });
        const hasCustomSize = Number.isFinite(item.displayWidth) || Number.isFinite(item.displayHeight) || !!item.aspectRatio;
        const resetBtn = document.createElement('button');
        resetBtn.type = 'button';
        resetBtn.className = 'desktop-reader-tool';
        resetBtn.textContent = '还原';
        resetBtn.hidden = !hasCustomSize;
        resetBtn.addEventListener('click', (event) => {
            event.stopPropagation();
            updateReaderIllustration(item, { displayWidth: null, displayHeight: null, aspectRatio: 'auto' });
        });
        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'desktop-reader-tool desktop-reader-illustration-remove';
        removeBtn.dataset.readerIllustrationRemove = '';
        removeBtn.textContent = '移除';
        removeBtn.addEventListener('click', (event) => {
            event.stopPropagation();
            removeReaderIllustration(item);
        });
        actions.append(fitBtn, ratioBtn, captionBtn, resetBtn, removeBtn);

        const sizeBadge = document.createElement('span');
        sizeBadge.className = 'desktop-reader-inline-size-badge';
        sizeBadge.hidden = true;

        frame.append(
            actions,
            sizeBadge,
            attachInlineResizeHandle(figure, frame, sizeBadge, item, 'width', paged),
            attachInlineResizeHandle(figure, frame, sizeBadge, item, 'height', paged),
            attachInlineResizeHandle(figure, frame, sizeBadge, item, 'both', paged)
        );
        figure.appendChild(frame);

        if (item.caption) {
            const caption = document.createElement('figcaption');
            caption.className = 'desktop-reader-inline-caption';
            caption.textContent = item.caption;
            caption.addEventListener('click', () => {
                if (readerIllustrationMutationAllowed()) promptEditIllustrationCaption(item);
            });
            figure.appendChild(caption);
        }
        return figure;
    }

    function promptEditIllustrationCaption(item) {
        if (!item || !readerIllustrationMutationAllowed() || mutation) return;
        const next = global.prompt('编辑插图图注（留空则隐藏图注）', item.caption || '');
        if (next === null) return;
        const cleaned = String(next).trim().slice(0, 240);
        if (cleaned === (item.caption || '')) return;
        updateReaderIllustration(item, { caption: cleaned });
    }

    function createReaderIllustrationPane(page) {
        const images = selectActiveImages(page);
        if (!images.length) return null;
        const pane = document.createElement('aside');
        pane.className = 'desktop-reader-illustration-pane';
        pane.dataset.readerIllustrationPane = '';
        pane.dataset.readerIllustrationInput = '';
        pane.dataset.readerIllustrationLone = images.length <= 1 ? 'true' : 'false';
        pane.setAttribute('aria-label', '当前阅读配图');
        pane.tabIndex = 0;
        const context = { documentId: readerState.activeDocumentId, revisionId: readerState.activeRevisionId };
        const current = () => pane.isConnected && contextCurrent(context);
        isolateIllustrationInput(pane);
        bindIllustrationDropTarget(pane, page);

        const stageWrap = document.createElement('div');
        stageWrap.className = 'desktop-reader-illustration-stage';
        const stage = document.createElement('button');
        stage.type = 'button';
        stage.className = 'desktop-reader-illustration-image-button';
        stage.dataset.readerIllustrationOpen = '';
        stage.setAttribute('aria-label', '放大当前配图');
        const image = document.createElement('img');
        image.dataset.readerIllustrationMain = '';
        image.loading = 'eager';
        image.decoding = 'sync';
        stage.appendChild(image);

        const edgePrev = document.createElement('button');
        edgePrev.type = 'button';
        edgePrev.className = 'desktop-reader-illustration-edge-nav is-prev';
        edgePrev.tabIndex = -1;
        edgePrev.setAttribute('aria-hidden', 'true');
        edgePrev.textContent = '‹';
        const edgeNext = document.createElement('button');
        edgeNext.type = 'button';
        edgeNext.className = 'desktop-reader-illustration-edge-nav is-next';
        edgeNext.tabIndex = -1;
        edgeNext.setAttribute('aria-hidden', 'true');
        edgeNext.textContent = '›';
        stageWrap.append(stage, edgePrev, edgeNext);

        const captionBar = document.createElement('button');
        captionBar.type = 'button';
        captionBar.className = 'desktop-reader-illustration-caption-bar';
        captionBar.dataset.readerIllustrationCaptionEdit = '';

        const status = document.createElement('span');
        status.className = 'desktop-reader-illustration-image-status';
        status.setAttribute('aria-live', 'polite');
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.textContent = '重试';
        retry.hidden = true;
        retry.className = 'desktop-reader-tool';
        const controls = document.createElement('div');
        controls.className = 'desktop-reader-illustration-controls';
        const thumbnails = document.createElement('div');
        thumbnails.className = 'desktop-reader-illustration-thumbnails';
        thumbnails.dataset.readerIllustrationThumbnails = '';
        thumbnails.setAttribute('aria-label', '配图缩略图');
        const makeButton = (hook, label) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'desktop-reader-tool';
            button.dataset[hook] = '';
            button.textContent = label;
            return button;
        };
        const previous = makeButton('readerIllustrationPrev', '上一张');
        const count = document.createElement('span');
        count.dataset.readerIllustrationCount = '';
        count.setAttribute('aria-live', 'polite');
        const next = makeButton('readerIllustrationNext', '下一张');
        const fitButton = makeButton('readerIllustrationFit', '满幅');
        const galleryButton = makeButton('readerIllustrationGallery', '图集');
        const add = makeButton('readerIllustrationDropzone', '添加');
        add.classList.add('desktop-reader-illustration-dropzone');
        const remove = makeButton('readerIllustrationRemove', '移除');
        remove.classList.add('desktop-reader-illustration-remove');
        const render = () => {
            const index = Math.max(0, images.findIndex(item => item.illustrationId === selectedImageId));
            const item = images[index];
            const fitMode = item.fit === 'cover' ? 'cover' : 'contain';
            stageWrap.dataset.fit = fitMode;
            previous.disabled = index === 0;
            next.disabled = index === images.length - 1;
            edgePrev.hidden = images.length <= 1 || index === 0;
            edgeNext.hidden = images.length <= 1 || index === images.length - 1;
            count.textContent = `${index + 1} / ${images.length}`;
            fitButton.textContent = fitMode === 'cover' ? '完整' : '满幅';
            fitButton.title = fitMode === 'cover' ? '切换为完整居中显示' : '切换为满幅画页显示';
            const readOnly = !readerIllustrationMutationAllowed();
            captionBar.textContent = item.caption || (readOnly ? '' : '点击添加图注…');
            captionBar.classList.toggle('is-placeholder', !item.caption);
            captionBar.hidden = readOnly && !item.caption;
            captionBar.disabled = readOnly || !!readerState.illustrationBusy;
            remove.setAttribute('aria-label', `移除配图 ${imageLabel(item)}`);
            showImage(image, status, retry, item);
            syncImageThumbnails(thumbnails, item.illustrationId);
            stage.onclick = () => { if (current()) openIllustrationViewer(images, index, stage); };
            fitButton.onclick = () => { if (current()) updateReaderIllustration(item, { fit: fitMode === 'cover' ? 'contain' : 'cover' }); };
            captionBar.onclick = () => { if (current()) promptEditIllustrationCaption(item); };
            galleryButton.onclick = () => { if (current()) openIllustrationGallery(galleryButton); };
            remove.onclick = () => { if (current()) removeReaderIllustration(item); };
        };
        const select = index => {
            if (!current() || index < 0 || index >= images.length || images[index].illustrationId === selectedImageId) return false;
            const focused = document.activeElement;
            selectedImageId = images[index].illustrationId;
            render();
            if ((focused === previous || focused === next) && focused.disabled && document.activeElement !== focused) {
                stage.focus({ preventScroll: true });
            }
            return true;
        };
        const move = delta => select(images.findIndex(item => item.illustrationId === selectedImageId) + delta);
        previous.onclick = () => move(-1);
        next.onclick = () => move(1);
        edgePrev.onclick = (event) => { event.stopPropagation(); move(-1); };
        edgeNext.onclick = (event) => { event.stopPropagation(); move(1); };
        fillImageThumbnails(thumbnails, images, select);
        bindImageNavigation(pane, move, current);
        renderActivePane = () => { if (current()) render(); };
        add.onclick = () => chooseFiles(page);
        controls.append(previous, count, next, fitButton, galleryButton, add, remove);
        pane.append(stageWrap, captionBar, status, retry, thumbnails, controls);
        render();
        global.requestAnimationFrame(() => {
            if (current()) syncImageThumbnails(thumbnails, selectedImageId);
        });
        return pane;
    }

    function refreshReaderIllustrationFlow() {
        if (readerState.effectiveLayoutMode !== 'flow') return;
        selectActiveImages(requestedIllustrations() ? visibleFlowPage() : null);
        syncReaderIllustrationControls();
    }

    function appendReaderIllustrationPane(deck, page, effectiveMode) {
        if (!requestedIllustrations()) {
            delete deck.dataset.readerIllustrations;
            selectActiveImages(null);
            syncReaderIllustrationControls();
            return 0;
        }
        if (readerIllustrationStyle() === 'inline') {
            deck.dataset.readerIllustrations = 'inline';
            selectActiveImages(page);
            syncReaderIllustrationControls();
            return activeImages.length;
        }
        const images = selectActiveImages(page);
        deck.dataset.readerIllustrations = images.length ? 'active' : 'empty';
        if (effectiveMode === 'illustrated') {
            const pane = createReaderIllustrationPane(page);
            if (pane) deck.appendChild(pane);
        }
        syncReaderIllustrationControls();
        return images.length;
    }

    function applyViewerZoom() {
        const dialog = illustrationElements().viewer;
        const image = dialog?.querySelector('[data-reader-illustration-viewer-image]');
        const viewport = dialog?.querySelector('[data-reader-illustration-viewer-viewport]');
        const scale = dialog?.querySelector('[data-reader-illustration-zoom-value]');
        if (!image || !viewport) return;
        const width = Math.max(1, viewport.clientWidth - 24);
        const height = Math.max(1, viewport.clientHeight - 24);
        const fit = Math.min(width / (image.naturalWidth || 1), height / (image.naturalHeight || 1));
        image.style.width = `${Math.max(1, (image.naturalWidth || width) * fit * viewerZoom)}px`;
        image.style.height = 'auto';
        viewport.style.touchAction = viewerZoom <= 1 ? 'pan-y' : 'auto';
        viewport.classList.toggle('is-zoomed', viewerZoom > 1.01);
        if (scale) scale.textContent = `${Math.round(viewerZoom * 100)}%`;
    }

    function renderIllustrationViewer() {
        const dialog = illustrationElements().viewer;
        const item = viewerImages[viewerIndex];
        if (!dialog || !item) return;
        selectedImageId = item.illustrationId;
        renderActivePane?.();
        const thumbnails = dialog.querySelector('[data-reader-illustration-viewer-thumbnails]');
        syncImageThumbnails(thumbnails, item.illustrationId);
        const image = dialog.querySelector('[data-reader-illustration-viewer-image]');
        const status = dialog.querySelector('[data-reader-illustration-viewer-status]');
        const retry = dialog.querySelector('[data-reader-illustration-viewer-retry]');
        dialog.querySelector('[data-reader-illustration-viewer-count]').textContent = `${viewerIndex + 1} / ${viewerImages.length}`;
        dialog.querySelector('[data-reader-illustration-viewer-prev]').disabled = viewerIndex === 0;
        dialog.querySelector('[data-reader-illustration-viewer-next]').disabled = viewerIndex === viewerImages.length - 1;
        dialog.querySelector('[data-reader-illustration-viewer-caption]').textContent = imageLabel(item);
        const remove = dialog.querySelector('[data-reader-illustration-viewer-remove]');
        remove.disabled = !readerIllustrationMutationAllowed() || !!readerState.illustrationBusy;
        remove.hidden = !readerIllustrationMutationAllowed();
        remove.onclick = () => removeReaderIllustration(item);
        viewerZoom = 1;
        showImage(image, status, retry, item);
        const loaded = image.onload;
        image.onload = () => { loaded(); applyViewerZoom(); };
        applyViewerZoom();
        dialog.querySelector('[data-reader-illustration-viewer-viewport]').scrollTo(0, 0);
    }

    function openIllustrationViewer(images = activeImages, index = 0, trigger = document.activeElement) {
        const dialog = illustrationElements().viewer;
        if (!dialog || !images.length) return;
        const theme = document.querySelector('[data-reader-theme-panel]');
        if (theme) {
            const style = getComputedStyle(theme);
            ['--reader-page', '--reader-text', '--reader-line', '--reader-mutedText', '--reader-accent'].forEach(name => dialog.style.setProperty(name, style.getPropertyValue(name)));
        }
        viewerImages = [...images];
        viewerIndex = Math.max(0, Math.min(images.length - 1, index));
        viewerDocumentId = readerState.activeDocumentId;
        viewerRevisionId = readerState.activeRevisionId;
        viewerReturnFocus = trigger;
        resetViewerNavigation();
        fillImageThumbnails(dialog.querySelector('[data-reader-illustration-viewer-thumbnails]'), viewerImages, selectViewerImage);
        renderIllustrationViewer();
        if (!dialog.open) dialog.showModal();
        applyViewerZoom();
        syncImageThumbnails(dialog.querySelector('[data-reader-illustration-viewer-thumbnails]'), selectedImageId);
        dialog.querySelector('[data-reader-illustration-viewer-close]')?.focus();
    }

    function viewerContextCurrent() {
        return !!illustrationElements().viewer?.open && viewerDocumentId === readerState.activeDocumentId && viewerRevisionId === readerState.activeRevisionId;
    }

    function selectViewerImage(index) {
        if (!viewerContextCurrent() || index < 0 || index >= viewerImages.length || index === viewerIndex) return false;
        const dialog = illustrationElements().viewer;
        const focused = document.activeElement;
        const navigationFocused = focused === dialog.querySelector('[data-reader-illustration-viewer-prev]')
            || focused === dialog.querySelector('[data-reader-illustration-viewer-next]');
        viewerIndex = index;
        renderIllustrationViewer();
        if (navigationFocused && focused.disabled && document.activeElement !== focused) {
            dialog.querySelector('[data-reader-illustration-viewer-viewport]')?.focus({ preventScroll: true });
        }
        return true;
    }

    function closeIllustrationViewer(restoreFocus = true) {
        const dialog = illustrationElements().viewer;
        let target = viewerReturnFocus;
        const sameContext = viewerDocumentId === readerState.activeDocumentId && viewerRevisionId === readerState.activeRevisionId;
        if (restoreFocus && sameContext && !target?.isConnected) {
            const hook = target?.matches('[data-reader-illustration-open]') ? '[data-reader-illustration-open]'
                : target?.matches('[data-reader-illustration-view]') ? '[data-reader-illustration-view]' : '';
            if (hook) target = document.querySelector(hook);
        }
        viewerReturnFocus = null;
        resetViewerNavigation();
        if (dialog?.open) dialog.close();
        if (!restoreFocus || !sameContext) return;
        if (target?.isConnected && !target.disabled) target.focus({ preventScroll: true });
        else document.querySelector('[data-reader-content]')?.focus({ preventScroll: true });
    }

    async function loadReaderIllustrationDocument(documentId) {
        if (documentId !== readerState.activeDocumentId) return;
        const requestId = ++loadRequestId;
        const revisionId = readerState.activeRevisionId;
        readerState.illustrationRecord = null;
        readerState.illustrations = [];
        readerState.illustrationAnchor = null;
        selectActiveImages(null);
        syncReaderIllustrationControls();
        if (!documentId) return;
        while (requestId === loadRequestId && contextCurrent({ documentId, revisionId })) {
            const changeVersion = documentChanges.get(documentId) || 0;
            const payload = await global.readerApi(`/api/reader/illustrations?documentId=${encodeURIComponent(documentId)}`);
            if (requestId !== loadRequestId || !contextCurrent({ documentId, revisionId })) return;
            if (changeVersion !== (documentChanges.get(documentId) || 0)) continue;
            readerState.illustrationRecord = payload.record;
            readerState.illustrations = payload.record?.illustrations || [];
            prewarmIllustrationAssets(readerState.illustrations);
            syncReaderIllustrationControls();
            return;
        }
    }

    function fileAsBase64(file) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.addEventListener('load', () => resolve(String(reader.result || '').split(',')[1] || ''), { once: true });
            reader.addEventListener('error', () => reject(reader.error || new Error('图片读取失败')), { once: true });
            reader.readAsDataURL(file);
        });
    }

    function refreshIllustrationPresentation() {
        if (typeof global.clearReaderLayoutCache === 'function' && readerIllustrationStyle() === 'inline') {
            global.clearReaderLayoutCache();
        }
        if (readerState.effectiveLayoutMode === 'flow') {
            if (readerIllustrationStyle() === 'inline' && typeof global.renderReaderReading === 'function') {
                global.renderReaderReading({ locator: readerState.anchorLocator, preserveFlowRatio: true });
                return;
            }
            refreshReaderIllustrationFlow();
            return;
        }
        if (typeof global.renderReaderReading === 'function') global.renderReaderReading({ locator: readerState.anchorLocator });
    }

    async function updateReaderIllustration(item, patch) {
        if (!item || !readerIllustrationMutationAllowed() || mutation) return;
        const context = { documentId: readerState.activeDocumentId, revisionId: readerState.activeRevisionId };
        const operation = {};
        mutation = operation;
        readerState.illustrationBusy = true;
        syncReaderIllustrationControls();
        try {
            const payload = await global.readerApi('/api/reader/illustrations/update', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ documentId: context.documentId, illustrationId: item.illustrationId, patch })
            });
            documentChanges.set(context.documentId, (documentChanges.get(context.documentId) || 0) + 1);
            if (!contextCurrent(context)) return;
            readerState.illustrationRecord = payload.record;
            readerState.illustrations = payload.record?.illustrations || [];
            if (payload.illustration) {
                viewerImages = viewerImages.map((entry) => entry.illustrationId === payload.illustration.illustrationId ? payload.illustration : entry);
            }
            refreshIllustrationPresentation();
            if (illustrationElements().viewer?.open) renderIllustrationViewer();
            setIllustrationStatus('配图信息已更新。', context);
        } catch (error) {
            setIllustrationStatus(`更新配图失败：${error.message || error}`, context);
        } finally {
            if (mutation === operation) mutation = null;
            readerState.illustrationBusy = false;
            syncReaderIllustrationControls();
        }
    }

    function openIllustrationGallery(trigger = document.activeElement) {
        const dialog = illustrationElements().gallery;
        if (!dialog || !readerState.apiMode || !readerState.activeDocumentId) return;
        const theme = document.querySelector('[data-reader-theme-panel]');
        if (theme) {
            const style = getComputedStyle(theme);
            ['--reader-page', '--reader-chrome', '--reader-control', '--reader-text', '--reader-line', '--reader-mutedText', '--reader-accent'].forEach((name) => {
                dialog.style.setProperty(name, style.getPropertyValue(name));
            });
        }
        const grid = dialog.querySelector('[data-reader-illustration-gallery-grid]');
        const summary = dialog.querySelector('[data-reader-illustration-gallery-summary]');
        const addBtn = dialog.querySelector('[data-reader-illustration-gallery-add]');
        const items = validDocumentIllustrations();
        const chapterNames = new Map((readerState.contents || []).map((chapter, idx) => [chapter.chapterId, chapter.title || `第 ${idx + 1} 章`]));
        if (summary) {
            summary.textContent = items.length
                ? `全书共 ${items.length} 张配图，点击任意卡片可直达对应正文位置。`
                : '当前书籍还没有配图，可在阅读页点击「配图」、拖拽图片或按 Ctrl+V 直接粘贴。';
        }
        if (addBtn) {
            addBtn.hidden = !readerIllustrationMutationAllowed();
            addBtn.disabled = !readerIllustrationMutationAllowed() || !requestedIllustrations() || !captureIllustrationContext();
        }
        if (grid) {
            grid.replaceChildren();
            if (!items.length) {
                const empty = document.createElement('p');
                empty.className = 'desktop-reader-illustration-gallery-empty';
                empty.textContent = '暂无配图。切换到「带图阅读」后即可粘贴、拖拽或选择图片。';
                grid.appendChild(empty);
            } else {
                items.forEach((item, index) => {
                    const card = document.createElement('button');
                    card.type = 'button';
                    card.className = 'desktop-reader-illustration-gallery-card';
                    const thumbWrap = document.createElement('div');
                    thumbWrap.className = 'desktop-reader-illustration-gallery-thumb';
                    const img = document.createElement('img');
                    img.loading = 'lazy';
                    img.decoding = 'async';
                    img.alt = imageLabel(item);
                    img.src = illustrationAssetUrl(item);
                    thumbWrap.appendChild(img);
                    const meta = document.createElement('div');
                    meta.className = 'desktop-reader-illustration-gallery-meta';
                    const title = document.createElement('strong');
                    title.textContent = item.caption || `配图 ${index + 1} · ${item.fileName || ''}`;
                    const chapter = document.createElement('span');
                    chapter.textContent = chapterNames.get(item.chapterId) || '未知章节';
                    const excerpt = document.createElement('small');
                    excerpt.textContent = item.excerpt || '';
                    meta.append(title, chapter, excerpt);
                    card.append(thumbWrap, meta);
                    card.addEventListener('click', async () => {
                        dialog.close();
                        await navigateToIllustration(item);
                    });
                    grid.appendChild(card);
                });
            }
        }
        dialog._returnFocus = trigger;
        if (!dialog.open) dialog.showModal();
        dialog.querySelector('[data-reader-illustration-gallery-close]')?.focus();
    }

    async function navigateToIllustration(item) {
        if (!item || !readerState.apiMode) return;
        selectedImageId = item.illustrationId;
        if (readerState.layoutMode !== 'illustrated') {
            readerState.layoutMode = 'illustrated';
            if (typeof global.syncReaderSettingsControls === 'function') global.syncReaderSettingsControls();
        }
        const targetBlockId = item.range?.start?.blockId || item.blockId;
        const targetOffset = item.range?.start?.offset || item.offset || 0;
        if (item.chapterId && item.chapterId !== readerState.activeChapterId && typeof global.loadReaderWorkspaceChapter === 'function') {
            const token = typeof global.startReaderNavigation === 'function' ? global.startReaderNavigation() : undefined;
            await global.loadReaderWorkspaceChapter(item.chapterId, null, token);
        }
        const locator = typeof global.createReaderLocatorAt === 'function'
            ? global.createReaderLocatorAt(targetBlockId, targetOffset)
            : null;
        readerState.anchorLocator = locator || readerState.anchorLocator;
        if (typeof global.renderReaderReading === 'function') global.renderReaderReading({ locator: readerState.anchorLocator });
        if (typeof global.updateReaderWorkspaceProgress === 'function') global.updateReaderWorkspaceProgress();
    }

    async function importReaderIllustrationFiles(files, context = captureIllustrationContext()) {
        if (!readerIllustrationMutationAllowed() || mutation || !context) return;
        const list = Array.from(files || []);
        if (!list.length) return;
        const frozen = structuredClone(context);
        const operation = {};
        mutation = operation;
        readerState.illustrationBusy = true;
        syncReaderIllustrationControls();
        let saved = 0;
        let errorMessage = '';
        try {
            for (const file of list) {
                const bytes = await fileAsBase64(file);
                const payload = await global.readerApi('/api/reader/illustrations', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ illustration: { ...frozen, fileName: file.name, bytes } })
                });
                saved += 1;
                documentChanges.set(frozen.documentId, (documentChanges.get(frozen.documentId) || 0) + 1);
                if (!contextCurrent(frozen)) continue;
                readerState.illustrationRecord = payload.record;
                readerState.illustrations = payload.record?.illustrations || [];
            }
            if (contextCurrent(frozen)) refreshIllustrationPresentation();
        } catch (error) {
            errorMessage = error.message || String(error);
            if (contextCurrent(frozen) && saved) refreshIllustrationPresentation();
        } finally {
            if (mutation === operation) mutation = null;
            readerState.illustrationBusy = false;
            syncReaderIllustrationControls();
            setIllustrationStatus(errorMessage ? `已保存 ${saved} 张，配图保存失败：${errorMessage}` : `已添加 ${saved} 张配图。`, frozen);
        }
    }

    async function removeReaderIllustration(item) {
        if (!readerIllustrationMutationAllowed() || mutation) return;
        if (!global.confirm(`移除配图“${imageLabel(item)}”？`)) return;
        const context = { documentId: readerState.activeDocumentId, revisionId: readerState.activeRevisionId };
        const operation = {};
        mutation = operation;
        readerState.illustrationBusy = true;
        syncReaderIllustrationControls();
        try {
            const payload = await global.readerApi('/api/reader/illustrations/delete', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ documentId: context.documentId, illustrationId: item.illustrationId })
            });
            documentChanges.set(context.documentId, (documentChanges.get(context.documentId) || 0) + 1);
            if (!contextCurrent(context)) return;
            readerState.illustrationRecord = payload.record;
            readerState.illustrations = payload.record?.illustrations || [];
            viewerImages = viewerImages.filter(image => image.illustrationId !== item.illustrationId);
            if (illustrationElements().viewer?.open) {
                if (!viewerImages.length) closeIllustrationViewer();
                else {
                    viewerIndex = Math.min(viewerIndex, viewerImages.length - 1);
                    fillImageThumbnails(illustrationElements().viewer.querySelector('[data-reader-illustration-viewer-thumbnails]'), viewerImages, selectViewerImage);
                    renderIllustrationViewer();
                }
            }
            refreshIllustrationPresentation();
            setIllustrationStatus('配图已移除。', context);
        } catch (error) {
            setIllustrationStatus(`移除配图失败：${error.message || error}`, context);
        } finally {
            if (mutation === operation) mutation = null;
            readerState.illustrationBusy = false;
            syncReaderIllustrationControls();
        }
    }

    function decorateReaderIllustrationBlockNode(node, block, startOffset, endOffset) {
        const anchor = readerState.illustrationAnchor;
        if (requestedIllustrations() && anchor && anchor.chapterId === readerState.activeChapterId
            && anchor.blockId === block.blockId && anchor.offset >= startOffset && anchor.offset < endOffset) node.classList.add('is-reader-illustration-anchor');
    }

    function initializeReaderIllustrations() {
        if (initialized) return;
        initialized = true;
        const elements = illustrationElements();
        elements.add?.addEventListener('click', () => chooseFiles());
        elements.compactAdd?.addEventListener('click', () => chooseFiles());
        elements.galleryOpen?.addEventListener('click', (event) => {
            const quickTools = document.querySelector('[data-reader-quick-tools]');
            if (quickTools) quickTools.open = false;
            openIllustrationGallery(event.currentTarget);
        });
        elements.compactGallery?.addEventListener('click', (event) => openIllustrationGallery(event.currentTarget));
        elements.styleSelect?.addEventListener('change', (event) => setReaderIllustrationStyle(event.currentTarget.value));
        document.querySelectorAll('[data-reader-illustration-style-chip]').forEach((button) => {
            button.addEventListener('click', () => setReaderIllustrationStyle(button.dataset.readerIllustrationStyleChip));
        });
        elements.view?.addEventListener('click', event => openIllustrationViewer(activeImages, Math.max(0, activeImages.findIndex(item => item.illustrationId === selectedImageId)), event.currentTarget));
        const galleryDialog = elements.gallery;
        if (galleryDialog) {
            isolateIllustrationInput(galleryDialog);
            galleryDialog.querySelector('[data-reader-illustration-gallery-close]')?.addEventListener('click', () => galleryDialog.close());
            galleryDialog.querySelector('[data-reader-illustration-gallery-add]')?.addEventListener('click', () => {
                galleryDialog.close();
                chooseFiles();
            });
            galleryDialog.addEventListener('cancel', (event) => { event.preventDefault(); galleryDialog.close(); });
            galleryDialog.addEventListener('close', () => {
                const target = galleryDialog._returnFocus;
                galleryDialog._returnFocus = null;
                if (target?.isConnected && !target.disabled) target.focus({ preventScroll: true });
            });
        }
        document.addEventListener('paste', (event) => {
            const readerView = document.querySelector('[data-view-panel="reader"]');
            if (!readerView?.classList.contains('is-active') || !requestedIllustrations() || !readerIllustrationMutationAllowed()) return;
            if (document.querySelector('dialog[open]')) return;
            const target = event.target;
            if (target && (target.matches?.('input, textarea, select') || target.isContentEditable)) return;
            const items = Array.from(event.clipboardData?.items || []);
            const files = items
                .filter((item) => item.kind === 'file' && /^image\/(png|jpeg|gif|webp)$/i.test(item.type))
                .map((item) => item.getAsFile())
                .filter(Boolean);
            if (!files.length) return;
            event.preventDefault();
            importReaderIllustrationFiles(files);
        });
        elements.file?.addEventListener('change', async () => {
            const context = uploadContext || captureIllustrationContext();
            uploadContext = null;
            await importReaderIllustrationFiles(elements.file.files, context);
            elements.file.value = '';
        });
        elements.file?.addEventListener('cancel', () => { uploadContext = null; });
        const content = document.querySelector('[data-reader-content]');
        if (content) {
            content.addEventListener('scroll', () => {
                if (flowRefreshFrame || !requestedIllustrations() || readerState.effectiveLayoutMode !== 'flow') return;
                flowRefreshFrame = global.requestAnimationFrame(() => { flowRefreshFrame = null; refreshReaderIllustrationFlow(); });
            }, { passive: true });
            content.addEventListener('dragover', event => { if (requestedIllustrations() && readerIllustrationMutationAllowed()) event.preventDefault(); });
            content.addEventListener('drop', event => {
                if (!requestedIllustrations()) return;
                event.preventDefault();
                importReaderIllustrationFiles(event.dataTransfer?.files);
            });
        }
        if (elements.compact) isolateIllustrationInput(elements.compact);
        const dialog = elements.viewer;
        if (dialog) {
            isolateIllustrationInput(dialog);
            dialog.querySelector('[data-reader-illustration-viewer-close]')?.addEventListener('click', () => closeIllustrationViewer());
            dialog.addEventListener('cancel', event => { event.preventDefault(); closeIllustrationViewer(); });
            dialog.addEventListener('keydown', event => {
                if (event.key === 'Escape') { event.preventDefault(); closeIllustrationViewer(); }
            });
            resetViewerNavigation = bindImageNavigation(dialog, delta => selectViewerImage(viewerIndex + delta), viewerContextCurrent,
                () => viewerZoom <= 1, dialog.querySelector('[data-reader-illustration-viewer-viewport]'));
            dialog.querySelector('[data-reader-illustration-viewer-prev]')?.addEventListener('click', () => selectViewerImage(viewerIndex - 1));
            dialog.querySelector('[data-reader-illustration-viewer-next]')?.addEventListener('click', () => selectViewerImage(viewerIndex + 1));
            dialog.querySelector('[data-reader-illustration-zoom-in]')?.addEventListener('click', () => { viewerZoom = Math.min(8, viewerZoom * 1.25); applyViewerZoom(); });
            dialog.querySelector('[data-reader-illustration-zoom-out]')?.addEventListener('click', () => { viewerZoom = Math.max(0.25, viewerZoom / 1.25); applyViewerZoom(); });
            dialog.querySelector('[data-reader-illustration-zoom-reset]')?.addEventListener('click', () => { viewerZoom = 1; applyViewerZoom(); });
            const viewerViewport = dialog.querySelector('[data-reader-illustration-viewer-viewport]');
            const viewerImg = dialog.querySelector('[data-reader-illustration-viewer-image]');
            viewerImg?.addEventListener('dblclick', (event) => {
                event.preventDefault();
                viewerZoom = viewerZoom > 1.05 ? 1 : 2;
                applyViewerZoom();
            });
            viewerViewport?.addEventListener('wheel', (event) => {
                if (!event.ctrlKey && !event.metaKey) return;
                event.preventDefault();
                viewerZoom = event.deltaY < 0
                    ? Math.min(8, viewerZoom * 1.15)
                    : Math.max(0.25, viewerZoom / 1.15);
                applyViewerZoom();
            }, { passive: false });
            let panDrag = null;
            viewerViewport?.addEventListener('pointerdown', (event) => {
                if (event.pointerType === 'touch' || event.button !== 0 || viewerZoom <= 1.01) return;
                panDrag = {
                    id: event.pointerId,
                    x: event.clientX,
                    y: event.clientY,
                    left: viewerViewport.scrollLeft,
                    top: viewerViewport.scrollTop
                };
                viewerViewport.classList.add('is-panning');
                try { viewerViewport.setPointerCapture(event.pointerId); } catch (_) { /* ignore */ }
            });
            viewerViewport?.addEventListener('pointermove', (event) => {
                if (!panDrag || panDrag.id !== event.pointerId) return;
                viewerViewport.scrollLeft = panDrag.left - (event.clientX - panDrag.x);
                viewerViewport.scrollTop = panDrag.top - (event.clientY - panDrag.y);
            });
            const endPan = (event) => {
                if (!panDrag || panDrag.id !== event.pointerId) return;
                panDrag = null;
                viewerViewport.classList.remove('is-panning');
            };
            viewerViewport?.addEventListener('pointerup', endPan);
            viewerViewport?.addEventListener('pointercancel', endPan);
        }
        global.addEventListener('resize', () => { syncReaderIllustrationControls(); if (dialog?.open) applyViewerZoom(); });
        const openDocument = global.openReaderLibraryDocument;
        if (typeof openDocument === 'function') {
            global.openReaderLibraryDocument = async function openReaderDocumentWithIllustrations(documentId, token) {
                const opened = await openDocument(documentId, token);
                if (opened === false || readerState.activeDocumentId !== documentId) return opened;
                await loadReaderIllustrationDocument(documentId);
                if (readerState.activeDocumentId === documentId) refreshIllustrationPresentation();
                return opened;
            };
        }
        syncReaderIllustrationControls();
    }

    global.createReaderIllustrationPane = createReaderIllustrationPane;
    global.loadReaderIllustrationDocument = loadReaderIllustrationDocument;
    global.syncReaderIllustrationControls = syncReaderIllustrationControls;
    global.syncReaderIllustrationReadonlyState = syncReaderIllustrationReadonlyState;
    global.decorateReaderIllustrationBlockNode = decorateReaderIllustrationBlockNode;
    global.appendReaderIllustrationPane = appendReaderIllustrationPane;
    global.refreshReaderIllustrationFlow = refreshReaderIllustrationFlow;
    global.initializeReaderIllustrations = initializeReaderIllustrations;
    global.readerPageHasActiveIllustrations = readerPageHasActiveIllustrations;
    global.readerIllustrationById = readerIllustrationById;
    global.readerInlineIllustrationsForBlock = readerInlineIllustrationsForBlock;
    global.readerInlineIllustrationSignature = readerInlineIllustrationSignature;
    global.createReaderInlineIllustrationProbeNode = createReaderInlineIllustrationProbeNode;
    global.createReaderInlineIllustrationNode = createReaderInlineIllustrationNode;
    global.setReaderIllustrationStyle = setReaderIllustrationStyle;
    global.openReaderIllustrationGallery = openIllustrationGallery;
})(window);
