export type TerminalKeyAction =
    | 'nextTab'
    | 'prevTab'
    | 'newTab'
    | 'closeTab'
    | 'renameTab'
    | 'copy'
    | 'paste'
    | 'zoomIn'
    | 'zoomOut'
    | 'zoomReset'
    | 'clear';

export type TerminalKeybindings = Record<TerminalKeyAction, string>;

export interface KeybindingMeta {
    action: TerminalKeyAction;
    label: string;
    description: string;
}

export const KEYBINDING_CATALOG: KeybindingMeta[] = [
    { action: 'nextTab', label: 'Next Tab', description: 'Switch to the next terminal tab' },
    { action: 'prevTab', label: 'Previous Tab', description: 'Switch to the previous terminal tab' },
    { action: 'newTab', label: 'New Terminal', description: 'Create a new terminal using the default profile' },
    { action: 'closeTab', label: 'Close Active Tab', description: 'Kill and close the active terminal tab' },
    { action: 'renameTab', label: 'Rename Active Tab', description: 'Rename the active terminal tab inline' },
    { action: 'copy', label: 'Copy Selection', description: 'Copy selected text in active terminal' },
    { action: 'paste', label: 'Paste Clipboard', description: 'Paste clipboard text into active terminal' },
    { action: 'zoomIn', label: 'Zoom In', description: 'Increase terminal font size' },
    { action: 'zoomOut', label: 'Zoom Out', description: 'Decrease terminal font size' },
    { action: 'zoomReset', label: 'Reset Font Size', description: 'Reset terminal font size to default (13px)' },
    { action: 'clear', label: 'Clear Scrollback', description: 'Clear active terminal viewport & scrollback' },
];

export const DEFAULT_KEYBINDINGS: TerminalKeybindings = {
    nextTab: 'Alt+Shift+L',
    prevTab: 'Alt+Shift+H',
    newTab: 'Alt+Shift+N',
    closeTab: 'Alt+Shift+Q',
    renameTab: 'Alt+Shift+R',
    copy: 'Ctrl+Shift+C',
    paste: 'Ctrl+Shift+V',
    zoomIn: 'Ctrl+=',
    zoomOut: 'Ctrl+-',
    zoomReset: 'Ctrl+0',
    clear: '',
};

const MODIFIER_ONLY_KEYS = new Set([
    'Control',
    'Shift',
    'Alt',
    'Meta',
    'AltGraph',
    'CapsLock',
    'NumLock',
    'ScrollLock',
]);

function normalizeKeyToken(rawKey: string): string {
    const k = String(rawKey || '').trim();
    if (!k) return '';
    const lower = k.toLowerCase();
    if (lower === ' ') return 'Space';
    if (lower === 'spacebar' || lower === 'space') return 'Space';
    if (lower === 'esc' || lower === 'escape') return 'Escape';
    if (lower === 'return' || lower === 'enter') return 'Enter';
    if (lower === 'tab') return 'Tab';
    if (lower === 'pageup' || lower === 'pgup') return 'PageUp';
    if (lower === 'pagedown' || lower === 'pgdown' || lower === 'pgdn') return 'PageDown';
    if (lower === 'arrowleft' || lower === 'left') return 'ArrowLeft';
    if (lower === 'arrowright' || lower === 'right') return 'ArrowRight';
    if (lower === 'arrowup' || lower === 'up') return 'ArrowUp';
    if (lower === 'arrowdown' || lower === 'down') return 'ArrowDown';
    if (lower === 'plus') return '+';
    if (lower === 'minus') return '-';
    if (/^f\d{1,2}$/i.test(k)) return k.toUpperCase();
    if (k.length === 1) return k.toUpperCase();
    return k;
}

export function normalizeKeyChord(raw: string): string {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return '';
    const parts = trimmed.split('+').map((p) => p.trim()).filter(Boolean);
    if (parts.length === 0) return '';

    let ctrl = false;
    let alt = false;
    let shift = false;
    let meta = false;
    let mainKey = '';

    for (const part of parts) {
        const lower = part.toLowerCase();
        if (lower === 'ctrl' || lower === 'control' || lower === 'cmdorctrl') {
            ctrl = true;
        } else if (lower === 'alt' || lower === 'option') {
            alt = true;
        } else if (lower === 'shift') {
            shift = true;
        } else if (lower === 'meta' || lower === 'cmd' || lower === 'super' || lower === 'win') {
            meta = true;
        } else {
            mainKey = normalizeKeyToken(part);
        }
    }

    if (!mainKey) return '';
    const out: string[] = [];
    if (ctrl) out.push('Ctrl');
    if (alt) out.push('Alt');
    if (shift) out.push('Shift');
    if (meta) out.push('Meta');
    out.push(mainKey);
    return out.join('+');
}

export function sanitizeKeybindings(raw: Partial<Record<TerminalKeyAction, string>> | null | undefined): TerminalKeybindings {
    const out: TerminalKeybindings = { ...DEFAULT_KEYBINDINGS };
    if (!raw || typeof raw !== 'object') {
        return out;
    }
    for (const meta of KEYBINDING_CATALOG) {
        const val = (raw as any)[meta.action];
        if (typeof val === 'string') {
            out[meta.action] = val.trim() === '' ? '' : normalizeKeyChord(val);
        }
    }
    return out;
}

