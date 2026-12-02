import type { TerminalKeybindings } from './keybindings';

export type TerminalProfileKind = 'shell' | 'ai-agent';

export type TerminalProfileId = string;

export interface TerminalProfileConfig {
    id: string;
    name: string;
    kind: TerminalProfileKind;
    command: string;
    args: string;
    cwd?: string;
    projectDirFlag?: string;
    builtIn?: boolean;
}

export type PtyBackendKind = 'in-process' | 'node-worker';

export type TerminalThemeId = 'catppuccin-mocha' | 'catppuccin-macchiato' | 'cocos-dark' | 'cocos';

export interface TerminalSettings {
    defaultProfile: string;
    profiles: TerminalProfileConfig[];
    keybindings: TerminalKeybindings;
    agyCommand: string;
    agyArgs: string;
    customCommand: string;
    customArgs: string;
    autoStartOnOpen: boolean;
    stripXdgEnv: boolean;
    fontFamily: string;
    fontSize: number;
    lineHeight: number;
    scrollback: number;
    cursorStyle: 'block' | 'underline' | 'bar';
    cursorBlink: boolean;
    theme: TerminalThemeId;
    preferWorkerBackend: boolean;
}

export interface PtySessionInfo {
    id: string;
    title: string;
    profile: string;
    profileKind?: TerminalProfileKind;
    command: string;
    cwd: string;
    pid: number;
    cols: number;
    rows: number;
    running: boolean;
    exitCode?: number;
    backend: PtyBackendKind;
}

export interface PtySessionSnapshot {
    session: PtySessionInfo;
    buffer: string;
}

export interface CreatePtyRequest {
    profile?: string;
    cols?: number;
    rows?: number;
    cwd?: string;
    title?: string;
    command?: string;
    args?: string[];
}
