import * as path from 'path';
import { loadSettingsFromDisk, saveSettingsToDisk } from './core/settings';
import { CreatePtyRequest, PtySessionInfo, PtySessionSnapshot, TerminalSettings } from './core/types';
import { attachAssetsWatcher } from './main/assets-watcher-2x';
import { attachTerminalKeyboardGuard2x, setTerminalFocus2x } from './main/keyboard-guard-2x';
import { OpenLinkRequest, OpenLinkResult, openResolvedTarget } from './main/link-opener';
import { PtySessionManager } from './main/pty-host';

declare const Editor: any;

const PKG_NAME = 'pts-terminal';
const SHARED_RUNTIME_KEY = '__ptsTerminalSharedRuntime__';
const HOT_RELOAD_GRACE_MS = 3000;

interface SharedTerminalRuntime {
    ptyManager: PtySessionManager;
    pendingDisposeTimer: ReturnType<typeof setTimeout> | null;
    dataListener: ((ev: { id: string; data: string }) => void) | null;
    exitListener: ((ev: { id: string; exitCode: number }) => void) | null;
    appQuitBound: boolean;
}

function disposeSharedRuntimeNow(): void {
    const g = globalThis as Record<string, any>;
    const rt = g[SHARED_RUNTIME_KEY] as SharedTerminalRuntime | undefined;
    if (!rt) {
        return;
    }
    if (rt.pendingDisposeTimer) {
        clearTimeout(rt.pendingDisposeTimer);
        rt.pendingDisposeTimer = null;
    }
    if (rt.dataListener) {
        rt.ptyManager.removeListener('data', rt.dataListener);
        rt.dataListener = null;
    }
    if (rt.exitListener) {
        rt.ptyManager.removeListener('exit', rt.exitListener);
        rt.exitListener = null;
    }
    rt.ptyManager.disposeAll();
    delete g[SHARED_RUNTIME_KEY];
}

function getOrCreateSharedRuntime(): SharedTerminalRuntime {
    const g = globalThis as Record<string, any>;
    let rt = g[SHARED_RUNTIME_KEY] as SharedTerminalRuntime | undefined;
    if (!rt) {
        rt = {
            ptyManager: new PtySessionManager(),
            pendingDisposeTimer: null,
            dataListener: null,
            exitListener: null,
            appQuitBound: false,
        };
        g[SHARED_RUNTIME_KEY] = rt;
    }
    if (!rt.appQuitBound) {
        rt.appQuitBound = true;
        try {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { app } = require('electron');
            app?.once?.('before-quit', () => {
                disposeSharedRuntimeNow();
            });
        } catch {
            // Headless / test environment without Electron app.
        }
    }
    return rt;
}

function getPtyManager(): PtySessionManager {
    return getOrCreateSharedRuntime().ptyManager;
}

let _detachKeyboardGuard: (() => void) | null = null;
let _detachAssetsWatcher: (() => void) | null = null;
let _lastPtyActivityAt = 0;

function isCocos2x(): boolean {
    if (typeof Editor === 'undefined') {
        return false;
    }
    return Boolean(Editor.Ipc && Editor.Panel && !Editor.Message);
}

function getProjectRoot(): string {
    try {
        if (typeof Editor !== 'undefined') {
            if (Editor.Project?.path) {
                return Editor.Project.path;
            }
            if (Editor.projectPath) {
                return Editor.projectPath;
            }
        }
    } catch {
        // Fallback below for headless unit tests.
    }
    return path.resolve(__dirname, '..', '..', '..', '..');
}

function broadcastToRenderer(channel: string, payload: any): void {
    try {
        if (typeof Editor === 'undefined') {
            return;
        }
        const fullChannel = `${PKG_NAME}:${channel}`;
        if (Editor.Message?.broadcast) {
            Editor.Message.broadcast(fullChannel, payload);
        } else if (Editor.Ipc?.sendToWins) {
            Editor.Ipc.sendToWins(fullChannel, payload);
        }
    } catch {
        // Ignore broadcast failures during editor shutdown.
    }
}

