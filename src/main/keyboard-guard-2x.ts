import { EventEmitter } from 'events';

export interface TerminalShortcutPayload {
    key: string;
    code: string;
    ctrlKey: boolean;
    shiftKey: boolean;
    altKey: boolean;
    metaKey: boolean;
}

const CHANNEL_SHORTCUT = 'pts-terminal:shortcut';

const INTERCEPTED_CTRL_KEYS = new Set([
    'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm',
    'n', 'o', 'p', 'q', 'r', 's', 't', 'u', 'v', 'w', 'x', 'y', 'z',
    '[', '\\', ']', '^', '_', ' ',
]);

let _terminalFocused = false;
let _detachGuard: (() => void) | null = null;

export function isTerminalFocused2x(): boolean {
    return _terminalFocused;
}

export function setTerminalFocus2x(focused: boolean): boolean {
    _terminalFocused = Boolean(focused);
    return _terminalFocused;
}

export function shouldIntercept2xInput(input: {
    type?: string;
    key?: string;
    code?: string;
    control?: boolean;
    meta?: boolean;
    shift?: boolean;
    alt?: boolean;
}): boolean {
    if (!_terminalFocused || input.type !== 'keyDown') {
        return false;
    }

    const key = String(input.key || '');
    const code = String(input.code || '');
    const lower = key.toLowerCase();

    // Preserve F12 and Ctrl+Shift+I so developers can inspect DevTools.
    if (key === 'F12') {
        return false;
    }
    if ((input.control || input.meta) && input.shift && lower === 'i') {
        return false;
    }

    // Intercept Tab / Shift+Tab before Cocos Creator 2.x FocusMgr / Chromium focus traversal
    // steals focus or plays the Windows error beep sound.
    if (!input.control && !input.alt && !input.meta && (lower === 'tab' || code === 'Tab')) {
        return true;
    }

    if (input.control && !input.alt) {
        if (INTERCEPTED_CTRL_KEYS.has(lower)) {
            return true;
        }
        if (
            key === 'Enter'
            || key === 'Backspace'
            || key === 'Tab'
            || key === 'PageUp'
            || key === 'PageDown'
            || key === '='
            || key === '-'
            || key === '0'
        ) {
            return true;
        }
    }

    if (input.meta && !input.alt && INTERCEPTED_CTRL_KEYS.has(lower)) {
        return true;
    }

    return false;
}

export function attachTerminalKeyboardGuard2x(): () => void {
    if (_detachGuard) {
        return _detachGuard;
    }

    let electron: {
        app?: EventEmitter;
        BrowserWindow?: {
            getAllWindows: () => Array<{
                isDestroyed?: () => boolean;
                webContents?: {
                    id: number;
                    isDestroyed?: () => boolean;
                    isFocused?: () => boolean;
                    on: (event: string, listener: (...args: any[]) => void) => void;
                    removeListener: (event: string, listener: (...args: any[]) => void) => void;
                    send: (channel: string, ...args: any[]) => void;
                };
            }>;
        };
    } | null = null;

    try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        electron = require('electron');
    } catch {
        electron = null;
    }

    if (!electron?.BrowserWindow) {
        _detachGuard = () => {
            _detachGuard = null;
        };
        return _detachGuard;
    }

    const attached = new Map<number, {
        webContents: NonNullable<ReturnType<NonNullable<typeof electron.BrowserWindow>['getAllWindows']>[number]['webContents']>;
        handler: (event: { preventDefault: () => void }, input: any) => void;
    }>();

    const attachWindow = (win: ReturnType<NonNullable<typeof electron.BrowserWindow>['getAllWindows']>[number] | null | undefined): void => {
        if (!win || win.isDestroyed?.()) {
            return;
        }
        const wc = win.webContents;
        if (!wc || wc.isDestroyed?.() || attached.has(wc.id)) {
            return;
        }

        const handler = (event: { preventDefault: () => void }, input: any): void => {
            if (!shouldIntercept2xInput(input)) {
                return;
            }
            if (typeof wc.isFocused === 'function' && !wc.isFocused()) {
                return;
            }

            event.preventDefault();
            const payload: TerminalShortcutPayload = {
                key: String(input.key || ''),
                code: String(input.code || ''),
                ctrlKey: Boolean(input.control),
                shiftKey: Boolean(input.shift),
                altKey: Boolean(input.alt),
                metaKey: Boolean(input.meta),
            };
            try {
                wc.send(CHANNEL_SHORTCUT, payload);
            } catch {
                // Ignore destroyed webContents race during window shutdown.
            }
        };

        wc.on('before-input-event', handler);
        attached.set(wc.id, { webContents: wc, handler });
    };

    try {
        for (const win of electron.BrowserWindow.getAllWindows()) {
            attachWindow(win);
        }
    } catch {
        // Ignore if BrowserWindow list is not ready yet.
    }

    const onWindowCreated = (_event: unknown, win: any): void => {
        attachWindow(win);
    };
    electron.app?.on?.('browser-window-created', onWindowCreated);

    _detachGuard = () => {
        electron?.app?.removeListener?.('browser-window-created', onWindowCreated);
        for (const entry of attached.values()) {
            try {
                if (!entry.webContents.isDestroyed?.()) {
                    entry.webContents.removeListener('before-input-event', entry.handler);
                }
            } catch {
                // Ignore teardown errors on closed windows.
            }
        }
        attached.clear();
        _terminalFocused = false;
        _detachGuard = null;
    };

    return _detachGuard;
}
