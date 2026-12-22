(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.DraftHarborReaderTheme = factory();
    }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    const THEME_SCHEMA_VERSION = 1;
    const BUILTIN_THEME_IDS = Object.freeze(['paper', 'lamp', 'ink', 'oled']);
    const THEME_ALIASES = Object.freeze({
        white: 'paper',
        eye: 'paper',
        warm: 'lamp',
        sepia: 'lamp',
        dark: 'ink'
    });
    const THEME_NAMES = Object.freeze({
        paper: '书页',
        lamp: '灯下',
        ink: '墨夜',
        oled: '夜黑',
        white: '书页',
        eye: '书页',
        warm: '灯下',
        sepia: '灯下',
        dark: '墨夜'
    });
    const CORE_TOKEN_KEYS = Object.freeze([
        'environment', 'page', 'text', 'mutedText', 'control', 'controlText', 'material', 'effect'
    ]);
    const SHELL_TOKEN_KEYS = Object.freeze([
        'chrome', 'line', 'lineStrong', 'accent', 'accentText', 'danger', 'warning'
    ]);
    const TOKEN_KEYS = Object.freeze([...CORE_TOKEN_KEYS, ...SHELL_TOKEN_KEYS]);
    const PAPER_TOKENS = Object.freeze({
        environment: '#e4dfd5', page: '#faf7f0', text: '#24211c', mutedText: '#6a6358',
        control: '#ede8de', controlText: '#24211c', material: '#f1ece2', effect: '#5c5346',
        chrome: '#f2eee6', line: '#d8d1c4', lineStrong: '#bfb6a5', accent: '#635c40',
        accentText: '#faf7f0', danger: '#a3483e', warning: '#8c6430'
    });
    const LAMP_TOKENS = Object.freeze({
        environment: '#d5c6aa', page: '#f6ebd2', text: '#342818', mutedText: '#6c5a3e',
        control: '#ecdcb8', controlText: '#342818', material: '#efe1c0', effect: '#6b532e',
        chrome: '#efe3c6', line: '#d2c09a', lineStrong: '#b8a074', accent: '#735931',
        accentText: '#f6ebd2', danger: '#a35348', warning: '#8a6828'
    });
    const INK_TOKENS = Object.freeze({
        environment: '#1b1b18', page: '#262521', text: '#e6e0d4', mutedText: '#a89f90',
        control: '#32302a', controlText: '#e6e0d4', material: '#2c2a24', effect: '#000000',
        chrome: '#22211d', line: '#3d3a33', lineStrong: '#524e44', accent: '#b8c18e',
        accentText: '#1e1d19', danger: '#d17872', warning: '#d0a45e'
    });
    const OLED_TOKENS = Object.freeze({
        environment: '#000000', page: '#0a0a0a', text: '#e8e3d8', mutedText: '#b5afa2',
        control: '#171717', controlText: '#e8e3d8', material: '#121212', effect: '#000000',
        chrome: '#0b0b0b', line: '#282828', lineStrong: '#3e3e3e', accent: '#c8c5ab',
        accentText: '#0f0f0f', danger: '#d17872', warning: '#d0a45e'
    });
    const BUILTIN_TOKENS = Object.freeze({
        paper: PAPER_TOKENS,
        lamp: LAMP_TOKENS,
        ink: INK_TOKENS,
        oled: OLED_TOKENS,
        white: PAPER_TOKENS,
        eye: PAPER_TOKENS,
        warm: LAMP_TOKENS,
        sepia: LAMP_TOKENS,
        dark: INK_TOKENS
    });

    function cleanString(value, fallback = '') {
        return String(value === undefined || value === null ? fallback : value).trim();
    }

    function validThemeId(value) {
        const themeId = cleanString(value);
        if (Object.hasOwn(BUILTIN_TOKENS, themeId) || /^user:[a-z0-9][a-z0-9._-]{1,79}$/i.test(themeId)) return themeId;
        throw new Error(`reader themeId is invalid: ${themeId || '(empty)'}`);
    }

    function resolveReaderThemeId(value) {
        const themeId = validThemeId(value);
        return THEME_ALIASES[themeId] || themeId;
    }

    function hexChannels(hex) {
        return [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16));
    }

    function deriveShellTokens(core) {
        const darkPage = luminance(core.page) < 0.35;
        return {
            chrome: core.environment,
            line: darkPage ? '#454138' : '#c9bfae',
            lineStrong: darkPage ? '#5a554a' : '#b4a894',
            accent: core.effect === '#000000' ? core.mutedText : core.effect,
            accentText: core.page,
            danger: darkPage ? '#d17872' : '#a35348',
            warning: darkPage ? '#d0a45e' : '#9a7040'
        };
    }

    function color(value, label) {
        const normalized = cleanString(value).toLowerCase();
        if (!/^#[0-9a-f]{6}$/.test(normalized)) throw new Error(`${label} must be a six-digit hex color`);
        return normalized;
    }

    function luminance(hex) {
        const channels = [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16) / 255)
            .map((channel) => channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
        return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
    }

    function contrastRatio(first, second) {
        const firstLuminance = luminance(color(first, 'first color'));
        const secondLuminance = luminance(color(second, 'second color'));
        return (Math.max(firstLuminance, secondLuminance) + 0.05) / (Math.min(firstLuminance, secondLuminance) + 0.05);
    }

    function createReaderTheme(input = {}) {
        const themeId = validThemeId(input.themeId || input.id);
        const builtIn = Object.hasOwn(BUILTIN_TOKENS, themeId);
        const sourceTokens = builtIn ? BUILTIN_TOKENS[themeId] : input.tokens;
        if (!sourceTokens || typeof sourceTokens !== 'object' || Array.isArray(sourceTokens)) throw new Error('reader theme tokens are required');
        const core = Object.fromEntries(CORE_TOKEN_KEYS.map((key) => [key, color(sourceTokens[key], `reader theme ${key}`)]));
        const derived = deriveShellTokens(core);
        const tokens = Object.fromEntries(TOKEN_KEYS.map((key) => {
            const raw = sourceTokens[key];
            return [key, raw ? color(raw, `reader theme ${key}`) : derived[key]];
        }));
        if (contrastRatio(tokens.text, tokens.page) < 4.5) throw new Error('reader theme text/page contrast must be at least 4.5:1');
        if (contrastRatio(tokens.controlText, tokens.control) < 4.5) throw new Error('reader theme control contrast must be at least 4.5:1');
        if (contrastRatio(tokens.accentText, tokens.accent) < 4.5) throw new Error('reader theme accent contrast must be at least 4.5:1');
        return Object.freeze({
            schemaVersion: THEME_SCHEMA_VERSION,
            themeId,
            canonicalId: resolveReaderThemeId(themeId),
            name: cleanString(input.name, THEME_NAMES[themeId] || themeId) || themeId,
            builtIn,
            tokens: Object.freeze(tokens)
        });
    }

    function builtInReaderThemes() {
        return BUILTIN_THEME_IDS.map((themeId) => createReaderTheme({ themeId }));
    }

    return {
        THEME_SCHEMA_VERSION,
        TOKEN_KEYS,
        CORE_TOKEN_KEYS,
        SHELL_TOKEN_KEYS,
        BUILTIN_THEME_IDS,
        THEME_ALIASES,
        THEME_NAMES,
        BUILTIN_TOKENS,
        createReaderTheme,
        builtInReaderThemes,
        resolveReaderThemeId,
        hexChannels,
        contrastRatio
    };
});
