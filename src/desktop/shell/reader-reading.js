    /* global readerCanPageTurn readerReducedMotionActive */

    let readerReflowTimer = null;
    let readerFlowShiftFrame = null;
    let readerPageFitScale = 1;
    let readerPageFitAttempts = 0;
    let readerPageFitBaseKey = '';
    let readerPageFitFrame = 0;
    let readerDeckTransitionSession = null;
    let readerIllustrationFlowFrame = 0;

    function createReaderBlockNode(block, startOffset = 0, endOffset) {
        const heading = block.type === 'heading' || block.type === 'scene-title';
        const node = document.createElement(heading ? 'h3' : 'p');
        const limit = endOffset === undefined ? String(block.text || '').length : endOffset;
        node.dataset.readerBlock = block.blockId;
        node.dataset.readerBlockType = block.type || 'paragraph';
        node.dataset.readerStartOffset = String(startOffset);
        node.dataset.readerEndOffset = String(limit);
        node.textContent = String(block.text || '').slice(startOffset, limit);
        window.decorateReaderIllustrationBlockNode?.(node, block, startOffset, limit);
        return node;
    }

    function createReaderLocatorAt(blockId, offset = 0) {
        const chapter = readerState.currentChapter;
        if (!chapter || !window.DraftHarborReaderLocator) return null;
        try {
            const legacyKey = readerState.document && (readerState.document.projectId || readerState.document.fileName || readerState.document.title) || 'document';
            return window.DraftHarborReaderLocator.locatorFromBlockPosition({
                documentId: readerState.activeDocumentId || `legacy:${legacyKey}`,
                chapterId: readerState.activeChapterId,
                blockId,
                offset
            }, { revisionId: readerState.activeRevisionId || `legacy-revision:${legacyKey}`, chapters: [chapter] });
        } catch (error) {
            console.warn('Failed to create reader locator:', error);
            return null;
        }
    }

    function readerFlowTextGeometry(node) {
        const parts = [];
        const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
        let length = 0;
        let textNode;
        while ((textNode = walker.nextNode())) {
            if (!textNode.length) continue;
            parts.push({ node: textNode, start: length, end: length + textNode.length });
            length += textNode.length;
        }
        const range = document.createRange();
        return {
            length,
            rectAt(offset) {
                if (!length) return node.getBoundingClientRect();
                const index = Math.max(0, Math.min(length - 1, offset));
                const part = parts.find((item) => index < item.end);
                let start = index - part.start;
                const text = part.node.data;
                // DOM offsets are UTF-16; avoid measuring half of a surrogate pair.
                if (start > 0 && /[\uDC00-\uDFFF]/.test(text[start]) && /[\uD800-\uDBFF]/.test(text[start - 1])) start -= 1;
                const end = Math.min(text.length, start + (text.codePointAt(start) > 0xFFFF ? 2 : 1));
                range.setStart(part.node, start);
                range.setEnd(part.node, end);
                return range.getBoundingClientRect();
            }
        };
    }

    function readerFlowVisibleOffset(node, top) {
        const geometry = readerFlowTextGeometry(node);
        let low = 0;
        let high = geometry.length;
        // A long paragraph may span many screens. Locate the visible line without
        // walking every character, including text split by annotation marks.
        while (low < high) {
            const middle = Math.floor((low + high) / 2);
            if (geometry.rectAt(middle).bottom > top) high = middle;
            else low = middle + 1;
        }
        return (Number(node.dataset.readerStartOffset) || 0) + low;
    }

    function readerFlowVisibleTop(content) {
        // Flow padding reserves space for overlay chrome even when it is hidden.
        const paddingTop = parseFloat(getComputedStyle(content).paddingTop) || 0;
        return content.getBoundingClientRect().top + content.clientTop + paddingTop;
    }

    function readerFlowVisibleBottom(content) {
        const paddingBottom = parseFloat(getComputedStyle(content).paddingBottom) || 0;
        return content.getBoundingClientRect().top + content.clientTop + content.clientHeight - paddingBottom;
    }

    function readerFlowVisibleEndOffset(node, bottom) {
        const geometry = readerFlowTextGeometry(node);
        let low = 0;
        let high = geometry.length;
        // End positions are exclusive. Include a bottom line as soon as any
        // of that line is visible, instead of reusing the top-edge lookup.
        while (low < high) {
            const middle = Math.floor((low + high) / 2);
            if (geometry.rectAt(middle).top < bottom) low = middle + 1;
            else high = middle;
        }
        return low;
    }

    function readerIllustratedInlineActive() {
        return readerState.layoutMode === 'illustrated' && readerState.illustrationStyle === 'inline';
    }

    function readerPageHasIllustrations(page) {
        if (!page || readerState.layoutMode !== 'illustrated' || readerIllustratedInlineActive()) return false;
        return typeof window.readerPageHasActiveIllustrations === 'function'
            ? !!window.readerPageHasActiveIllustrations(page)
            : false;
    }

    function readerSpreadSizeAt(pageIndex = readerState.pageIndex) {
        if (readerState.effectiveLayoutMode === 'double-page') return 2;
        if (readerState.effectiveLayoutMode === 'illustrated') {
            if (readerIllustratedInlineActive()) return 2;
            const current = readerState.pages[pageIndex];
            const next = readerState.pages[pageIndex + 1];
            if (current && next && !readerPageHasIllustrations(current) && !readerPageHasIllustrations(next)) return 2;
        }
        return 1;
    }

    function readerTargetPageIndex(currentIndex, pendingDelta) {
        const pages = readerState.pages || [];
        if (!pages.length || !pendingDelta) return currentIndex;
        const fixedDouble = readerState.effectiveLayoutMode === 'double-page'
            || (readerState.effectiveLayoutMode === 'illustrated' && readerIllustratedInlineActive());
        if (fixedDouble) {
            const maxStart = Math.max(0, pages.length - (pages.length % 2 || 2));
            return Math.max(0, Math.min(maxStart, currentIndex + pendingDelta * 2));
        }
        if (readerState.effectiveLayoutMode === 'illustrated') {
            let index = currentIndex;
            const steps = Math.abs(pendingDelta);
            const direction = pendingDelta > 0 ? 1 : -1;
            for (let step = 0; step < steps; step += 1) {
                if (direction > 0) {
                    const advance = readerSpreadSizeAt(index);
                    if (index + advance >= pages.length) break;
                    index += advance;
                } else {
                    if (index <= 0) break;
                    if (readerPageHasIllustrations(pages[index - 1])) index -= 1;
                    else if (index >= 2 && !readerPageHasIllustrations(pages[index - 2])) index -= 2;
                    else index -= 1;
                }
            }
            return index;
        }
        return Math.max(0, Math.min(pages.length - 1, currentIndex + pendingDelta));
    }

    function captureReaderPositionLocator() {
        if (!readerState.currentChapter) return null;
        if (readerState.effectiveLayoutMode !== 'flow') {
            const spreadSize = readerSpreadSizeAt(readerState.pageIndex);
            if (readerState.anchorLocator) {
                const anchorPage = window.DraftHarborReaderLayout.pageIndexForLocator(readerState.pages, readerState.anchorLocator);
                if (anchorPage >= readerState.pageIndex && anchorPage < readerState.pageIndex + spreadSize) {
                    return readerState.anchorLocator;
                }
            }
            const position = window.DraftHarborReaderLayout.locatorPositionForPage(readerState.pages, readerState.pageIndex);
            return position ? createReaderLocatorAt(position.blockId, position.offset) : null;
        }
        const content = document.querySelector('[data-reader-content]');
        if (!content || !content.clientWidth || !content.clientHeight) return null;
        const contentTop = readerFlowVisibleTop(content);
        const nodes = Array.from(content.querySelectorAll('[data-reader-block]'));
        const visible = nodes.find((node) => node.getBoundingClientRect().bottom > contentTop) || nodes[0];
        return visible ? createReaderLocatorAt(visible.dataset.readerBlock, readerFlowVisibleOffset(visible, contentTop)) : null;
    }

    function readerActualFontFamily(content) {
        if (!content) return readerFontStack();
        const stack = getComputedStyle(content).fontFamily || readerFontStack();
        if (!document.fonts || typeof document.fonts.check !== 'function') return stack;
        const candidates = stack.split(',').map((item) => item.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
        const actual = candidates.find((family) => {
            if (/^(serif|sans-serif|system-ui)$/i.test(family)) return true;
            try { return document.fonts.check(`16px "${family.replace(/"/g, '')}"`); } catch { return false; }
        }) || stack;
        const preferred = candidates[0] || '';
        readerState.fontFallback = !!preferred && actual !== preferred;
        return actual;
    }

    function readerLayoutMetrics() {
        const content = document.querySelector('[data-reader-content]');
        // Read the target paged padding even when transitioning out of flow.
        // The temporary attribute is restored synchronously before rendering.
        const previousLayout = content && content.dataset.readerLayout;
        if (content) content.dataset.readerLayout = 'single-page';
        const style = content && getComputedStyle(content);
        const width = content ? content.clientWidth : 900;
        const height = content ? content.clientHeight : 700;
        const horizontalPadding = style ? parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) : 48;
        const verticalPadding = style ? parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) : 36;
        if (content) {
            if (previousLayout === undefined) delete content.dataset.readerLayout;
            else content.dataset.readerLayout = previousLayout;
        }
        const availableWidth = Math.max(240, width - horizontalPadding);
        const availableHeight = Math.max(120, height - verticalPadding);
        const pageMargin = Math.min(Number(readerState.pageMargin) || 48, window.innerHeight * 0.06);
        const gap = Math.max(0, Math.min(96, Number(readerState.bookSpine) || 28));
        const effective = window.DraftHarborReaderLayout.effectiveLayoutMode(readerState.layoutMode, availableWidth, {
            viewportHeight: availableHeight,
            minimumPageHeight: 240,
            minimumPageWidth: 360,
            minimumForcedPageWidth: 220,
            fontSize: readerState.fontSize,
            letterSpacing: readerState.letterSpacing,
            textWidth: readerState.textWidth,
            pageMargin,
            gap
        });
        const geometry = window.DraftHarborReaderLayout.pagedGeometry({
            viewportWidth: availableWidth,
            viewportHeight: availableHeight,
            effectiveMode: effective,
            textWidth: readerState.textWidth,
            pageMargin,
            gap
        });
        const pageWidth = geometry.pageWidth;
        const pageHeight = geometry.pageHeight;
        if (content) {
            content.dataset.readerIllustratedRequested = readerState.layoutMode === 'illustrated' ? 'true' : 'false';
            content.style.setProperty('--reader-illustrated-page-width', `${pageWidth}px`);
        }
        const actualFontFamily = readerActualFontFamily(content);
        return { content, width, height, effective, gap, pageWidth, pageHeight, pageMargin, deckWidth: geometry.spreadMax, actualFontFamily };
    }

    function readerLayoutKey(metrics) {
        const base = window.DraftHarborReaderLayout.layoutCacheKey({
            revisionId: readerState.activeRevisionId,
            chapterId: readerState.activeChapterId,
            requestedMode: readerState.layoutMode,
            effectiveMode: metrics.effective,
            viewportWidth: metrics.width,
            viewportHeight: metrics.height,
            pageWidth: metrics.pageWidth,
            pageHeight: metrics.pageHeight,
            actualFontFamily: metrics.actualFontFamily,
            fontCatalogVersion: readerState.fontCatalogVersion || 1,
            fontWeight: readerState.fontWeight || 400,
            bookSpine: readerState.bookSpine || 28,
            orphanLines: readerState.orphanLines || 2,
            widowLines: readerState.widowLines || 2,
            fontSize: readerState.fontSize,
            lineHeight: readerState.lineHeight,
            letterSpacing: readerState.letterSpacing || 0,
            paragraphSpacing: readerState.paragraphSpacing,
            pageMargin: metrics.pageMargin,
            textWidth: readerState.textWidth,
            textAlign: readerState.textAlign || 'start',
            indent: readerState.indent
        });
        const inlineSig = readerIllustratedInlineActive()
            ? `|inline:${window.readerInlineIllustrationSignature?.() || ''}`
            : '';
        return `${base}${inlineSig}`;
    }

    function cacheReaderPages(key, pages) {
        readerState.layoutCache.set(key, pages);
        while (readerState.layoutCache.size > 16) {
            readerState.layoutCache.delete(readerState.layoutCache.keys().next().value);
        }
    }

    function validReaderPages(pages) {
        return Array.isArray(pages) && pages.length > 0 && pages.every((page, index) => (
            page && page.pageIndex === index && Array.isArray(page.segments)
        ));
    }

    function clearReaderLayoutCache() {
        readerState.layoutCache.clear();
    }

    function estimatedReaderBlockHeight(block, contentWidth) {
        const fontSize = readerState.fontSize || 18;
        const lineHeight = fontSize * (readerState.lineHeight || 1.8);
        const charsPerLine = Math.max(8, Math.floor(Math.max(240, contentWidth) / (fontSize * 0.95)));
        const lines = Math.max(1, Math.ceil(String(block.text || '').length / charsPerLine));
        return lines * lineHeight + lineHeight * (readerState.paragraphSpacing || 1.05);
    }

    function setReaderFlowScrollTop(content, value) {
        if (!content) return;
        const previousScrollBehavior = content.style.scrollBehavior;
        content.style.scrollBehavior = 'auto';
        content.scrollTop = value;
        window.requestAnimationFrame(() => {
            if (previousScrollBehavior) content.style.scrollBehavior = previousScrollBehavior;
            else content.style.removeProperty('scroll-behavior');
        });
    }

    function renderReaderFlow(locator, options = {}) {
        const content = document.querySelector('[data-reader-content]');
        const chapter = readerState.currentChapter;
        const blocks = chapter.blocks || [];
        const documentId = readerState.activeDocumentId;
        const revisionId = readerState.activeRevisionId;
        const navigationRequest = readerState.r;
        const anchorIndex = Math.max(0, blocks.findIndex((block) => block.blockId === (locator && locator.blockId)));
        const range = window.DraftHarborReaderLayout.flowWindowForAnchor(blocks.length, anchorIndex);
        const previousRatio = options.preserveRatio && content.scrollHeight > content.clientHeight
            ? content.scrollTop / (content.scrollHeight - content.clientHeight)
            : null;
        readerState.virtualWindow = range;
        content.replaceChildren();
        const width = Math.max(320, Math.min(readerState.textWidth || 760, content.clientWidth - 48));
        const topHeight = blocks.slice(0, range.start).reduce((sum, block) => sum + estimatedReaderBlockHeight(block, width), 0);
        const bottomHeight = blocks.slice(range.end).reduce((sum, block) => sum + estimatedReaderBlockHeight(block, width), 0);
        const topSpacer = document.createElement('div');
        topSpacer.className = 'desktop-reader-virtual-spacer';
        topSpacer.dataset.readerVirtualSpacer = 'top';
        topSpacer.style.height = `${Math.round(topHeight)}px`;
        content.appendChild(topSpacer);
        blocks.slice(range.start, range.end).forEach((block) => {
            content.appendChild(createReaderBlockNode(block));
            if (readerIllustratedInlineActive()) {
                const inlineItems = window.readerInlineIllustrationsForBlock?.(block.blockId) || [];
                inlineItems.forEach((item) => {
                    const figure = window.createReaderInlineIllustrationNode?.(item, { paged: false });
                    if (figure) content.appendChild(figure);
                });
            }
        });
        const bottomSpacer = document.createElement('div');
        bottomSpacer.className = 'desktop-reader-virtual-spacer';
        bottomSpacer.dataset.readerVirtualSpacer = 'bottom';
        bottomSpacer.style.height = `${Math.round(bottomHeight)}px`;
        content.appendChild(bottomSpacer);
        if (previousRatio !== null) {
            const max = Math.max(0, content.scrollHeight - content.clientHeight);
            setReaderFlowScrollTop(content, max * previousRatio);
        } else if (locator && locator.blockId) {
            window.requestAnimationFrame(() => {
                if (readerState.currentChapter !== chapter || readerState.activeDocumentId !== documentId
                    || readerState.activeRevisionId !== revisionId || readerState.r !== navigationRequest
                    || readerState.effectiveLayoutMode !== 'flow' || topSpacer.parentNode !== content
                    || !content.clientWidth || !content.clientHeight) return;
                const target = content.querySelector(`[data-reader-block="${CSS.escape(locator.blockId)}"]`);
                if (!target) return;
                const offset = Math.max(0, (Number(locator.offset) || 0) - (Number(target.dataset.readerStartOffset) || 0));
                const rect = readerFlowTextGeometry(target).rectAt(offset);
                const top = readerFlowVisibleTop(content);
                setReaderFlowScrollTop(content, content.scrollTop + rect.top - top);
            });
        } else {
            setReaderFlowScrollTop(content, 0);
        }
        window.refreshReaderIllustrationFlow?.();
        window.requestAnimationFrame(() => {
            if (readerState.currentChapter === chapter && readerState.activeDocumentId === documentId
                && readerState.activeRevisionId === revisionId && readerState.r === navigationRequest
                && readerState.effectiveLayoutMode === 'flow') window.refreshReaderIllustrationFlow?.();
        });
        if (!content.dataset.readerIllustrationScrollBound) {
            content.dataset.readerIllustrationScrollBound = 'true';
            content.addEventListener('scroll', () => {
                if (readerIllustrationFlowFrame || readerState.layoutMode !== 'illustrated'
                    || readerState.effectiveLayoutMode !== 'flow') return;
                readerIllustrationFlowFrame = window.requestAnimationFrame(() => {
                    readerIllustrationFlowFrame = 0;
                    if (readerState.layoutMode === 'illustrated' && readerState.effectiveLayoutMode === 'flow') {
                        window.refreshReaderIllustrationFlow?.();
                    }
                });
            }, { passive: true });
        }
    }

    function renderReaderPage(page, pageNumber, options = {}) {
        const pageNode = document.createElement('section');
        pageNode.className = 'desktop-reader-page';
        pageNode.dataset.readerPage = String(pageNumber);
        pageNode.setAttribute('aria-label', `第 ${pageNumber + 1} 页`);
        const spreadRole = options.spreadRole || 'single';
        const totalPages = Math.max(1, Number(options.totalPages) || readerState.pages.length || 1);
        const bookTitle = String(readerState.documentMetadata?.title || readerState.document?.title || '').trim();
        const chapterTitle = String(readerState.currentChapter?.title || '').trim();
        const headerText = spreadRole === 'left'
            ? (bookTitle || chapterTitle)
            : (chapterTitle || bookTitle);
        pageNode.dataset.readerPageSide = spreadRole;
        if (headerText) pageNode.dataset.readerRunningHeader = headerText;
        pageNode.dataset.readerRunningFooter = spreadRole === 'single'
            ? `${pageNumber + 1} / ${totalPages}`
            : String(pageNumber + 1);
        if (!page || !page.segments.length) {
            const empty = document.createElement('p');
            empty.textContent = '这一页暂时没有正文。';
            pageNode.appendChild(empty);
            return pageNode;
        }
        page.segments.forEach((segment) => {
            if (segment.type === 'illustration') {
                const item = window.readerIllustrationById?.(segment.illustrationId);
                const figure = item ? window.createReaderInlineIllustrationNode?.(item, { paged: true }) : null;
                if (figure) pageNode.appendChild(figure);
                return;
            }
            const block = readerState.currentChapter.blocks[segment.blockIndex];
            if (block) pageNode.appendChild(createReaderBlockNode(block, segment.startOffset, segment.endOffset));
        });
        return pageNode;
    }

    function createReaderPaginationProbe(metrics) {
        const stage = document.querySelector('[data-reader-theme-panel]');
        const host = document.createElement('div');
        host.className = 'desktop-reader-content desktop-reader-pagination-probe';
        host.dataset.readerLayout = metrics.effective;
        host.style.setProperty('--reader-illustrated-page-width', `${metrics.pageWidth}px`);
        host.setAttribute('aria-hidden', 'true');
        Object.assign(host.style, {
            position: 'fixed',
            left: '-100000px',
            top: '0',
            zIndex: '-1',
            width: `${metrics.width}px`,
            height: `${metrics.height}px`,
            visibility: 'hidden',
            pointerEvents: 'none',
            // metrics.width already excludes the live content's scrollbar gutter.
            scrollbarGutter: 'auto',
            contain: 'strict'
        });
        const deck = document.createElement('div');
        deck.className = 'desktop-reader-page-deck';
        applyReaderDeckGeometry(deck, metrics);
        deck.dataset.readerSpread = metrics.effective === 'double-page' ? 'double' : 'single';
        if (readerState.layoutMode === 'illustrated') deck.dataset.readerIllustrations = 'empty';
        const pageNode = document.createElement('section');
        pageNode.className = 'desktop-reader-page';
        deck.appendChild(pageNode);
        host.appendChild(deck);
        (stage || document.body).appendChild(host);
        return { host, pageNode };
    }

    function applyReaderDeckGeometry(deck, metrics) {
        deck.style.setProperty('--reader-layout-page-width', `${metrics.pageWidth}px`);
        deck.style.setProperty('--reader-layout-deck-width', `${metrics.deckWidth}px`);
        deck.style.setProperty('--reader-layout-gap', `${metrics.gap}px`);
    }

    function readerProbeTextFits(pageNode, node, text, startOffset, length) {
        node.textContent = text.slice(startOffset, startOffset + length);
        return pageNode.scrollHeight <= pageNode.clientHeight + 1
            && pageNode.scrollWidth <= pageNode.clientWidth + 1;
    }

    function readerFittingTextLength(pageNode, node, text, startOffset, estimatedCapacity) {
        const remaining = text.length - startOffset;
        if (remaining <= 0) return 0;
        let low = 0;
        let high = Math.min(remaining, Math.max(64, Math.ceil(estimatedCapacity * 1.35)));
        if (readerProbeTextFits(pageNode, node, text, startOffset, high)) {
            low = high;
            while (low < remaining) {
                high = Math.min(remaining, Math.max(low + 1, low * 2));
                if (!readerProbeTextFits(pageNode, node, text, startOffset, high)) break;
                low = high;
            }
            if (low === remaining) return low;
        }
        while (low + 1 < high) {
            const middle = Math.floor((low + high) / 2);
            if (readerProbeTextFits(pageNode, node, text, startOffset, middle)) low = middle;
            else high = middle;
        }
        node.textContent = text.slice(startOffset, startOffset + low);
        return low;
    }

    function readerRenderedLineCount(node) {
        const textNode = node && node.firstChild;
        if (!textNode || !textNode.nodeValue) return 0;
        const range = document.createRange();
        range.selectNodeContents(node);
        const tops = new Set(Array.from(range.getClientRects())
            .filter((rect) => rect.height > 0.5 && rect.width >= 0)
            .map((rect) => Math.round(rect.top * 2)));
        return tops.size;
    }

    function readerLastLineStart(node) {
        const textNode = node && node.firstChild;
        const length = textNode && textNode.nodeValue ? textNode.nodeValue.length : 0;
        if (length < 2) return 0;
        const range = document.createRange();
        const characterTop = (offset) => {
            range.setStart(textNode, Math.max(0, offset));
            range.setEnd(textNode, Math.min(length, offset + 1));
            return range.getBoundingClientRect().top;
        };
        const lastTop = characterTop(length - 1);
        let low = 0;
        let high = length - 1;
        while (low < high) {
            const middle = Math.floor((low + high) / 2);
            if (characterTop(middle) >= lastTop - 0.5) high = middle;
            else low = middle + 1;
        }
        return low;
    }

    function buildMeasuredReaderPages(metrics, estimatedCapacity) {
        if (!document.createRange || !metrics.content) return null;
        const chapter = readerState.currentChapter || {};
        const blocks = Array.isArray(chapter.blocks) ? chapter.blocks : [];
        const probe = createReaderPaginationProbe(metrics);
        const tailProbe = createReaderPaginationProbe(metrics);
        const pages = [];
        let page = { pageIndex: 0, weight: 0, segments: [] };

        const commitPage = () => {
            if (page.segments.length || !pages.length) pages.push(page);
            page = { pageIndex: pages.length, weight: 0, segments: [] };
            probe.pageNode.replaceChildren();
        };
        const appendSegment = (block, blockIndex, type, startOffset, endOffset, node) => {
            node.dataset.readerStartOffset = String(startOffset);
            node.dataset.readerEndOffset = String(endOffset);
            page.segments.push({ blockId: block.blockId, blockIndex, type, startOffset, endOffset });
            page.weight += endOffset - startOffset;
        };
        const moveTrailingHeading = () => {
            const segment = page.segments[page.segments.length - 1];
            if (!segment || !['heading', 'scene-title'].includes(segment.type) || page.segments.length < 2) return null;
            page.segments.pop();
            page.weight -= segment.endOffset - segment.startOffset;
            probe.pageNode.lastElementChild?.remove();
            commitPage();
            const block = blocks[segment.blockIndex];
            const node = createReaderBlockNode(block, segment.startOffset, segment.endOffset);
            probe.pageNode.appendChild(node);
            appendSegment(block, segment.blockIndex, segment.type, segment.startOffset, segment.endOffset, node);
            return segment;
        };

        try {
            blocks.forEach((block, blockIndex) => {
                const text = String(block && block.text || '');
                const type = String(block && block.type || 'paragraph');
                const normalizedBlock = { ...block, blockId: String(block && block.blockId || `block-${blockIndex + 1}`), type, text };
                if (!text.length) {
                    let node = createReaderBlockNode(normalizedBlock, 0, 0);
                    probe.pageNode.appendChild(node);
                    if (!readerProbeTextFits(probe.pageNode, node, '', 0, 0) && page.segments.length) {
                        node.remove();
                        commitPage();
                        node = createReaderBlockNode(normalizedBlock, 0, 0);
                        probe.pageNode.appendChild(node);
                    }
                    appendSegment(normalizedBlock, blockIndex, type, 0, 0, node);
                    return;
                }
                let startOffset = 0;
                while (startOffset < text.length) {
                    const node = createReaderBlockNode(normalizedBlock, startOffset, startOffset);
                    probe.pageNode.appendChild(node);
                    let fittingLength = readerFittingTextLength(probe.pageNode, node, text, startOffset, estimatedCapacity);
                    if (!fittingLength && page.segments.length) {
                        node.remove();
                        if (!moveTrailingHeading()) commitPage();
                        continue;
                    }
                    if (!fittingLength) fittingLength = 1;
                    let endOffset = window.DraftHarborReaderLayout.fittedBreakOffset(
                        text,
                        startOffset + fittingLength,
                        startOffset,
                        { breakWindow: Math.min(160, Math.max(16, Math.floor(estimatedCapacity * 0.12))) }
                    );
                    node.textContent = text.slice(startOffset, endOffset);
                    const split = endOffset < text.length;
                    const lineCount = readerRenderedLineCount(node);
                    if (split && page.segments.length && lineCount < Math.max(1, readerState.orphanLines || 2)) {
                        node.remove();
                        if (!moveTrailingHeading()) commitPage();
                        continue;
                    }
                    if (split && text.length - endOffset <= estimatedCapacity * 2) {
                        const tailNode = createReaderBlockNode(normalizedBlock, endOffset, text.length);
                        tailProbe.pageNode.replaceChildren(tailNode);
                        let tailLines = readerRenderedLineCount(tailNode);
                        let currentLines = lineCount;
                        let widowAttempts = 0;
                        while (tailLines < Math.max(1, readerState.widowLines || 2)
                            && currentLines > Math.max(1, readerState.orphanLines || 2)
                            && widowAttempts < 8) {
                            widowAttempts += 1;
                            const lineStart = readerLastLineStart(node);
                            if (lineStart <= 0) break;
                            endOffset = window.DraftHarborReaderLayout.fittedBreakOffset(
                                text, startOffset + lineStart, startOffset, { breakWindow: 48 }
                            );
                            node.textContent = text.slice(startOffset, endOffset);
                            tailNode.textContent = text.slice(endOffset);
                            currentLines = readerRenderedLineCount(node);
                            tailLines = readerRenderedLineCount(tailNode);
                        }
                    }
                    appendSegment(normalizedBlock, blockIndex, type, startOffset, endOffset, node);
                    startOffset = endOffset;
                    if (startOffset < text.length) commitPage();
                }
                if (readerIllustratedInlineActive()) {
                    const inlineItems = window.readerInlineIllustrationsForBlock?.(normalizedBlock.blockId) || [];
                    inlineItems.forEach((item) => {
                        const probeFigure = window.createReaderInlineIllustrationProbeNode?.(item);
                        if (!probeFigure) return;
                        probe.pageNode.appendChild(probeFigure);
                        const fits = probe.pageNode.scrollHeight <= probe.pageNode.clientHeight + 1
                            && probe.pageNode.scrollWidth <= probe.pageNode.clientWidth + 1;
                        if (!fits && page.segments.length) {
                            probeFigure.remove();
                            commitPage();
                            probe.pageNode.appendChild(probeFigure);
                        }
                        page.segments.push({
                            blockId: normalizedBlock.blockId,
                            blockIndex,
                            type: 'illustration',
                            illustrationId: item.illustrationId,
                            startOffset: text.length,
                            endOffset: text.length
                        });
                    });
                }
            });
            if (page.segments.length || !pages.length) commitPage();
            return pages;
        } finally {
            probe.host.remove();
            tailProbe.host.remove();
        }
    }

    function updateReaderPageControls() {
        const paged = readerState.effectiveLayoutMode !== 'flow';
        const controls = document.querySelector('[data-reader-page-controls]');
        const previous = document.querySelector('[data-reader-page-prev]');
        const next = document.querySelector('[data-reader-page-next]');
        const label = document.querySelector('[data-reader-page-label]');
        if (controls) controls.hidden = !paged;
        const touchPrevious = document.querySelector('[data-reader-touch-prev]');
        const touchNext = document.querySelector('[data-reader-touch-next]');
        if (touchPrevious) touchPrevious.hidden = !paged;
        if (touchNext) touchNext.hidden = !paged;
        if (!paged) return;
        const spreadSize = readerSpreadSizeAt(readerState.pageIndex);
        const lastVisible = Math.min(readerState.pages.length, readerState.pageIndex + spreadSize);
        if (label) label.textContent = spreadSize === 2 && lastVisible > readerState.pageIndex + 1
            ? `第 ${readerState.pageIndex + 1}–${lastVisible} / ${readerState.pages.length} 页`
            : `第 ${readerState.pageIndex + 1} / ${readerState.pages.length} 页`;
        if (previous) previous.disabled = readerState.pageIndex <= 0 && !window.readerHasAdjacentChapter?.(-1);
        if (next) next.disabled = readerState.pageIndex + spreadSize >= readerState.pages.length && !window.readerHasAdjacentChapter?.(1);
        if (touchPrevious) touchPrevious.disabled = readerState.pageIndex <= 0 && !window.readerHasAdjacentChapter?.(-1);
        if (touchNext) touchNext.disabled = readerState.pageIndex + spreadSize >= readerState.pages.length && !window.readerHasAdjacentChapter?.(1);
    }

    function readerVisiblePagesOverflow() {
        return Array.from(document.querySelectorAll('[data-reader-content] > .desktop-reader-page-deck > [data-reader-page]')).some((node) => (
            node.scrollHeight > node.clientHeight + 2
        ));
    }

    function scheduleReaderPageFit(locator) {
        if (readerPageFitFrame) window.cancelAnimationFrame(readerPageFitFrame);
        readerPageFitFrame = window.requestAnimationFrame(() => {
            readerPageFitFrame = window.requestAnimationFrame(() => {
                readerPageFitFrame = 0;
                if (readerState.effectiveLayoutMode === 'flow') return;
                if (!readerVisiblePagesOverflow()) return;
                if (readerPageFitAttempts >= 3) return;
                readerPageFitAttempts += 1;
                readerPageFitScale = Math.max(0.72, readerPageFitScale * 0.88);
                if (typeof clearReaderLayoutCache === 'function') clearReaderLayoutCache();
                renderReaderPages(locator);
            });
        });
    }

    function renderReaderPages(locator) {
        stopReaderDeckTransition();
        const metrics = readerLayoutMetrics();
        const content = metrics.content;
        readerState.renderedViewportSize = `${metrics.width}x${metrics.height}`;
        const baseKey = readerLayoutKey(metrics);
        if (baseKey !== readerPageFitBaseKey) {
            readerPageFitBaseKey = baseKey;
            readerPageFitScale = 1;
            readerPageFitAttempts = 0;
        }
        const key = `${baseKey}|measured:1|fit:${readerPageFitScale}`;
        let pages = readerState.layoutCache.get(key);
        if (!validReaderPages(pages)) {
            readerState.layoutCache.delete(key);
            const estimated = window.DraftHarborReaderLayout.estimatePageCapacity({
                pageWidth: metrics.pageWidth,
                pageHeight: metrics.pageHeight,
                fontSize: readerState.fontSize,
                lineHeight: readerState.lineHeight,
                fontWeight: readerState.fontWeight || 400,
                bookSpine: readerState.bookSpine || 28,
                orphanLines: readerState.orphanLines || 2,
                widowLines: readerState.widowLines || 2,
                letterSpacing: readerState.letterSpacing || 0,
                paragraphSpacing: readerState.paragraphSpacing,
                pageMargin: metrics.pageMargin
            });
            const capacity = Math.max(64, Math.floor(estimated * readerPageFitScale));
            pages = buildMeasuredReaderPages(metrics, capacity)
                || window.DraftHarborReaderLayout.buildReaderPages(readerState.currentChapter, {
                    capacity,
                    orphanLines: readerState.orphanLines || 2,
                    widowLines: readerState.widowLines || 2
                });
            cacheReaderPages(key, pages);
        }
        readerState.pages = pages;
        readerState.actualFontFamily = metrics.actualFontFamily;
        if (typeof syncReaderSettingsControls === 'function') syncReaderSettingsControls();
        let pageIndex = locator
            ? window.DraftHarborReaderLayout.pageIndexForLocator(pages, locator)
            : Math.max(0, Math.min(pages.length - 1, readerState.pageIndex || 0));
        const fixedDouble = metrics.effective === 'double-page'
            || (metrics.effective === 'illustrated' && readerIllustratedInlineActive());
        if (fixedDouble) pageIndex -= pageIndex % 2;
        readerState.pageIndex = pageIndex;
        content.replaceChildren();
        const deck = document.createElement('div');
        deck.className = 'desktop-reader-page-deck';
        applyReaderDeckGeometry(deck, metrics);
        const spreadSize = readerSpreadSizeAt(pageIndex);
        const showTwoTextPages = spreadSize === 2 && !!pages[pageIndex + 1];
        const hasSideIllustration = metrics.effective === 'illustrated'
            && !readerIllustratedInlineActive()
            && readerPageHasIllustrations(pages[pageIndex]);
        deck.dataset.readerSpread = showTwoTextPages ? 'double' : 'single';
        if (metrics.effective === 'illustrated' && showTwoTextPages) deck.dataset.readerIllustratedDouble = 'true';
        deck.style.setProperty('--reader-illustrated-page-width', `${metrics.pageWidth}px`);
        deck.appendChild(renderReaderPage(pages[pageIndex], pageIndex, {
            totalPages: pages.length,
            spreadRole: (showTwoTextPages || hasSideIllustration) ? 'left' : 'single'
        }));
        if (showTwoTextPages) {
            deck.appendChild(renderReaderPage(pages[pageIndex + 1], pageIndex + 1, {
                totalPages: pages.length,
                spreadRole: 'right'
            }));
        }
        window.appendReaderIllustrationPane?.(deck, pages[pageIndex], metrics.effective);
        content.appendChild(deck);
        readerState.prefetchedPages = [pages[pageIndex - spreadSize], pages[pageIndex + spreadSize]].filter(Boolean);
        content.scrollTop = 0;
        updateReaderPageControls();
        window.syncReaderIllustrationControls?.();
        scheduleReaderPageFit(locator);
        return deck;
    }

    function renderReaderReading(options = {}) {
        if (!readerState.currentChapter || !window.DraftHarborReaderLayout) return;
        window.stopReaderPageFlip?.();
        stopReaderDeckTransition();
        const metrics = readerLayoutMetrics();
        if (!metrics.content || !metrics.width || !metrics.height) return;
        readerState.renderedViewportSize = `${metrics.width}x${metrics.height}`;
        const requestedLocator = options.locator || readerState.anchorLocator
            || readerState.documentRecordState && readerState.documentRecordState.positionLocator;
        const locator = requestedLocator && requestedLocator.chapterId === readerState.activeChapterId
            ? requestedLocator
            : null;
        readerState.effectiveLayoutMode = metrics.effective;
        readerState.anchorLocator = locator || null;
        metrics.content.dataset.readerLayout = metrics.effective;
        if (metrics.effective === 'flow') {
            readerState.pages = [];
            renderReaderFlow(locator, { preserveRatio: options.preserveFlowRatio === true });
            updateReaderPageControls();
        } else {
            renderReaderPages(locator);
        }
        if (window.renderReaderAnnotationMarks) window.renderReaderAnnotationMarks();
    }

    function scheduleReaderReflow(options = {}) {
        if (options.viewportOnly && readerReflowTimer) return;
        const scheduledLocator = captureReaderPositionLocator() || readerState.anchorLocator;
        if (readerReflowTimer) window.clearTimeout(readerReflowTimer);
        readerReflowTimer = window.setTimeout(() => {
            readerReflowTimer = null;
            if (options.viewportOnly) {
                const content = document.querySelector('[data-reader-content]');
                if (!content || !content.clientWidth || !content.clientHeight
                    || readerState.renderedViewportSize === `${content.clientWidth}x${content.clientHeight}`) return;
            }
            // Navigation can happen while a resize/settings reflow is pending.
            const locator = captureReaderPositionLocator() || readerState.anchorLocator || scheduledLocator;
            const activeLocator = locator && locator.chapterId === readerState.activeChapterId
                ? locator
                : (readerState.anchorLocator && readerState.anchorLocator.chapterId === readerState.activeChapterId
                    ? readerState.anchorLocator : null);
            readerState.anchorLocator = activeLocator;
            renderReaderReading({ locator: activeLocator });
            updateReaderWorkspaceProgress();
        }, 120);
    }

    function maybeShiftReaderFlowWindow() {
        if (readerState.effectiveLayoutMode !== 'flow' || readerFlowShiftFrame) return;
        const content = document.querySelector('[data-reader-content]');
        const blocks = readerState.currentChapter && readerState.currentChapter.blocks || [];
        if (!content || blocks.length <= 73 || content.scrollHeight <= content.clientHeight) return;
        const chapter = readerState.currentChapter;
        const navigationRequest = readerState.r;
        readerFlowShiftFrame = window.requestAnimationFrame(() => {
            readerFlowShiftFrame = null;
            if (readerState.currentChapter !== chapter || readerState.r !== navigationRequest
                || readerState.effectiveLayoutMode !== 'flow' || !content.clientHeight) return;
            const ratio = content.scrollTop / Math.max(1, content.scrollHeight - content.clientHeight);
            const approximate = Math.max(0, Math.min(blocks.length - 1, Math.round(ratio * (blocks.length - 1))));
            const range = readerState.virtualWindow;
            if (approximate < range.start + 10 || approximate >= range.end - 10) {
                const next = window.DraftHarborReaderLayout.flowWindowForAnchor(blocks.length, approximate);
                if (next.start === range.start && next.end === range.end) return;
                renderReaderFlow(createReaderLocatorAt(blocks[approximate].blockId, 0), { preserveRatio: true });
            }
        });
    }

    function queueReaderPageTurn(delta, options = {}) {
        window.readerTtsPauseForNavigation?.();
        if (options.source && typeof readerCanPageTurn === 'function' && !readerCanPageTurn(options.source)) return false;
        if (readerState.effectiveLayoutMode === 'flow') return false;
        readerState.pendingPageDelta += Number(delta) || 0;
        if (readerState.pageTurnFrame || readerState.chapterPageTurnPromise) return true;
        const chapter = readerState.currentChapter;
        const navigationRequest = readerState.r;
        const layoutMode = readerState.effectiveLayoutMode;
        readerState.pageTurnFrame = window.requestAnimationFrame(() => {
            readerState.pageTurnFrame = null;
            if (document.querySelector('dialog[open]')) {
                readerState.pendingPageDelta = 0;
                return;
            }
            if (readerState.currentChapter !== chapter || readerState.r !== navigationRequest
                || readerState.effectiveLayoutMode !== layoutMode) {
                readerState.pendingPageDelta = 0;
                return;
            }
            const pendingDelta = readerState.pendingPageDelta;
            const target = readerTargetPageIndex(readerState.pageIndex, pendingDelta);
            readerState.pendingPageDelta = 0;
            if (target === readerState.pageIndex) {
                const direction = pendingDelta < 0 ? -1 : pendingDelta > 0 ? 1 : 0;
                if (!direction || typeof window.navigateReaderChapterPageTurn !== 'function') return;
                readerState.chapterPageTurnPromise = window.navigateReaderChapterPageTurn(direction)
                    .catch((error) => console.warn('Reader chapter page turn failed.', error))
                    .finally(() => {
                        readerState.chapterPageTurnPromise = null;
                        if (readerState.pendingPageDelta) queueReaderPageTurn(0);
                    });
                return;
            }
            const content = document.querySelector('[data-reader-content]');
            const currentDeck = content && (content.querySelector('.desktop-reader-page-transition-layer .desktop-reader-page-deck.is-reader-transitioning-in')
                || content.querySelector('.desktop-reader-page-deck'));
            const outgoingDeck = currentDeck ? currentDeck.cloneNode(true) : null;
            const position = window.DraftHarborReaderLayout.locatorPositionForPage(readerState.pages, target);
            readerState.anchorLocator = position ? createReaderLocatorAt(position.blockId, position.offset) : readerState.anchorLocator;
            readerState.pageIndex = target;
            const incomingDeck = renderReaderPages(readerState.anchorLocator);
            animateReaderPageTurn(pendingDelta < 0 ? -1 : 1, { outgoingDeck, incomingDeck });
            updateReaderWorkspaceProgress();
        });
        return true;
    }

    function stopReaderDeckTransition() {
        readerDeckTransitionSession?.finish();
    }

    function readerDeckSheets(deck) {
        return deck ? Array.from(deck.children).filter((child) => (
            child.classList.contains('desktop-reader-page')
            || child.classList.contains('desktop-reader-illustration-pane')
        )) : [];
    }

    function lockReaderTransitionSpine(deck, transition, direction, phase) {
        const sheets = readerDeckSheets(deck);
        if (!deck || (deck.dataset.readerSpread !== 'double' && sheets.length < 2) || !['slide', 'cover'].includes(transition)) return;
        deck.classList.add('is-reader-spine-locked');
        const motionName = transition === 'slide'
            ? `reader-page-slide-${phase}-${direction}`
            : phase === 'in' ? `reader-page-cover-in-${direction}` : '';
        if (motionName) {
            const duration = transition === 'slide' ? 240 : 280;
            deck.style.setProperty('--reader-spread-page-motion', `${motionName} ${duration}ms cubic-bezier(0.22, 0.72, 0.25, 1) both`);
        }
        sheets.forEach((sheetNode) => {
            const slot = document.createElement('div');
            slot.className = 'desktop-reader-transition-page-slot';
            sheetNode.replaceWith(slot);
            slot.appendChild(sheetNode);
        });
    }

    function animateReaderPageTurn(direction, context = {}) {
        const content = document.querySelector('[data-reader-content]');
        const transitionApi = window.DraftHarborReaderTransition;
        const adapter = transitionApi && typeof transitionApi.createReaderTransitionAdapter === 'function'
            ? transitionApi.createReaderTransitionAdapter({
                transition: readerState.pageTransition,
                reducedMotion: typeof readerReducedMotionActive === 'function' && readerReducedMotionActive(),
                direction
            }) : { transition: typeof readerEffectiveTransition === 'function' ? readerEffectiveTransition() : 'none', durationMs: 0 };
        const transition = adapter.transition;
        const outgoingDeck = context.outgoingDeck;
        const incomingDeck = context.incomingDeck;
        stopReaderDeckTransition();
        if (!content || transition === 'none') return;

        if (transition === 'curl' && typeof window.startReaderPageFlip === 'function' && window.startReaderPageFlip({
            content,
            outgoingDeck,
            incomingDeck,
            direction,
            durationMs: adapter.durationMs
        })) return;

        if (!outgoingDeck || !incomingDeck || !content.contains(incomingDeck)) return;

        const layer = document.createElement('div');
        layer.className = 'desktop-reader-page-transition-layer';
        layer.dataset.readerTransition = transition;
        layer.dataset.readerDirection = direction < 0 ? 'previous' : 'next';
        layer.setAttribute('aria-hidden', 'true');
        layer.inert = true;
        const contentStyle = window.getComputedStyle(content);
        layer.style.inset = `${contentStyle.paddingTop} ${contentStyle.paddingRight} ${contentStyle.paddingBottom} ${contentStyle.paddingLeft}`;

        outgoingDeck.classList.remove('is-reader-transitioning', 'is-reader-transitioning-in', 'is-reader-transitioning-out');
        outgoingDeck.classList.add('is-reader-transitioning-out');
        outgoingDeck.dataset.readerTransition = transition;
        outgoingDeck.dataset.readerDirection = layer.dataset.readerDirection;
        outgoingDeck.setAttribute('aria-hidden', 'true');
        outgoingDeck.inert = true;

        const animatedIncomingDeck = incomingDeck.cloneNode(true);
        animatedIncomingDeck.classList.add('is-reader-transitioning-in');
        animatedIncomingDeck.dataset.readerTransition = transition;
        animatedIncomingDeck.dataset.readerDirection = layer.dataset.readerDirection;
        lockReaderTransitionSpine(outgoingDeck, transition, layer.dataset.readerDirection, 'out');
        lockReaderTransitionSpine(animatedIncomingDeck, transition, layer.dataset.readerDirection, 'in');
        layer.append(outgoingDeck, animatedIncomingDeck);
        content.appendChild(layer);

        const animatedIncomingTarget = animatedIncomingDeck.querySelector('.desktop-reader-transition-page-slot > :first-child')
            || animatedIncomingDeck;

        let timer;
        let finished = false;
        const finish = () => {
            if (finished) return;
            finished = true;
            window.clearTimeout(timer);
            layer.remove();
            if (readerDeckTransitionSession?.finish === finish) {
                content.classList.remove('is-reader-deck-transition-active');
                readerDeckTransitionSession = null;
            }
        };
        readerDeckTransitionSession = { finish };
        animatedIncomingTarget.addEventListener('animationend', (event) => {
            if (event.target === animatedIncomingTarget) finish();
        });

        // Match the curl adapter's double-buffer sequence: lay out the complete
        // snapshots, prime their animation state, then hide the authoritative deck.
        layer.getBoundingClientRect();
        layer.classList.add('is-reader-transitioning');
        window.getComputedStyle(animatedIncomingTarget).transform;
        content.classList.add('is-reader-deck-transition-active');
        timer = window.setTimeout(finish, Math.max(360, Number(adapter.durationMs) + 140));
    }
