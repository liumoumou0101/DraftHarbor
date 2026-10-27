(function () {
    'use strict';
    const STORAGE_KEY = 'draftharbor.companion.placement.v1';
    let root, bound = false, mode = 'float', placement = { x: null, y: 60, width: 620, height: 780 }, returnFocus = null;
    const query = selector => root && root.querySelector(selector);
    const emit = (name, detail = {}) => window.dispatchEvent(new CustomEvent(`companion:${name}`, { detail }));
    function save() { try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...placement, mode })); } catch (_) { /* Placement is optional in private windows. */ } }
    function load() {
        try {
            const saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || 'null');
            if (!saved || typeof saved !== 'object') return;
            for (const key of ['x', 'y', 'width', 'height']) if (Number.isFinite(saved[key])) placement[key] = saved[key];
            if (['float', 'dock', 'expand'].includes(saved.mode)) mode = saved.mode;
        } catch (_) { /* A corrupt placement must never prevent opening. */ }
    }
    function refresh() {
        if (!root) return;
        const vw = window.innerWidth, vh = window.innerHeight, gap = vw < 600 ? 8 : 16;
        const actualMode = mode === 'dock' && vw < 1100 ? 'float' : mode;
        root.dataset.mode = actualMode;
        const main = document.querySelector('.desktop-main');
        const width = actualMode === 'expand' ? Math.min(1180, vw - gap * 2) : Math.min(Math.max(420, placement.width), actualMode === 'dock' ? Math.min(680, vw * .4) : vw - gap * 2);
        const height = actualMode === 'float' ? Math.min(Math.max(400, placement.height), vh - gap * 2) : vh - gap * 2;
        const x = actualMode === 'dock' ? vw - width - gap : actualMode === 'expand' ? (vw - width) / 2 : Math.max(gap, Math.min(placement.x === null ? vw - width - 28 : placement.x, vw - width - gap));
        const y = actualMode === 'float' ? Math.max(gap, Math.min(placement.y, vh - height - gap)) : gap;
        Object.assign(root.style, { left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px` });
        if (main) {
            const reserve = !root.hidden && actualMode === 'dock' ? width + gap * 2 : 0;
            main.style.setProperty('--companion-reserved-width', `${reserve}px`);
            main.classList.toggle('has-companion-dock', reserve > 0);
        }
        root.querySelectorAll('[data-companion-mode]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.companionMode === actualMode)));
    }
    function open() {
        if (!bound) bind();
        if (!root) return;
        if (root.hidden) { returnFocus = document.activeElement; root.hidden = false; refresh(); emit('opened'); }
        const input = query('[data-workshop-input]');
        (input?.getClientRects().length ? input : query('[data-companion-tab][aria-pressed="true"]'))?.focus({ preventScroll: true });
    }
    function close() {
        if (!root) return;
        const ownedFocus = root.contains(document.activeElement);
        root.hidden = true;
        for (const name of ['model', 'history']) showPanel(name, false);
        refresh();
        if (ownedFocus && returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    }
    function setMode(value) { if (!['float', 'dock', 'expand'].includes(value)) return; mode = value; refresh(); save(); }
    function showPanel(name, visible) {
        const panel = query(`[data-companion-${name}${name === 'model' ? '-panel' : ''}]`);
        if (panel) panel.hidden = !visible;
        query(`[data-companion-${name}-toggle]`)?.setAttribute('aria-expanded', String(visible));
    }
    function chooseTab(tab) {
        root.querySelectorAll('[data-companion-tab]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.companionTab === tab)));
        root.querySelectorAll('[data-companion-pane]').forEach(panel => { panel.hidden = panel.dataset.companionPane !== tab; });
        emit('tab', { tab });
    }
    function bindPointer(handle, resize) {
        if (!handle) return;
        handle.addEventListener('pointerdown', event => {
            if (event.button !== 0 || event.target.closest('button, input, textarea, select, a') || root.dataset.mode !== 'float') return;
            const bounds = root.getBoundingClientRect(), startX = event.clientX, startY = event.clientY;
            event.preventDefault(); handle.setPointerCapture(event.pointerId);
            const move = current => {
                placement = resize ? { x: bounds.x, y: bounds.y, width: bounds.width + current.clientX - startX, height: bounds.height + current.clientY - startY } : { ...placement, x: bounds.x + current.clientX - startX, y: bounds.y + current.clientY - startY };
                refresh();
            };
            const finish = () => {
                const end = root.getBoundingClientRect(); placement = { x: end.x, y: end.y, width: end.width, height: end.height }; save();
                handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', finish); handle.removeEventListener('pointercancel', finish);
            };
            handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', finish); handle.addEventListener('pointercancel', finish);
        });
    }
    function bind() {
        if (bound) return;
        root = document.querySelector('[data-companion-shell]'); if (!root) return;
        bound = true; load(); refresh();
        query('[data-companion-close]')?.addEventListener('click', close);
        root.querySelectorAll('[data-companion-mode]').forEach(button => button.addEventListener('click', () => setMode(button.dataset.companionMode)));
        root.querySelectorAll('[data-companion-tab]').forEach(button => button.addEventListener('click', () => chooseTab(button.dataset.companionTab)));
        for (const name of ['model', 'history']) query(`[data-companion-${name}-toggle]`)?.addEventListener('click', () => {
            const panel = query(`[data-companion-${name}${name === 'model' ? '-panel' : ''}]`);
            const visible = panel?.hidden; showPanel(name === 'model' ? 'history' : 'model', false); showPanel(name, visible);
            if (visible && name === 'model') emit('model', { action: 'open' });
        });
        query('[data-companion-context-reset]')?.addEventListener('click', () => emit('context-request'));
        query('[data-companion-model-apply]')?.addEventListener('click', () => emit('model', { action: 'apply', providerProfileId: query('[data-companion-provider]')?.value || '', model: query('[data-companion-model]')?.value.trim() || '' }));
        window.addEventListener('resize', refresh);
        document.addEventListener('keydown', event => {
            if (event.ctrlKey && event.shiftKey && event.code === 'Space') { event.preventDefault(); open(); return; }
            if (event.key !== 'Escape' || root.hidden || (!root.contains(document.activeElement) && document.activeElement !== document.body)) return;
            for (const name of ['model', 'history']) {
                const panel = query(`[data-companion-${name}${name === 'model' ? '-panel' : ''}]`);
                if (panel && !panel.hidden) { event.preventDefault(); showPanel(name, false); query(`[data-companion-${name}-toggle]`)?.focus(); return; }
            }
            const handoff = query('[data-companion-handoff-panel]');
            if (handoff && !handoff.hidden) { event.preventDefault(); query('[data-companion-handoff-cancel]')?.click(); return; }
            event.preventDefault(); close();
        });
        bindPointer(query('[data-companion-drag]'), false); bindPointer(query('[data-companion-resize]'), true);
    }
    window.CompanionShell = { bind, open, close, setMode, isOpen: () => !!root && !root.hidden, refresh };
})();