function bindPtyEvents(): void {
    const rt = getOrCreateSharedRuntime();
    if (rt.pendingDisposeTimer) {
        clearTimeout(rt.pendingDisposeTimer);
        rt.pendingDisposeTimer = null;
    }
    if (rt.dataListener) {
        rt.ptyManager.removeListener('data', rt.dataListener);
    }
    if (rt.exitListener) {
        rt.ptyManager.removeListener('exit', rt.exitListener);
    }

    rt.dataListener = (ev: { id: string; data: string }) => {
        _lastPtyActivityAt = Date.now();
        broadcastToRenderer('pty-data', ev);
    };
    rt.exitListener = (ev: { id: string; exitCode: number }) => {
        _lastPtyActivityAt = Date.now();
        broadcastToRenderer('pty-exit', ev);
    };
    rt.ptyManager.on('data', rt.dataListener);
    rt.ptyManager.on('exit', rt.exitListener);
}

export function load(): void {
    bindPtyEvents();
    const projectRoot = getProjectRoot();
    loadSettingsFromDisk(projectRoot);
    if (isCocos2x()) {
        _detachKeyboardGuard = attachTerminalKeyboardGuard2x();
    }
    _detachAssetsWatcher = attachAssetsWatcher({
        projectRoot,
        hasActiveSession: () =>
            getPtyManager().listSessions().some((s) => s.running) || Date.now() - _lastPtyActivityAt < 5000,
    });
}

export function unload(): void {
    if (_detachKeyboardGuard) {
        _detachKeyboardGuard();
        _detachKeyboardGuard = null;
    }
    if (_detachAssetsWatcher) {
        _detachAssetsWatcher();
        _detachAssetsWatcher = null;
    }
    setTerminalFocus2x(false);

    const g = globalThis as Record<string, any>;
    const rt = g[SHARED_RUNTIME_KEY] as SharedTerminalRuntime | undefined;
    if (!rt) {
        return;
    }
    if (rt.dataListener) {
        rt.ptyManager.removeListener('data', rt.dataListener);
        rt.dataListener = null;
    }
    if (rt.exitListener) {
        rt.ptyManager.removeListener('exit', rt.exitListener);
        rt.exitListener = null;
    }

    const hasRunning = rt.ptyManager.listSessions().some((s) => s.running);
    if (!hasRunning) {
        disposeSharedRuntimeNow();
        return;
    }

    // Preserve active ConPTY sessions across Cocos 2.x package hot-reloads (~60ms between unload & load,
    // e.g. triggered by Watching packages when `.git/index` updates). If not reloaded within the grace
    // window (extension disabled/removed), dispose cleanly.
    if (rt.pendingDisposeTimer) {
        clearTimeout(rt.pendingDisposeTimer);
    }
    rt.pendingDisposeTimer = setTimeout(() => {
        disposeSharedRuntimeNow();
    }, HOT_RELOAD_GRACE_MS);
    rt.pendingDisposeTimer.unref?.();
}

export async function openPanel(): Promise<boolean> {
    if (typeof Editor === 'undefined' || !Editor.Panel?.open) {
        return false;
    }
    if (isCocos2x() || (Editor.Package && typeof Editor.Package.panelInfo === 'function')) {
        const candidates = [PKG_NAME, `${PKG_NAME}.default`];
        for (const id of candidates) {
            const info = Editor.Package?.panelInfo?.(id);
            if (info && info.main) {
                Editor.Panel.open(id);
                return true;
            }
        }
        Editor.Panel.open(`${PKG_NAME}.default`);
        return true;
    }
    try {
        await Editor.Panel.open(`${PKG_NAME}.default`);
        return true;
    } catch {
        await Editor.Panel.open(PKG_NAME);
        return true;
    }
}

export async function restartActiveSession(): Promise<boolean> {
    await openPanel();
    broadcastToRenderer('restart-active', {});
    return true;
}

export function getSettings(): TerminalSettings {
    return loadSettingsFromDisk(getProjectRoot());
}

export function saveSettings(partial?: Partial<TerminalSettings>): TerminalSettings {
    const saved = saveSettingsToDisk(partial || {}, getProjectRoot());
    broadcastToRenderer('settings-changed', saved);
    return saved;
}

