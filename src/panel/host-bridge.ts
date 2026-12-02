import {
    CreatePtyRequest,
    PtySessionInfo,
    PtySessionSnapshot,
    TerminalSettings,
} from '../core/types';
import type { OpenLinkResult } from '../main/link-opener';
import type { TerminalShortcutPayload } from '../main/keyboard-guard-2x';

declare const Editor: any;

const PKG_NAME = 'pts-terminal';

export function isRenderer2x(): boolean {
    if (typeof Editor === 'undefined') {
        return false;
    }
    return Boolean(Editor.Ipc && !Editor.Message);
}

function getIpcRenderer(): {
    on: (channel: string, listener: (...args: any[]) => void) => void;
    removeListener: (channel: string, listener: (...args: any[]) => void) => void;
} | null {
    try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        return require('electron')?.ipcRenderer || null;
    } catch {
        return null;
    }
}

export async function requestMain<T = any>(action: string, payload?: any): Promise<T> {
    if (typeof Editor === 'undefined') {
        throw new Error('Editor API unavailable');
    }

    if (!isRenderer2x() && Editor.Message?.request) {
        return Editor.Message.request(PKG_NAME, action, payload);
    }

    return new Promise<T>((resolve, reject) => {
        const channel = `${PKG_NAME}:${action}`;
        const cb = (err: any, result: T) => {
            if (err) {
                reject(new Error(typeof err === 'string' ? err : err?.message || String(err)));
            } else {
                resolve(result);
            }
        };

        if (payload === undefined) {
            Editor.Ipc.sendToMain(channel, cb);
        } else {
            Editor.Ipc.sendToMain(channel, payload, cb);
        }
    });
}

export function subscribeHostBroadcast<T = any>(
    eventName: string,
    handler: (payload: T) => void
): () => void {
    const channel = `${PKG_NAME}:${eventName}`;

    if (typeof Editor !== 'undefined' && !isRenderer2x() && Editor.Message?.addBroadcastListener) {
        const listener = (payload: T) => handler(payload);
        Editor.Message.addBroadcastListener(channel, listener);
        return () => {
            try {
                Editor.Message.removeBroadcastListener(channel, listener);
            } catch {
                // Ignore listener cleanup errors during panel close.
            }
        };
    }

    const ipc = getIpcRenderer();
    if (ipc) {
        const listener = (_event: any, payload: T) => handler(payload);
        ipc.on(channel, listener);
        return () => {
            try {
                ipc.removeListener(channel, listener);
            } catch {
                // Ignore listener cleanup errors during panel close.
            }
        };
    }

    return () => {};
}

export function fetchSettings(): Promise<TerminalSettings> {
    return requestMain<TerminalSettings>('get-settings');
}

export function persistSettings(partial: Partial<TerminalSettings>): Promise<TerminalSettings> {
    return requestMain<TerminalSettings>('save-settings', partial);
}

export function ptyCreate(req?: CreatePtyRequest): Promise<PtySessionInfo> {
    return requestMain<PtySessionInfo>('pty-create', req || {});
}

export function ptyWrite(id: string, data: string): void {
    if (!id || !data) {
        return;
    }
    requestMain<boolean>('pty-write', { id, data }).catch(() => {});
}

export function ptyResize(id: string, cols: number, rows: number): void {
    if (!id) {
        return;
    }
    requestMain<boolean>('pty-resize', { id, cols, rows }).catch(() => {});
}

export function ptyKill(id: string): Promise<boolean> {
    return requestMain<boolean>('pty-kill', { id });
}

export function ptyList(): Promise<PtySessionInfo[]> {
    return requestMain<PtySessionInfo[]>('pty-list');
}

export function ptySnapshot(id: string): Promise<PtySessionSnapshot | null> {
    return requestMain<PtySessionSnapshot | null>('pty-snapshot', { id });
}

export function requestOpenLink(target: string, cwd?: string): Promise<OpenLinkResult> {
    return requestMain<OpenLinkResult>('open-link', { target, cwd });
}

export function requestRevealLink(target: string, cwd?: string): Promise<OpenLinkResult> {
    return requestMain<OpenLinkResult>('reveal-link', { target, cwd, reveal: true });
}

export function reportTerminalFocus(focused: boolean): void {
    try {
        if (typeof Editor !== 'undefined' && Editor.UI?.FocusMgr) {
            Editor.UI.FocusMgr.disabled = Boolean(focused);
        }
    } catch {
        // Ignore if FocusMgr is unavailable on 3.x.
    }

    if (!isRenderer2x()) {
        return;
    }

    try {
        Editor.Ipc?.sendToMain?.(`${PKG_NAME}:pty-focus`, Boolean(focused));
    } catch {
        // Ignore focus IPC failures during panel teardown.
    }
}

export function readClipboardText(): string {
    try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { clipboard } = require('electron');
        if (clipboard?.readText) {
            return clipboard.readText() || '';
        }
    } catch {
        // Fallback below if electron clipboard is unavailable.
    }
    return '';
}

export function writeClipboardText(text: string): boolean {
    if (!text) {
        return false;
    }
    try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { clipboard } = require('electron');
        if (clipboard?.writeText) {
            clipboard.writeText(text);
            return true;
        }
    } catch {
        // Fallback below.
    }
    try {
        navigator?.clipboard?.writeText?.(text).catch(() => {});
        return true;
    } catch {
        return false;
    }
}

export function shortcutPayloadToSequence(payload: TerminalShortcutPayload): {
    action: 'copy' | 'paste' | 'copy-or-sigint' | 'zoom-in' | 'zoom-out' | 'zoom-reset' | 'sequence';
    sequence?: string;
} {
    const key = String(payload.key || '');
    const lower = key.toLowerCase();

    if (!payload.ctrlKey && !payload.altKey && !payload.metaKey && (lower === 'tab' || payload.code === 'Tab')) {
        return { action: 'sequence', sequence: payload.shiftKey ? '\x1b[Z' : '\t' };
    }

    if ((payload.ctrlKey || payload.metaKey) && payload.shiftKey) {
        if (lower === 'c') {
            return { action: 'copy' };
        }
        if (lower === 'v') {
            return { action: 'paste' };
        }
    }

    if (payload.ctrlKey && !payload.shiftKey && !payload.altKey) {
        if (lower === 'c') {
            return { action: 'copy-or-sigint' };
        }
        if (lower === 'v') {
            return { action: 'paste' };
        }
        if (key === '=' || key === '+') {
            return { action: 'zoom-in' };
        }
        if (key === '-') {
            return { action: 'zoom-out' };
        }
        if (key === '0') {
            return { action: 'zoom-reset' };
        }
        if (lower >= 'a' && lower <= 'z') {
            const code = lower.charCodeAt(0) - 96;
            return { action: 'sequence', sequence: String.fromCharCode(code) };
        }
        if (key === '[') return { action: 'sequence', sequence: '\x1b' };
        if (key === '\\') return { action: 'sequence', sequence: '\x1c' };
        if (key === ']') return { action: 'sequence', sequence: '\x1d' };
        if (key === '^' || key === '6') return { action: 'sequence', sequence: '\x1e' };
        if (key === '_') return { action: 'sequence', sequence: '\x1f' };
        if (key === ' ') return { action: 'sequence', sequence: '\x00' };
        if (key === 'Backspace') return { action: 'sequence', sequence: '\x17' };
        if (key === 'Enter') return { action: 'sequence', sequence: '\r' };
        if (key === 'Tab') return { action: 'sequence', sequence: '\t' };
    }

    return { action: 'sequence', sequence: '' };
}