export interface KeyInputLike {
    key: string;
    code?: string;
    ctrlKey?: boolean;
    shiftKey?: boolean;
    altKey?: boolean;
    metaKey?: boolean;
}

function codeToKeyToken(code?: string): string {
    const c = String(code || '').trim();
    if (!c) return '';
    if (/^Key[A-Z]$/i.test(c)) return c.slice(3).toUpperCase();
    if (/^Digit[0-9]$/.test(c)) return c.slice(5);
    if (/^F\d{1,2}$/i.test(c)) return c.toUpperCase();
    switch (c) {
        case 'Equal':
            return '=';
        case 'Minus':
            return '-';
        case 'BracketLeft':
            return '[';
        case 'BracketRight':
            return ']';
        case 'Backslash':
            return '\\';
        case 'Semicolon':
            return ';';
        case 'Quote':
            return "'";
        case 'Backquote':
            return '`';
        case 'Comma':
            return ',';
        case 'Period':
            return '.';
        case 'Slash':
            return '/';
        case 'Space':
            return 'Space';
        case 'Tab':
            return 'Tab';
        case 'Enter':
        case 'NumpadEnter':
            return 'Enter';
        case 'Escape':
            return 'Escape';
        case 'Backspace':
            return 'Backspace';
        default:
            return '';
    }
}

export function keyEventToChord(ev: KeyInputLike): string {
    const key = String(ev.key || '');
    if ((!key && !ev.code) || MODIFIER_ONLY_KEYS.has(key)) {
        return '';
    }

    let token = '';
    const isUnusableKey =
        !key ||
        key === 'Dead' ||
        key === 'Unidentified' ||
        key === 'Process' ||
        (key.length === 1 && key.charCodeAt(0) > 126);

    if (!isUnusableKey) {
        token = normalizeKeyToken(key);
    }
    if (!token || isUnusableKey) {
        token = codeToKeyToken(ev.code);
    }
    if (!token) return '';

    // Require at least one modifier unless it is a function key (F1..F12),
    // otherwise normal typing characters could match as shortcuts.
    const hasMod = Boolean(ev.ctrlKey || ev.altKey || ev.metaKey);
    if (!hasMod && !/^F\d{1,2}$/.test(token)) {
        return '';
    }

    const parts: string[] = [];
    if (ev.ctrlKey) parts.push('Ctrl');
    if (ev.altKey) parts.push('Alt');
    // Treat '+'/'_' shift side carefully: if Ctrl+= is pressed without Shift, no Shift token.
    if (ev.shiftKey) parts.push('Shift');
    if (ev.metaKey) parts.push('Meta');
    parts.push(token);
    return parts.join('+');
}

export function matchKeybinding(ev: KeyInputLike, bindings: TerminalKeybindings): TerminalKeyAction | null {
    const chord = keyEventToChord(ev);
    if (!chord) return null;

    // Also accept Ctrl+Shift++ as alias when configured binding is Ctrl+=
    const altNormalized = chord === 'Ctrl+Shift++' ? 'Ctrl+=' : chord;

    for (const meta of KEYBINDING_CATALOG) {
        const configured = bindings[meta.action];
        if (!configured) continue;
        const normCfg = normalizeKeyChord(configured);
        if (normCfg && (normCfg === chord || normCfg === altNormalized)) {
            return meta.action;
        }
    }
    return null;
}

export function getRelativeTabId(tabOrder: string[], activeId: string | null, delta: -1 | 1): string | null {
    if (tabOrder.length === 0) {
        return null;
    }
    if (!activeId) {
        return tabOrder[0];
    }
    const idx = tabOrder.indexOf(activeId);
    if (idx === -1) {
        return tabOrder[0];
    }
    const nextIdx = (idx + delta + tabOrder.length) % tabOrder.length;
    return tabOrder[nextIdx];
}

export interface PastePayloadOptions {
    bracketedPasteMode?: boolean;
    profileKind?: 'shell' | 'ai-agent';
}

/**
 * Formats clipboard text for PTY injection without triggering accidental Enter submissions.
 * On Windows ConPTY, `\r` inside `\x1b[200~...\x1b[201~` is interpreted as Submit by Ink/CLI TUIs,
 * whereas `\n` (LF) with trailing newlines stripped inserts text cleanly without submitting.
 */
export function formatTerminalPastePayload(rawText: string, options?: PastePayloadOptions): string {
    const normalized = String(rawText || '')
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n')
        .replace(/\n+$/, '');
    if (!normalized) {
        return '';
    }
    if (options?.bracketedPasteMode) {
        return `\x1b[200~${normalized}\x1b[201~`;
    }
    if (options?.profileKind === 'ai-agent') {
        return normalized.replace(/\n/g, '\x1b\r');
    }
    return normalized.replace(/\n/g, ' ');
}