export async function ptyCreate(req?: CreatePtyRequest): Promise<PtySessionInfo> {
    bindPtyEvents();
    const root = getProjectRoot();
    const settings = loadSettingsFromDisk(root);
    return getPtyManager().createSession(req || {}, settings, root);
}

export function ptyWrite(payload?: { id?: string; data?: string }): boolean {
    if (!payload?.id || typeof payload.data !== 'string') {
        return false;
    }
    return getPtyManager().write(payload.id, payload.data);
}

export function ptyResize(payload?: { id?: string; cols?: number; rows?: number }): boolean {
    if (!payload?.id) {
        return false;
    }
    return getPtyManager().resize(payload.id, Number(payload.cols || 80), Number(payload.rows || 24));
}

export function ptyKill(payload?: { id?: string } | string): boolean {
    const id = typeof payload === 'string' ? payload : payload?.id;
    if (!id) {
        return false;
    }
    return getPtyManager().kill(id);
}

export function ptyList(): PtySessionInfo[] {
    return getPtyManager().listSessions();
}

export function ptySnapshot(payload?: { id?: string } | string): PtySessionSnapshot | null {
    const id = typeof payload === 'string' ? payload : payload?.id;
    if (!id) {
        return null;
    }
    return getPtyManager().getSnapshot(id);
}

export function setTerminalFocus(focused?: boolean): boolean {
    return setTerminalFocus2x(Boolean(focused));
}

export async function openLink(payload?: OpenLinkRequest | string): Promise<OpenLinkResult> {
    const req = typeof payload === 'string' ? { target: payload } : payload || { target: '' };
    return openResolvedTarget(req.target, {
        cwd: req.cwd,
        projectRoot: getProjectRoot(),
        reveal: Boolean(req.reveal),
    });
}

export async function revealLink(payload?: OpenLinkRequest | string): Promise<OpenLinkResult> {
    const req = typeof payload === 'string' ? { target: payload } : payload || { target: '' };
    return openResolvedTarget(req.target, {
        cwd: req.cwd,
        projectRoot: getProjectRoot(),
        reveal: true,
    });
}

export function getPtyManagerForTest(): PtySessionManager {
    return getPtyManager();
}

export const methods = {
    openPanel,
    restartActiveSession,
    ptyCreate,
    ptyWrite,
    ptyResize,
    ptyKill,
    ptyList,
    ptySnapshot,
    setTerminalFocus,
    openLink,
    revealLink,
    getSettings,
    saveSettings,
};

function wrapIpc2x<TArgs extends any[], TResult>(fn: (...args: TArgs) => TResult | Promise<TResult>) {
    return (event: any, ...args: any[]) => {
        Promise.resolve()
            .then(() => fn(...(args as TArgs)))
            .then((res) => {
                if (event?.reply) {
                    event.reply(null, res);
                }
            })
            .catch((err) => {
                if (event?.reply) {
                    event.reply(err?.message || String(err));
                }
            });
    };
}

export const messages: Record<string, any> = {
    'open-panel': () => openPanel(),
    'restart-active': () => restartActiveSession(),
    'pty-create': wrapIpc2x(ptyCreate),
    'pty-write': wrapIpc2x(ptyWrite),
    'pty-resize': wrapIpc2x(ptyResize),
    'pty-kill': wrapIpc2x(ptyKill),
    'pty-list': wrapIpc2x(ptyList),
    'pty-snapshot': wrapIpc2x(ptySnapshot),
    'pty-focus': (event: any, focused: boolean) => {
        const res = setTerminalFocus(focused);
        if (event?.reply) {
            event.reply(null, res);
        }
    },
    'get-settings': wrapIpc2x(getSettings),
    'save-settings': wrapIpc2x(saveSettings),
    'open-link': wrapIpc2x(openLink),
    'reveal-link': wrapIpc2x(revealLink),
};

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        load,
        unload,
        methods,
        messages,
        openPanel,
        restartActiveSession,
        ptyCreate,
        ptyWrite,
        ptyResize,
        ptyKill,
        ptyList,
        ptySnapshot,
        setTerminalFocus,
        openLink,
        revealLink,
        getSettings,
        saveSettings,
        getPtyManagerForTest,
    };
}
