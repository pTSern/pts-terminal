import * as path from 'path';
import {
    PtySessionLinkCollector,
    RecentTerminalLink,
    extractDisplayName,
    parseRawLinkInput,
} from '../core/link-detector';
import {
    DEFAULT_KEYBINDINGS,
    formatTerminalPastePayload,
    getRelativeTabId,
    KEYBINDING_CATALOG,
    keyEventToChord,
    KeyInputLike,
    matchKeybinding,
    TerminalKeyAction,
} from '../core/keybindings';
import {
    DEFAULT_PROFILES,
    DEFAULT_SETTINGS,
    PROFILE_TEMPLATES,
    sanitizeProfiles,
    sanitizeSettings,
} from '../core/settings';
import {
    PtySessionInfo,
    TerminalProfileConfig,
    TerminalProfileKind,
    TerminalSettings,
    TerminalThemeId,
} from '../core/types';
import type { TerminalShortcutPayload } from '../main/keyboard-guard-2x';
import { createTerminalPathLinkProvider } from './link-provider';
import {
    fetchSettings,
    persistSettings,
    ptyCreate,
    ptyKill,
    ptyList,
    ptyResize,
    ptySnapshot,
    ptyWrite,
    readClipboardText,
    reportTerminalFocus,
    requestOpenLink,
    requestRevealLink,
    shortcutPayloadToSequence,
    subscribeHostBroadcast,
    writeClipboardText,
} from './host-bridge';

interface XtermThemePalette {
    background: string;
    foreground: string;
    cursor: string;
    cursorAccent: string;
    selectionBackground: string;
    black: string;
    red: string;
    green: string;
    yellow: string;
    blue: string;
    magenta: string;
    cyan: string;
    white: string;
    brightBlack: string;
    brightRed: string;
    brightGreen: string;
    brightYellow: string;
    brightBlue: string;
    brightMagenta: string;
    brightCyan: string;
    brightWhite: string;
}

const THEMES: Record<TerminalThemeId, XtermThemePalette> = {
    'catppuccin-mocha': {
        background: '#1e1e2e',
        foreground: '#cdd6f4',
        cursor: '#f5e0dc',
        cursorAccent: '#1e1e2e',
        selectionBackground: 'rgba(137, 180, 250, 0.28)',
        black: '#45475a',
        red: '#f38ba8',
        green: '#a6e3a1',
        yellow: '#f9e2af',
        blue: '#89b4fa',
        magenta: '#f5c2e7',
        cyan: '#94e2d5',
        white: '#bac2de',
        brightBlack: '#585b70',
        brightRed: '#f38ba8',
        brightGreen: '#a6e3a1',
        brightYellow: '#f9e2af',
        brightBlue: '#89b4fa',
        brightMagenta: '#f5c2e7',
        brightCyan: '#94e2d5',
        brightWhite: '#a6adc8',
    },
    'catppuccin-macchiato': {
        background: '#24273a',
        foreground: '#cad3f5',
        cursor: '#f4dbd6',
        cursorAccent: '#24273a',
        selectionBackground: 'rgba(138, 173, 244, 0.28)',
        black: '#494d64',
        red: '#ed8796',
        green: '#a6da95',
        yellow: '#eed49f',
        blue: '#8aadf4',
        magenta: '#f5bde6',
        cyan: '#8bd5ca',
        white: '#b8c0e0',
        brightBlack: '#5b6078',
        brightRed: '#ed8796',
        brightGreen: '#a6da95',
        brightYellow: '#eed49f',
        brightBlue: '#8aadf4',
        brightMagenta: '#f5bde6',
        brightCyan: '#8bd5ca',
        brightWhite: '#a5adcb',
    },
    'cocos-dark': {
        background: '#1e1e1e',
        foreground: '#d4d4d4',
        cursor: '#aeafad',
        cursorAccent: '#1e1e1e',
        selectionBackground: 'rgba(38, 79, 120, 0.55)',
        black: '#1e1e1e',
        red: '#f44747',
        green: '#6a9955',
        yellow: '#dcdcaa',
        blue: '#569cd6',
        magenta: '#c586c0',
        cyan: '#4ec9b0',
        white: '#d4d4d4',
        brightBlack: '#808080',
        brightRed: '#f44747',
        brightGreen: '#b5cea8',
        brightYellow: '#ce9178',
        brightBlue: '#9cdcfe',
        brightMagenta: '#c586c0',
        brightCyan: '#4ec9b0',
        brightWhite: '#ffffff',
    },
    cocos: {
        background: '#2b2b2b',
        foreground: '#cccccc',
        cursor: '#cccccc',
        cursorAccent: '#2b2b2b',
        selectionBackground: 'rgba(64, 170, 202, 0.30)',
        black: '#1f1f1f',
        red: '#d85f6f',
        green: '#64daaf',
        yellow: '#f1a348',
        blue: '#40aaca',
        magenta: '#c586c0',
        cyan: '#65bdd7',
        white: '#cccccc',
        brightBlack: '#525252',
        brightRed: '#e27f88',
        brightGreen: '#8ce3bd',
        brightYellow: '#f5bb70',
        brightBlue: '#65bdd7',
        brightMagenta: '#d69fd1',
        brightCyan: '#afdfee',
        brightWhite: '#fafafa',
    },
};

function loadXtermCss(): string {
    try {
        const cssModPath = path.join(__dirname, '..', 'vendor', 'xterm-css.js');
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const css = require(cssModPath);
        return typeof css === 'string' ? css : String(css?.default || '');
    } catch {
        return '';
    }
}

function loadXtermBundle(): {
    Terminal: any;
    FitAddon: any;
    WebLinksAddon: any;
} {
    const bundlePath = path.join(__dirname, '..', 'vendor', 'xterm-bundle.js');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require(bundlePath);
}

const PANEL_CSS = `
:host {
    display: block;
    width: 100%;
    height: 100%;
    box-sizing: border-box;
    overflow: hidden;
    color: #cdd6f4;
    background: #1e1e2e;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
}

#panel-root {
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100%;
    background: #1e1e2e;
    color: #cdd6f4;
    box-sizing: border-box;
    overflow: hidden;
    position: relative;
}

#panel-root * {
    box-sizing: border-box;
}

.hidden {
    display: none !important;
}

.pts-term-toolbar {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 5px 8px;
    background: #181825;
    border-bottom: 1px solid #313244;
    flex-shrink: 0;
    min-height: 34px;
    position: relative;
    z-index: 20;
}

.pts-term-controls {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    flex: 1 1 auto;
}

.pts-create-wrap,
.pts-action-wrap,
.pts-links-wrap {
    position: relative;
    flex-shrink: 0;
}

.pts-action-menu {
    position: absolute;
    top: calc(100% + 4px);
    left: 0;
    min-width: 175px;
    background: #181825;
    border: 1px solid #45475a;
    border-radius: 6px;
    box-shadow: 0 10px 26px rgba(0, 0, 0, 0.55);
    padding: 4px;
    z-index: 62;
    display: flex;
    flex-direction: column;
    gap: 2px;
}

.pts-links-menu {
    position: absolute;
    top: calc(100% + 4px);
    left: 0;
    min-width: 310px;
    max-width: 440px;
    max-height: 360px;
    overflow-y: auto;
    background: #181825;
    border: 1px solid #45475a;
    border-radius: 6px;
    box-shadow: 0 10px 26px rgba(0, 0, 0, 0.55);
    padding: 6px;
    z-index: 65;
    display: flex;
    flex-direction: column;
    gap: 4px;
}

.pts-links-manual-row {
    display: flex;
    align-items: center;
    gap: 4px;
    padding-bottom: 4px;
    border-bottom: 1px solid #313244;
}

.pts-links-manual-input {
    flex: 1 1 auto;
    min-width: 0;
    border: 1px solid #313244;
    background: #11111b;
    color: #cdd6f4;
    border-radius: 3px;
    padding: 3px 6px;
    font-size: 11px;
    font-family: Consolas, monospace;
    outline: none;
}

.pts-links-manual-input:focus {
    border-color: #89b4fa;
}

.pts-link-row {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 4px 6px;
    border-radius: 4px;
    border: 1px solid transparent;
    background: transparent;
}

.pts-link-row:hover {
    background: #313244;
    border-color: #45475a;
}

.pts-link-open-btn {
    appearance: none;
    border: none;
    background: transparent;
    color: inherit;
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    flex: 1 1 auto;
    text-align: left;
    cursor: pointer;
    padding: 0;
}

.pts-link-row-main {
    display: flex;
    flex-direction: column;
    min-width: 0;
    flex: 1 1 auto;
}

.pts-link-row-title {
    font-size: 11.5px;
    font-weight: 600;
    color: #cdd6f4;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.pts-link-row-path {
    font-size: 10px;
    color: #7f849c;
    font-family: Consolas, monospace;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.pts-link-badge {
    font-size: 9px;
    font-weight: 700;
    padding: 1px 4px;
    border-radius: 3px;
    text-transform: uppercase;
    flex-shrink: 0;
    border: 1px solid #45475a;
    background: #1e1e2e;
    color: #a6adc8;
}

.pts-link-badge.markdown {
    border-color: rgba(137, 180, 250, 0.45);
    background: rgba(137, 180, 250, 0.14);
    color: #89b4fa;
}

.pts-link-badge.file {
    border-color: rgba(166, 227, 161, 0.45);
    background: rgba(166, 227, 161, 0.14);
    color: #a6e3a1;
}

.pts-link-badge.url {
    border-color: rgba(249, 226, 175, 0.45);
    background: rgba(249, 226, 175, 0.14);
    color: #f9e2af;
}

.pts-links-empty {
    font-size: 11px;
    color: #7f849c;
    padding: 8px 6px;
    text-align: center;
}

.pts-link-hover-pill {
    position: absolute;
    right: 10px;
    bottom: 8px;
    max-width: calc(100% - 20px);
    padding: 3px 8px;
    border-radius: 4px;
    background: rgba(17, 17, 27, 0.94);
    border: 1px solid #45475a;
    color: #cdd6f4;
    font-size: 11px;
    font-family: Consolas, monospace;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    pointer-events: none;
    z-index: 35;
    box-shadow: 0 4px 14px rgba(0, 0, 0, 0.45);
}

.pts-context-menu {
    position: absolute;
    min-width: 190px;
    max-width: 310px;
    background: #181825;
    border: 1px solid #45475a;
    border-radius: 6px;
    box-shadow: 0 10px 26px rgba(0, 0, 0, 0.6);
    padding: 4px;
    z-index: 80;
    display: flex;
    flex-direction: column;
    gap: 2px;
}

.pts-context-item {
    appearance: none;
    border: 1px solid transparent;
    background: transparent;
    color: #cdd6f4;
    border-radius: 4px;
    padding: 5px 8px;
    font-size: 11.5px;
    text-align: left;
    cursor: pointer;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    width: 100%;
}

.pts-context-item:hover {
    background: #313244;
    border-color: #45475a;
}

.pts-context-sep {
    height: 1px;
    background: #313244;
    margin: 2px 4px;
}

.pts-btn.has-links {
    border-color: rgba(137, 180, 250, 0.55);
    color: #89b4fa;
}

.pts-create-menu {
    position: absolute;
    top: calc(100% + 4px);
    left: 0;
    min-width: 250px;
    max-width: 340px;
    max-height: 360px;
    overflow-y: auto;
    background: #181825;
    border: 1px solid #45475a;
    border-radius: 6px;
    box-shadow: 0 10px 26px rgba(0, 0, 0, 0.55);
    padding: 6px;
    z-index: 60;
    display: flex;
    flex-direction: column;
    gap: 3px;
}

.pts-menu-section {
    font-size: 10px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.6px;
    color: #7f849c;
    padding: 4px 6px 2px;
}

.pts-menu-item {
    appearance: none;
    border: 1px solid transparent;
    background: transparent;
    color: #cdd6f4;
    border-radius: 4px;
    padding: 5px 8px;
    font-size: 11.5px;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    text-align: left;
    width: 100%;
}

.pts-menu-item:hover {
    background: #313244;
    border-color: #45475a;
}

.pts-menu-item-main {
    display: flex;
    flex-direction: column;
    min-width: 0;
}

.pts-menu-item-title {
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.pts-menu-item-cmd {
    font-size: 10px;
    color: #7f849c;
    font-family: Consolas, monospace;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.pts-kind-pill {
    font-size: 9px;
    font-weight: 700;
    padding: 1px 5px;
    border-radius: 3px;
    text-transform: uppercase;
    flex-shrink: 0;
    border: 1px solid #45475a;
    background: #1e1e2e;
    color: #a6adc8;
}

.pts-kind-pill.ai-agent {
    background: rgba(166, 227, 161, 0.14);
    border-color: rgba(166, 227, 161, 0.45);
    color: #a6e3a1;
}

.pts-term-actions {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
}

.pts-toolbar-cwd {
    flex: 1 1 auto;
    min-width: 0;
    padding: 0 6px;
    font-size: 11px;
    color: #7f849c;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.pts-view-switcher {
    display: inline-flex;
    align-items: center;
    margin-left: auto;
    flex-shrink: 0;
    background: #11111b;
    border: 1px solid #313244;
    border-radius: 4px;
    padding: 2px;
    gap: 2px;
}

.pts-view-tab {
    appearance: none;
    border: none;
    background: transparent;
    color: #a6adc8;
    font-size: 11px;
    font-weight: 600;
    padding: 3px 10px;
    border-radius: 3px;
    cursor: pointer;
    transition: background 0.12s ease, color 0.12s ease;
}

.pts-view-tab:hover {
    color: #cdd6f4;
    background: #1e1e2e;
}

.pts-view-tab.active {
    background: #3b4b75;
    color: #ffffff;
}

.pts-btn {
    appearance: none;
    border: 1px solid #313244;
    background: #1e1e2e;
    color: #cdd6f4;
    border-radius: 4px;
    padding: 3px 8px;
    font-size: 11px;
    line-height: 16px;
    cursor: pointer;
    white-space: nowrap;
    transition: background 0.12s ease, border-color 0.12s ease;
}

.pts-btn:hover {
    background: #313244;
    border-color: #585b70;
}

.pts-btn.primary {
    background: #3b4b75;
    border-color: #89b4fa;
    color: #ffffff;
    font-weight: 600;
}

.pts-btn.primary:hover {
    background: #4a5f94;
}

.pts-btn.danger {
    border-color: rgba(243, 139, 168, 0.45);
    color: #f38ba8;
}

.pts-btn.danger:hover {
    background: rgba(243, 139, 168, 0.18);
}

.pts-btn.recording {
    background: rgba(249, 226, 175, 0.2);
    border-color: #f9e2af;
    color: #f9e2af;
}

.pts-btn.compact {
    padding: 2px 6px;
    font-size: 11px;
    line-height: 15px;
    background: #181825;
    border-color: #313244;
}

/* Main Terminal View */
.pts-view-terminal {
    display: flex;
    flex-direction: column;
    flex: 1 1 auto;
    min-height: 0;
    width: 100%;
    overflow: hidden;
}

.pts-term-stage {
    position: relative;
    flex: 1 1 auto;
    min-height: 0;
    width: 100%;
    overflow: hidden;
    background: #1e1e2e;
}

.pts-xterm-host {
    width: 100%;
    height: 100%;
    overflow: hidden;
    outline: none;
}

.pts-xterm-instance {
    width: 100%;
    height: 100%;
    padding: 6px 8px;
    overflow: hidden;
}

.pts-xterm-instance .xterm {
    height: 100%;
    width: 100%;
}

.pts-xterm-instance .xterm-viewport {
    scrollbar-width: thin;
    scrollbar-color: #45475a transparent;
}

.pts-xterm-instance .xterm-viewport::-webkit-scrollbar {
    width: 8px;
}

.pts-xterm-instance .xterm-viewport::-webkit-scrollbar-thumb {
    background: rgba(147, 154, 183, 0.35);
    border-radius: 4px;
}

.pts-empty-state {
    position: absolute;
    top: 0;
    right: 0;
    bottom: 0;
    left: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 10px;
    padding: 20px;
    text-align: center;
    background: #1e1e2e;
}

.pts-empty-title {
    font-size: 14px;
    font-weight: 600;
    color: #cdd6f4;
}

.pts-empty-sub {
    font-size: 12px;
    color: #a6adc8;
    max-width: 440px;
}

.pts-empty-buttons {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 8px;
    margin-top: 4px;
}

/* Bottom Tab Bar */
.pts-term-bottombar {
    display: flex;
    align-items: stretch;
    gap: 0;
    background: #11111b;
    border-top: 1px solid #313244;
    font-size: 11.5px;
    color: #a6adc8;
    flex-shrink: 0;
    min-height: 28px;
    height: 28px;
    overflow: hidden;
    user-select: none;
}

.pts-term-tabs {
    display: flex;
    align-items: stretch;
    gap: 2px;
    flex: 1 1 auto;
    min-width: 60px;
    overflow-x: auto;
    overflow-y: hidden;
    scrollbar-width: none;
    padding-left: 4px;
}

.pts-term-tabs::-webkit-scrollbar {
    display: none;
}

.pts-tab {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 0 9px;
    background: #1e1e2e;
    border: none;
    border-right: 1px solid #11111b;
    color: #a6adc8;
    font-family: 'Hack Nerd Font', 'Hack', Consolas, monospace;
    font-size: 11.5px;
    line-height: 28px;
    cursor: pointer;
    white-space: nowrap;
    max-width: 230px;
    flex-shrink: 0;
    transition: background 0.1s ease, color 0.1s ease;
}

.pts-tab:hover {
    background: #313244;
    color: #cdd6f4;
}

.pts-tab.active {
    background: #a6e3a1;
    color: #11111b;
    font-weight: 700;
}

.pts-tab.exited:not(.active) {
    color: #f38ba8;
}

.pts-tab-index {
    opacity: 0.8;
    font-size: 10.5px;
}

.pts-tab-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    flex-shrink: 0;
    background: #a6e3a1;
}

.pts-tab.active .pts-tab-dot {
    background: #11111b;
}

.pts-tab-dot.exited {
    background: #f38ba8;
}

.pts-tab-label {
    overflow: hidden;
    text-overflow: ellipsis;
}

.pts-tab-rename-input {
    width: 110px;
    background: #11111b;
    color: #cdd6f4;
    border: 1px solid #89b4fa;
    border-radius: 2px;
    padding: 1px 4px;
    font-family: inherit;
    font-size: 11px;
    outline: none;
}

.pts-tab-close {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 14px;
    height: 14px;
    border-radius: 3px;
    font-weight: 700;
    font-size: 11px;
    line-height: 1;
    opacity: 0.65;
}

.pts-tab.active .pts-tab-close {
    color: #11111b;
}

.pts-tab-close:hover {
    opacity: 1;
    background: rgba(243, 139, 168, 0.35);
    color: #11111b;
}

.pts-bottom-meta {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 0 8px;
    background: #11111b;
    border-left: 1px solid #313244;
    flex-shrink: 0;
}

.pts-status-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    flex-shrink: 0;
    background: #6c7086;
}

.pts-status-dot.running {
    background: #a6e3a1;
}

.pts-status-dot.exited {
    background: #f38ba8;
}

.pts-status-flash {
    max-width: 130px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: #a6adc8;
    font-size: 11px;
}

.pts-badge {
    padding: 1px 6px;
    border-radius: 3px;
    background: #1e1e2e;
    border: 1px solid #313244;
    color: #89b4fa;
    font-family: Consolas, monospace;
    font-size: 10px;
}

.pts-tab-counter {
    color: #f9e2af;
    border-color: #45475a;
    font-weight: 600;
}

/* Setting View */
.pts-view-setting {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    background: #1e1e2e;
}

.pts-setting-card {
    background: #181825;
    border: 1px solid #313244;
    border-radius: 6px;
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 10px;
}

.pts-setting-card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: 12px;
    font-weight: 700;
    color: #89b4fa;
}

.pts-settings-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
    gap: 8px 12px;
}

.pts-field {
    display: flex;
    flex-direction: column;
    gap: 3px;
    font-size: 11px;
    color: #a6adc8;
}

.pts-field input,
.pts-field select {
    width: 100%;
    background: #11111b;
    color: #cdd6f4;
    border: 1px solid #313244;
    border-radius: 4px;
    padding: 4px 6px;
    font-size: 11px;
    outline: none;
}

.pts-field input:focus,
.pts-field select:focus {
    border-color: #89b4fa;
}

.pts-field-checks {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 14px;
    font-size: 11px;
    color: #cdd6f4;
}

.pts-check {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    cursor: pointer;
}

.pts-preset-row {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
}

.pts-profile-list,
.pts-keybinding-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
}

.pts-profile-row,
.pts-keybind-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 8px;
    border-radius: 4px;
    border: 1px solid #313244;
    background: #1e1e2e;
}

.pts-profile-row.is-default {
    border-color: #89b4fa;
}

.pts-profile-info,
.pts-keybind-info {
    display: flex;
    flex-direction: column;
    min-width: 0;
    gap: 2px;
}

.pts-profile-name {
    font-size: 11.5px;
    font-weight: 600;
    color: #cdd6f4;
    display: flex;
    align-items: center;
    gap: 6px;
}

.pts-profile-cmd,
.pts-keybind-desc {
    font-size: 10.5px;
    color: #7f849c;
    font-family: Consolas, monospace;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.pts-row-actions {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
}

.pts-profile-editor {
    padding: 10px;
    border-radius: 5px;
    border: 1px solid #45475a;
    background: #11111b;
    display: flex;
    flex-direction: column;
    gap: 8px;
}

.pts-chord-pill {
    min-width: 96px;
    text-align: center;
    padding: 2px 8px;
    border-radius: 3px;
    border: 1px solid #45475a;
    background: #11111b;
    color: #cdd6f4;
    font-family: Consolas, monospace;
    font-size: 11px;
}

.pts-chord-pill.unbound {
    color: #6c7086;
    font-style: italic;
}

.pts-settings-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 12px;
    background: #181825;
    border-top: 1px solid #313244;
    flex-shrink: 0;
}

/* Official Cocos Editor Gray Theme (creator.js) */
:host([data-theme="cocos"]),
#panel-root[data-theme="cocos"] {
    background: #2b2b2b;
    color: #cccccc;
}

#panel-root[data-theme="cocos"] .pts-term-toolbar,
#panel-root[data-theme="cocos"] .pts-setting-card,
#panel-root[data-theme="cocos"] .pts-settings-footer,
#panel-root[data-theme="cocos"] .pts-create-menu,
#panel-root[data-theme="cocos"] .pts-action-menu,
#panel-root[data-theme="cocos"] .pts-links-menu,
#panel-root[data-theme="cocos"] .pts-context-menu {
    background: #242424;
    border-color: #141414;
}

#panel-root[data-theme="cocos"] .pts-links-manual-input {
    background: #1f1f1f;
    border-color: #424242;
    color: #cccccc;
}

#panel-root[data-theme="cocos"] .pts-link-row:hover,
#panel-root[data-theme="cocos"] .pts-context-item:hover {
    background: #3d3d3d;
    border-color: #424242;
}

#panel-root[data-theme="cocos"] .pts-link-row-title,
#panel-root[data-theme="cocos"] .pts-context-item {
    color: #cccccc;
}

#panel-root[data-theme="cocos"] .pts-link-row-path,
#panel-root[data-theme="cocos"] .pts-links-empty {
    color: #8f8f8f;
}

#panel-root[data-theme="cocos"] .pts-link-hover-pill {
    background: rgba(31, 31, 31, 0.95);
    border-color: #424242;
    color: #cccccc;
}

#panel-root[data-theme="cocos"] .pts-setting-card-head {
    color: #40aaca;
}

#panel-root[data-theme="cocos"] .pts-view-switcher {
    background: #1f1f1f;
    border-color: #424242;
}

#panel-root[data-theme="cocos"] .pts-view-tab {
    color: #8f8f8f;
}

#panel-root[data-theme="cocos"] .pts-view-tab:hover {
    background: #3d3d3d;
    color: #cccccc;
}

#panel-root[data-theme="cocos"] .pts-view-tab.active {
    background: #227f9b;
    color: #fafafa;
}

#panel-root[data-theme="cocos"] .pts-toolbar-cwd,
#panel-root[data-theme="cocos"] .pts-field,
#panel-root[data-theme="cocos"] .pts-empty-sub,
#panel-root[data-theme="cocos"] .pts-status-flash,
#panel-root[data-theme="cocos"] .pts-menu-item-cmd,
#panel-root[data-theme="cocos"] .pts-profile-cmd,
#panel-root[data-theme="cocos"] .pts-keybind-desc {
    color: #8f8f8f;
}

#panel-root[data-theme="cocos"] .pts-btn {
    background: #3d3d3d;
    border-color: #424242;
    color: #cccccc;
}

#panel-root[data-theme="cocos"] .pts-btn:hover {
    background: #525252;
    border-color: #707070;
}

#panel-root[data-theme="cocos"] .pts-btn.primary {
    background: #227f9b;
    border-color: #40aaca;
    color: #fafafa;
}

#panel-root[data-theme="cocos"] .pts-btn.primary:hover {
    background: #40aaca;
}

#panel-root[data-theme="cocos"] .pts-menu-item:hover {
    background: #3d3d3d;
    border-color: #424242;
}

#panel-root[data-theme="cocos"] .pts-kind-pill {
    background: #1f1f1f;
    border-color: #424242;
    color: #cccccc;
}

#panel-root[data-theme="cocos"] .pts-kind-pill.ai-agent {
    background: rgba(100, 218, 175, 0.14);
    border-color: rgba(100, 218, 175, 0.45);
    color: #64daaf;
}

#panel-root[data-theme="cocos"] .pts-btn.compact {
    background: #2b2b2b;
    border-color: #424242;
}

#panel-root[data-theme="cocos"] .pts-field input,
#panel-root[data-theme="cocos"] .pts-field select,
#panel-root[data-theme="cocos"] .pts-profile-editor,
#panel-root[data-theme="cocos"] .pts-chord-pill {
    background: #1f1f1f;
    border-color: #424242;
    color: #cccccc;
}

#panel-root[data-theme="cocos"] .pts-field input:focus,
#panel-root[data-theme="cocos"] .pts-field select:focus {
    border-color: #40aaca;
}

#panel-root[data-theme="cocos"] .pts-field-checks,
#panel-root[data-theme="cocos"] .pts-empty-title,
#panel-root[data-theme="cocos"] .pts-profile-name {
    color: #cccccc;
}

#panel-root[data-theme="cocos"] .pts-term-stage,
#panel-root[data-theme="cocos"] .pts-empty-state,
#panel-root[data-theme="cocos"] .pts-view-setting,
#panel-root[data-theme="cocos"] .pts-profile-row,
#panel-root[data-theme="cocos"] .pts-keybind-row {
    background: #2b2b2b;
    border-color: #424242;
}

#panel-root[data-theme="cocos"] .pts-profile-row.is-default {
    border-color: #40aaca;
}

#panel-root[data-theme="cocos"] .pts-term-bottombar,
#panel-root[data-theme="cocos"] .pts-bottom-meta {
    background: #1f1f1f;
    border-color: #141414;
    color: #a3a3a3;
}

#panel-root[data-theme="cocos"] .pts-tab {
    background: #2b2b2b;
    border-right-color: #141414;
    color: #8f8f8f;
}

#panel-root[data-theme="cocos"] .pts-tab:hover {
    background: #3d3d3d;
    color: #cccccc;
}

#panel-root[data-theme="cocos"] .pts-tab.active {
    background: #3d3d3d;
    color: #40aaca;
    box-shadow: inset 0 -2px 0 #40aaca;
}

#panel-root[data-theme="cocos"] .pts-tab.active .pts-tab-dot {
    background: #40aaca;
}

#panel-root[data-theme="cocos"] .pts-tab.active .pts-tab-close {
    color: #cccccc;
}

#panel-root[data-theme="cocos"] .pts-tab.exited:not(.active) {
    color: #d85f6f;
}

#panel-root[data-theme="cocos"] .pts-tab-dot {
    background: #64daaf;
}

#panel-root[data-theme="cocos"] .pts-tab-dot.exited {
    background: #d85f6f;
}

#panel-root[data-theme="cocos"] .pts-badge {
    background: #2b2b2b;
    border-color: #424242;
    color: #65bdd7;
}

#panel-root[data-theme="cocos"] .pts-tab-counter {
    color: #cccccc;
    border-color: #424242;
}
`;

export const TERMINAL_PANEL_STYLE = `${loadXtermCss()}\n${PANEL_CSS}`;

export const TERMINAL_PANEL_TEMPLATE = `
<div id="panel-root">
    <div class="pts-term-toolbar">
        <div id="pts-terminal-controls" class="pts-term-controls">
            <div class="pts-create-wrap">
                <button id="btn-create-menu" class="pts-btn primary" data-action="toggle-create-menu" title="Create new terminal from profiles">+ Create ▾</button>
                <div id="pts-create-menu" class="pts-create-menu hidden"></div>
            </div>
            <div class="pts-action-wrap">
                <button id="btn-action-menu" class="pts-btn" data-action="toggle-action-menu" title="Terminal actions (Restart, Clear, Copy, Paste, Font size)">Action ▾</button>
                <div id="pts-action-menu" class="pts-action-menu hidden">
                    <button class="pts-menu-item" data-action="restart" title="Restart active terminal session">Restart</button>
                    <button class="pts-menu-item" data-action="clear" title="Clear active terminal buffer">Clear</button>
                    <button class="pts-menu-item" data-action="copy" title="Copy selection">Copy</button>
                    <button class="pts-menu-item" data-action="paste" title="Paste clipboard">Paste</button>
                    <button class="pts-menu-item" data-action="font-dec" title="Decrease font size">Font Size - (A-)</button>
                    <button class="pts-menu-item" data-action="font-inc" title="Increase font size">Font Size + (A+)</button>
                </div>
            </div>
            <div class="pts-links-wrap">
                <button id="btn-links-menu" class="pts-btn" data-action="toggle-links-menu" title="Open detected files, Markdown reports &amp; links (or click/right-click links in terminal)">Files (0) ▾</button>
                <div id="pts-links-menu" class="pts-links-menu hidden"></div>
            </div>
            <span id="status-cwd" class="pts-toolbar-cwd"></span>
        </div>
        <div class="pts-view-switcher" role="tablist" aria-label="Panel views">
            <button class="pts-view-tab active" data-view-tab="terminal">Terminal</button>
            <button class="pts-view-tab" data-view-tab="setting">Setting</button>
        </div>
    </div>

    <div id="pts-view-terminal" class="pts-view-terminal">
        <div class="pts-term-stage">
            <div id="xterm-host" class="pts-xterm-host" tabindex="-1"></div>
            <div id="pts-link-hover-pill" class="pts-link-hover-pill hidden"></div>
            <div id="pts-context-menu" class="pts-context-menu hidden"></div>
            <div id="pts-empty-state" class="pts-empty-state hidden">
                <div class="pts-empty-title">No Active Terminal Session</div>
                <div class="pts-empty-sub">Create a shell or AI Agent TUI session rooted in your Cocos workspace.</div>
                <div id="pts-empty-buttons" class="pts-empty-buttons"></div>
            </div>
        </div>

        <div class="pts-term-bottombar">
            <div id="pts-tabs" class="pts-term-tabs" role="tablist" aria-label="Terminal tabs"></div>
            <div class="pts-bottom-meta">
                <button class="pts-btn compact" data-action="prev-tab" title="Previous tab">‹</button>
                <button class="pts-btn compact" data-action="next-tab" title="Next tab">›</button>
                <span id="status-tab-count" class="pts-badge pts-tab-counter" title="Active / total terminals">0/0</span>
                <span id="status-dot" class="pts-status-dot"></span>
                <span id="status-state" class="pts-status-flash">Idle</span>
                <span id="status-backend" class="pts-badge">ConPTY</span>
                <span id="status-dims">80x24</span>
            </div>
        </div>
    </div>

    <div id="pts-view-setting" class="pts-view-setting hidden">
        <div class="pts-setting-card">
            <div class="pts-setting-card-head">
                <span>General &amp; Appearance</span>
            </div>
            <div class="pts-settings-grid">
                <label class="pts-field">
                    <span>Default Profile</span>
                    <select id="cfg-defaultProfile"></select>
                </label>
                <label class="pts-field">
                    <span>Theme</span>
                    <select id="cfg-theme">
                        <option value="catppuccin-mocha">Catppuccin Mocha</option>
                        <option value="catppuccin-macchiato">Catppuccin Macchiato</option>
                        <option value="cocos-dark">Cocos Dark</option>
                        <option value="cocos">Cocos (Editor Gray)</option>
                    </select>
                </label>
                <label class="pts-field">
                    <span>Cursor Style</span>
                    <select id="cfg-cursorStyle">
                        <option value="block">Block</option>
                        <option value="bar">Bar</option>
                        <option value="underline">Underline</option>
                    </select>
                </label>
                <label class="pts-field">
                    <span>Font Size</span>
                    <input id="cfg-fontSize" type="number" min="10" max="24" step="1" />
                </label>
                <label class="pts-field">
                    <span>Font Family</span>
                    <input id="cfg-fontFamily" type="text" />
                </label>
            </div>
            <div class="pts-field-checks">
                <label class="pts-check"><input id="cfg-autoStartOnOpen" type="checkbox" /> Auto-start default profile on open</label>
                <label class="pts-check"><input id="cfg-cursorBlink" type="checkbox" /> Blink cursor</label>
                <label class="pts-check"><input id="cfg-stripXdgEnv" type="checkbox" /> Strip XDG_CONFIG_HOME (Cocos/Node hygiene)</label>
                <label class="pts-check"><input id="cfg-preferWorkerBackend" type="checkbox" /> Force out-of-process node-worker PTY</label>
            </div>
        </div>

        <div class="pts-setting-card">
            <div class="pts-setting-card-head">
                <span>Profiles (Shells &amp; AI Agents)</span>
                <button class="pts-btn primary" data-action="new-profile-custom">+ New Profile</button>
            </div>
            <div id="cfg-preset-row" class="pts-preset-row"></div>
            <div id="cfg-profile-editor" class="pts-profile-editor hidden">
                <div class="pts-settings-grid">
                    <label class="pts-field">
                        <span>Profile Name</span>
                        <input id="prof-edit-name" type="text" placeholder="Git Bash or Claude Code" />
                    </label>
                    <label class="pts-field">
                        <span>Profile Type</span>
                        <select id="prof-edit-kind">
                            <option value="shell">Shell</option>
                            <option value="ai-agent">AI Agent</option>
                        </select>
                    </label>
                    <label class="pts-field">
                        <span>Command / Executable</span>
                        <input id="prof-edit-command" type="text" placeholder="cmd.exe, git-bash, claude, omp..." />
                    </label>
                    <label class="pts-field">
                        <span>Arguments (supports {projectRoot})</span>
                        <input id="prof-edit-args" type="text" placeholder="--login -i" />
                    </label>
                    <label class="pts-field">
                        <span>Project Dir Flag (optional)</span>
                        <input id="prof-edit-dirflag" type="text" placeholder="--add-dir" />
                    </label>
                    <label class="pts-field">
                        <span>Working Directory Override (optional)</span>
                        <input id="prof-edit-cwd" type="text" placeholder="Defaults to Cocos project root" />
                    </label>
                </div>
                <div style="display:flex;justify-content:flex-end;gap:6px;">
                    <button class="pts-btn" data-action="cancel-profile-edit">Cancel</button>
                    <button class="pts-btn primary" data-action="save-profile-edit">Save Profile</button>
                </div>
            </div>
            <div id="cfg-profiles-list" class="pts-profile-list"></div>
        </div>

        <div class="pts-setting-card">
            <div class="pts-setting-card-head">
                <span>Keybindings (Customizable — Click Record to Change)</span>
                <button class="pts-btn" data-action="reset-keybindings">Reset Keybindings</button>
            </div>
            <div id="cfg-keybindings-list" class="pts-keybinding-list"></div>
        </div>

        <div class="pts-settings-footer">
            <span id="setting-save-status" class="pts-status-flash">Changes apply immediately when saved.</span>
            <div style="display:flex;gap:6px;">
                <button class="pts-btn danger" data-action="reset-settings">Reset All Defaults</button>
                <button class="pts-btn primary" data-action="save-settings">Save &amp; Apply</button>
            </div>
        </div>
    </div>
</div>
`;

interface MountedTerminalEntry {
    info: PtySessionInfo;
    wrapperEl: HTMLElement;
    term: any;
    fitAddon: any;
    linkCollector: PtySessionLinkCollector;
    lastCols: number;
    lastRows: number;
}

export class TerminalPanelController {
    private readonly _root: HTMLElement;
    private readonly _entries = new Map<string, MountedTerminalEntry>();
    private readonly _unsubscribers: Array<() => void> = [];
    private _tabOrder: string[] = [];
    private _settings: TerminalSettings = { ...DEFAULT_SETTINGS };
    private _draftProfiles: TerminalProfileConfig[] = [];
    private _draftKeybindings = { ...DEFAULT_KEYBINDINGS };
    private _editingProfileId: string | null = null;
    private _recordingAction: TerminalKeyAction | null = null;
    private _viewTab: 'terminal' | 'setting' = 'terminal';
    private _activeId: string | null = null;
    private _lastActiveId: string | null = null;
    private _renamingId: string | null = null;
    private _resizeObserver: ResizeObserver | null = null;
    private _fitRaf = 0;
    private _disposed = false;
    private _terminalFocused = false;
    private _flashTimer: ReturnType<typeof setTimeout> | null = null;
    private _linksRefreshTimer: ReturnType<typeof setTimeout> | null = null;
    private _hoveredLink: { target: string; displayName: string } | null = null;
    private _lastMouseDownPos: { x: number; y: number; button: number } | null = null;
    private _recorderCaptureListener: ((e: KeyboardEvent) => void) | null = null;

    constructor(root: HTMLElement) {
        this._root = root;
    }

    private _q<T extends Element = HTMLElement>(selector: string): T | null {
        return this._root.querySelector(selector) as T | null;
    }

    async init(): Promise<void> {
        this._bindDomEvents();
        this._bindBroadcasts();

        try {
            this._settings = sanitizeSettings(await fetchSettings());
        } catch {
            this._settings = sanitizeSettings(DEFAULT_SETTINGS);
        }
        this._syncDraftsFromSettings();
        this._populateSettingsForm();
        this._renderCreateMenu();
        this._applyThemeStage();

        try {
            const existing = await ptyList();
            if (Array.isArray(existing) && existing.length > 0) {
                for (const session of existing) {
                    await this._attachExistingSession(session);
                }
                const firstRunning = existing.find((s) => s.running) || existing[0];
                this._activateSession(firstRunning.id);
            } else if (this._settings.autoStartOnOpen) {
                await this.spawnProfile(this._settings.defaultProfile);
            } else {
                this._renderEmptyAndTabs();
            }
        } catch (err: any) {
            this._setStatusText(`Init error: ${err?.message || err}`, 'exited');
            this._renderEmptyAndTabs();
        }
    }

    destroy(): void {
        if (this._disposed) {
            return;
        }
        this._disposed = true;
        if (this._fitRaf) {
            cancelAnimationFrame(this._fitRaf);
            this._fitRaf = 0;
        }
        if (this._flashTimer) {
            clearTimeout(this._flashTimer);
            this._flashTimer = null;
        }
        if (this._linksRefreshTimer) {
            clearTimeout(this._linksRefreshTimer);
            this._linksRefreshTimer = null;
        }
        this._hoveredLink = null;
        this._detachRecorderListener();
        this._resizeObserver?.disconnect();
        this._resizeObserver = null;
        reportTerminalFocus(false);

        while (this._unsubscribers.length > 0) {
            const unsub = this._unsubscribers.pop();
            try {
                unsub?.();
            } catch {
                // Ignore cleanup failure.
            }
        }

        for (const entry of this._entries.values()) {
            try {
                entry.term.dispose();
            } catch {
                // Ignore xterm disposal errors.
            }
            entry.wrapperEl.remove();
        }
        this._entries.clear();
        this._tabOrder = [];
    }

    async spawnProfile(profileId: string): Promise<void> {
        this._closeCreateMenu();
        if (this._viewTab !== 'terminal') {
            this._switchViewTab('terminal');
        }
        const dims = this._estimateGridSize();
        const prof = this._settings.profiles.find((p) => p.id === profileId);
        this._setStatusText(`Starting ${prof?.name || profileId}...`, 'running');
        try {
            const info = await ptyCreate({
                profile: profileId,
                cols: dims.cols,
                rows: dims.rows,
            });
            if (this._disposed) {
                return;
            }
            this._mountSession(info, '');
            this._activateSession(info.id);
        } catch (err: any) {
            this._setStatusText(`Failed to start ${profileId}: ${err?.message || err}`, 'exited');
        }
    }

    activateTabRelative(delta: -1 | 1): void {
        const nextId = getRelativeTabId(this._tabOrder, this._activeId, delta);
        if (nextId) {
            this._activateSession(nextId);
        }
    }

    private _switchViewTab(view: 'terminal' | 'setting'): void {
        this._viewTab = view;
        this._closeCreateMenu();
        this._closeActionMenu();
        this._closeLinksMenu();
        this._closeContextMenu();
        this._hideLinkHover();
        this._setRecordingAction(null);

        this._root.querySelectorAll('[data-view-tab]').forEach((el) => {
            el.classList.toggle('active', el.getAttribute('data-view-tab') === view);
        });

        const isTerm = view === 'terminal';
        this._q('#pts-terminal-controls')?.classList.toggle('hidden', !isTerm);
        this._q('#pts-view-terminal')?.classList.toggle('hidden', !isTerm);
        this._q('#pts-view-setting')?.classList.toggle('hidden', isTerm);

        if (isTerm) {
            this._scheduleFit(true);
        } else {
            reportTerminalFocus(false);
            this._terminalFocused = false;
            this._syncDraftsFromSettings();
            this._populateSettingsForm();
        }
    }

    private _syncDraftsFromSettings(): void {
        this._draftProfiles = this._settings.profiles.map((p) => ({ ...p }));
        this._draftKeybindings = { ...this._settings.keybindings };
    }

    private _toggleCreateMenu(): void {
        const menu = this._q('#pts-create-menu');
        if (!menu) return;
        const willOpen = menu.classList.contains('hidden');
        if (willOpen) {
            this._renderCreateMenu();
        }
        menu.classList.toggle('hidden', !willOpen);
    }

    private _closeCreateMenu(): void {
        this._q('#pts-create-menu')?.classList.add('hidden');
    }

    private _toggleActionMenu(): void {
        const menu = this._q('#pts-action-menu');
        if (!menu) return;
        const willOpen = menu.classList.contains('hidden');
        menu.classList.toggle('hidden', !willOpen);
    }

    private _closeActionMenu(): void {
        this._q('#pts-action-menu')?.classList.add('hidden');
    }

    private _renderCreateMenu(): void {
        const menu = this._q<HTMLElement>('#pts-create-menu');
        if (!menu) return;
        menu.innerHTML = '';

        const shells = this._settings.profiles.filter((p) => p.kind === 'shell');
        const agents = this._settings.profiles.filter((p) => p.kind === 'ai-agent');

        const appendGroup = (title: string, items: TerminalProfileConfig[]) => {
            if (items.length === 0) return;
            const head = document.createElement('div');
            head.className = 'pts-menu-section';
            head.textContent = title;
            menu.appendChild(head);

            for (const prof of items) {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'pts-menu-item';
                btn.dataset.spawnProfile = prof.id;

                const main = document.createElement('div');
                main.className = 'pts-menu-item-main';

                const label = document.createElement('span');
                label.className = 'pts-menu-item-title';
                label.textContent =
                    prof.id === this._settings.defaultProfile ? `★ ${prof.name}` : prof.name;

                const cmd = document.createElement('span');
                cmd.className = 'pts-menu-item-cmd';
                cmd.textContent = `${prof.command} ${prof.args}`.trim();

                const badge = document.createElement('span');
                badge.className = `pts-kind-pill ${prof.kind}`;
                badge.textContent = prof.kind === 'ai-agent' ? 'AI' : 'SHELL';

                main.appendChild(label);
                main.appendChild(cmd);
                btn.appendChild(main);
                btn.appendChild(badge);
                menu.appendChild(btn);
            }
        };

        appendGroup('Shells', shells);
        appendGroup('AI Agents', agents);
    }

    private async _attachExistingSession(session: PtySessionInfo): Promise<void> {
        try {
            const snap = await ptySnapshot(session.id);
            if (this._disposed) {
                return;
            }
            const info = snap?.session || session;
            this._mountSession(info, snap?.buffer || '');
        } catch {
            if (!this._disposed) {
                this._mountSession(session, '');
            }
        }
    }

    private _mountSession(info: PtySessionInfo, replayBuffer: string): MountedTerminalEntry {
        const existing = this._entries.get(info.id);
        if (existing) {
            existing.info = info;
            return existing;
        }

        const host = this._q<HTMLElement>('#xterm-host');
        if (!host) {
            throw new Error('Missing #xterm-host container');
        }

        const wrapperEl = document.createElement('div');
        wrapperEl.className = 'pts-xterm-instance hidden';
        wrapperEl.dataset.sessionId = info.id;
        host.appendChild(wrapperEl);

        const { Terminal, FitAddon, WebLinksAddon } = loadXtermBundle();
        const themePalette = THEMES[this._settings.theme] || THEMES['catppuccin-mocha'];
        const linkCollector = new PtySessionLinkCollector(40);

        const entry: MountedTerminalEntry = {
            info: { ...info },
            wrapperEl,
            term: null,
            fitAddon: null,
            linkCollector,
            lastCols: info.cols || 80,
            lastRows: info.rows || 24,
        };

        const term = new Terminal({
            fontFamily: this._settings.fontFamily,
            fontSize: this._settings.fontSize,
            lineHeight: this._settings.lineHeight,
            scrollback: this._settings.scrollback,
            cursorStyle: this._settings.cursorStyle,
            cursorBlink: this._settings.cursorBlink,
            theme: themePalette,
            allowProposedApi: true,
            macOptionIsMeta: true,
            linkHandler: {
                allowNonHttpProtocols: true,
                activate: (ev: MouseEvent, uri: string) => {
                    this._activateTerminalLink(entry, ev, uri);
                },
                hover: (_ev: MouseEvent, uri: string) => {
                    this._showLinkHover(uri, extractDisplayName(uri));
                },
                leave: () => {
                    this._hideLinkHover();
                },
            },
        });

        const fitAddon = new FitAddon();
        const webLinksAddon = new WebLinksAddon(
            (ev: MouseEvent, uri: string) => {
                this._activateTerminalLink(entry, ev, uri);
            },
            {
                hover: (_ev: MouseEvent, uri: string) => {
                    this._showLinkHover(uri, extractDisplayName(uri));
                },
                leave: () => {
                    this._hideLinkHover();
                },
            }
        );
        term.loadAddon(fitAddon);
        term.loadAddon(webLinksAddon);
        term.registerLinkProvider(
            createTerminalPathLinkProvider(term, {
                collector: linkCollector,
                onActivate: (ev: MouseEvent, target: string) => {
                    this._activateTerminalLink(entry, ev, target);
                },
                onHover: (_ev: MouseEvent, target: string, displayName: string) => {
                    this._showLinkHover(target, displayName);
                },
                onLeave: () => {
                    this._hideLinkHover();
                },
            })
        );
        term.open(wrapperEl);

        entry.term = term;
        entry.fitAddon = fitAddon;

        term.attachCustomKeyEventHandler((ev: KeyboardEvent) => this._handleXtermKeyEvent(entry, ev));
        term.onData((data: string) => {
            if (this._disposed) {
                return;
            }
            ptyWrite(entry.info.id, data);
        });

        if (replayBuffer) {
            linkCollector.pushChunk(replayBuffer);
            term.write(replayBuffer);
        }

        if (!info.running && typeof info.exitCode === 'number') {
            term.writeln(`\r\n\x1b[90m[Process exited with code ${info.exitCode}]\x1b[0m`);
        }

        this._entries.set(info.id, entry);
        if (!this._tabOrder.includes(info.id)) {
            this._tabOrder.push(info.id);
        }
        this._renderEmptyAndTabs();
        return entry;
    }

    private _handleXtermKeyEvent(entry: MountedTerminalEntry, ev: KeyboardEvent): boolean {
        if (ev.type !== 'keydown') {
            return true;
        }

        const keyLike: KeyInputLike = {
            key: ev.key || '',
            code: ev.code || '',
            ctrlKey: ev.ctrlKey,
            shiftKey: ev.shiftKey,
            altKey: ev.altKey,
            metaKey: ev.metaKey,
        };

        // Ctrl+C smart handler: copy if selection exists, else pass SIGINT (\x03)
        if (ev.ctrlKey && !ev.shiftKey && !ev.altKey && !ev.metaKey && keyLike.key.toLowerCase() === 'c') {
            if (entry.term.hasSelection()) {
                ev.preventDefault();
                ev.stopPropagation();
                this._copyEntrySelection(entry);
                return false;
            }
        }

        const action = matchKeybinding(keyLike, this._settings.keybindings);
        if (action) {
            const consumed = this._executeKeyAction(action, entry);
            if (consumed) {
                ev.preventDefault();
                ev.stopPropagation();
                return false;
            }
            return true;
        }

        // Let Chromium/Electron handle unbound Ctrl+V via DOM 'paste' (caught in capture on #xterm-host)
        // without xterm sending raw \x16 (SYN) to the PTY before the pasted payload.
        if (ev.ctrlKey && !ev.shiftKey && !ev.altKey && !ev.metaKey && keyLike.key.toLowerCase() === 'v') {
            ev.stopPropagation();
            return false;
        }
        return true;
    }

    private _executeKeyAction(action: TerminalKeyAction, entry?: MountedTerminalEntry): boolean {
        const target = entry || (this._activeId ? this._entries.get(this._activeId) : undefined);
        switch (action) {
            case 'nextTab':
                this.activateTabRelative(1);
                return true;
            case 'prevTab':
                this.activateTabRelative(-1);
                return true;
            case 'newTab':
                void this.spawnProfile(this._settings.defaultProfile);
                return true;
            case 'closeTab':
                if (this._activeId) {
                    void this._closeSession(this._activeId);
                }
                return true;
            case 'renameTab':
                if (this._activeId) {
                    this._beginInlineRename(this._activeId);
                }
                return true;
            case 'copy':
                if (target?.term?.hasSelection()) {
                    this._copyEntrySelection(target);
                    return true;
                }
                return false;
            case 'paste':
                this._pasteToEntry(target);
                return true;
            case 'zoomIn':
                void this._adjustFontSize(1);
                return true;
            case 'zoomOut':
                void this._adjustFontSize(-1);
                return true;
            case 'zoomReset':
                void this._setFontSize(DEFAULT_SETTINGS.fontSize);
                return true;
            case 'clear':
                target?.term.clear();
                return true;
            default:
                return false;
        }
    }

    private _copyEntrySelection(entry?: MountedTerminalEntry): void {
        const target = entry || (this._activeId ? this._entries.get(this._activeId) : undefined);
        if (!target) {
            return;
        }
        const sel = target.term.getSelection();
        if (sel && writeClipboardText(sel)) {
            target.term.clearSelection();
            this._flashStatus('Copied selection');
        }
    }

    private _pasteToEntry(entry?: MountedTerminalEntry, explicitText?: string): void {
        const target = entry || (this._activeId ? this._entries.get(this._activeId) : undefined);
        if (!target) {
            return;
        }
        const text = typeof explicitText === 'string' ? explicitText : readClipboardText();
        if (!text) {
            return;
        }
        const profile = this._settings.profiles.find((p) => p.id === target.info.profile);
        const payload = formatTerminalPastePayload(text, {
            bracketedPasteMode: Boolean(target.term?.modes?.bracketedPasteMode),
            profileKind: profile?.kind === 'ai-agent' ? 'ai-agent' : 'shell',
        });
        if (payload) {
            ptyWrite(target.info.id, payload);
        }
    }

    private _activateSession(id: string | null): void {
        const targetId = id && this._entries.has(id) ? id : null;
        if (this._activeId && this._activeId !== targetId && this._entries.has(this._activeId)) {
            this._lastActiveId = this._activeId;
        }
        this._activeId = targetId;

        for (const [entryId, entry] of this._entries.entries()) {
            const isActive = entryId === this._activeId;
            entry.wrapperEl.classList.toggle('hidden', !isActive);
        }
        this._renderEmptyAndTabs();
        this._updateStatusBar();
        this._updateLinksButtonBadge();
        this._hideLinkHover();
        this._closeContextMenu();
        if (this._viewTab === 'terminal') {
            this._scheduleFit(this._renamingId === null);
        }

        if (this._activeId) {
            const activeTabEl = this._q<HTMLElement>(`.pts-tab[data-select-session="${this._activeId}"]`);
            activeTabEl?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
        }
    }

    private _beginInlineRename(id: string): void {
        if (!this._entries.has(id)) {
            return;
        }
        this._renamingId = id;
        this._renderEmptyAndTabs();
        requestAnimationFrame(() => {
            if (this._disposed) {
                return;
            }
            const input = this._q<HTMLInputElement>('.pts-tab-rename-input');
            if (input) {
                input.focus();
                input.select();
            }
        });
    }

    private _commitInlineRename(id: string, nextTitle: string | null): void {
        if (this._renamingId !== id) {
            return;
        }
        this._renamingId = null;
        const entry = this._entries.get(id);
        if (entry && nextTitle !== null) {
            const trimmed = nextTitle.trim();
            if (trimmed) {
                entry.info.title = trimmed;
            }
        }
        this._renderEmptyAndTabs();
        this._updateStatusBar();
        if (this._activeId && this._viewTab === 'terminal') {
            this._entries.get(this._activeId)?.term.focus();
        }
    }

    private async _closeSession(id: string): Promise<void> {
        const entry = this._entries.get(id);
        if (!entry) {
            return;
        }
        const removedIdx = this._tabOrder.indexOf(id);
        if (entry.info.running) {
            try {
                await ptyKill(id);
            } catch {
                // Ignore kill race.
            }
        }
        try {
            entry.term.dispose();
        } catch {
            // Ignore disposal error.
        }
        entry.wrapperEl.remove();
        this._entries.delete(id);
        this._tabOrder = this._tabOrder.filter((tabId) => tabId !== id);
        if (this._lastActiveId === id) {
            this._lastActiveId = null;
        }
        if (this._renamingId === id) {
            this._renamingId = null;
        }

        if (this._activeId === id) {
            const fallbackIdx = removedIdx >= 0 ? Math.min(removedIdx, this._tabOrder.length - 1) : 0;
            const next = this._tabOrder[fallbackIdx] || null;
            this._activateSession(next);
        } else {
            this._renderEmptyAndTabs();
            this._updateStatusBar();
            this._updateLinksButtonBadge();
        }
    }

    async restartActiveSession(): Promise<void> {
        if (!this._activeId) {
            await this.spawnProfile(this._settings.defaultProfile);
            return;
        }
        const active = this._entries.get(this._activeId);
        const profile = active?.info.profile || this._settings.defaultProfile;
        await this._closeSession(this._activeId);
        await this.spawnProfile(profile);
    }

    private _bindDomEvents(): void {
        // Handle keybinding capture when recording a shortcut + bubble protection
        this._root.addEventListener(
            'keydown',
            (e: KeyboardEvent) => {
                e.stopPropagation();

                if (this._recordingAction) {
                    e.preventDefault();
                    this._handleRecorderKeyInput({
                        key: e.key || '',
                        code: e.code || '',
                        ctrlKey: e.ctrlKey,
                        shiftKey: e.shiftKey,
                        altKey: e.altKey,
                        metaKey: e.metaKey,
                    });
                    return;
                }

                if (e.defaultPrevented) {
                    return;
                }
                const target = e.target as HTMLElement | null;
                if (!target) {
                    return;
                }
                const tag = target.tagName;
                if (
                    tag === 'INPUT' ||
                    tag === 'SELECT' ||
                    tag === 'TEXTAREA' ||
                    Boolean(target.closest('#xterm-host')) ||
                    Boolean(target.closest('#pts-view-setting'))
                ) {
                    return;
                }
                const action = matchKeybinding(
                    {
                        key: e.key || '',
                        code: e.code || '',
                        ctrlKey: e.ctrlKey,
                        shiftKey: e.shiftKey,
                        altKey: e.altKey,
                        metaKey: e.metaKey,
                    },
                    this._settings.keybindings
                );
                if (action && this._executeKeyAction(action)) {
                    e.preventDefault();
                }
            },
            false
        );

        const stopBubble = (e: Event) => {
            e.stopPropagation();
        };
        this._root.addEventListener('keyup', stopBubble, false);
        this._root.addEventListener('keypress', stopBubble, false);

        const tabsEl = this._q<HTMLElement>('#pts-tabs');
        if (tabsEl) {
            tabsEl.addEventListener(
                'wheel',
                (ev: WheelEvent) => {
                    if (ev.deltaY !== 0) {
                        ev.preventDefault();
                        tabsEl.scrollLeft += ev.deltaY;
                    }
                },
                { passive: false }
            );

            tabsEl.addEventListener('auxclick', (ev: MouseEvent) => {
                if (ev.button !== 1) {
                    return;
                }
                const tabBtn = (ev.target as HTMLElement | null)?.closest('[data-select-session]') as HTMLElement | null;
                const sessionId = tabBtn?.dataset.selectSession;
                if (sessionId) {
                    ev.preventDefault();
                    void this._closeSession(sessionId);
                }
            });

            tabsEl.addEventListener('dblclick', (ev: MouseEvent) => {
                const target = ev.target as HTMLElement | null;
                if (!target || target.closest('[data-close-session]')) {
                    return;
                }
                const tabBtn = target.closest('[data-select-session]') as HTMLElement | null;
                const sessionId = tabBtn?.dataset.selectSession;
                if (sessionId) {
                    ev.preventDefault();
                    this._beginInlineRename(sessionId);
                }
            });

            tabsEl.addEventListener('keydown', (ev: KeyboardEvent) => {
                const input = ev.target as HTMLInputElement | null;
                if (!input || !input.classList.contains('pts-tab-rename-input')) {
                    return;
                }
                const sessionId = input.dataset.renameSession || '';
                if (ev.key === 'Enter') {
                    ev.preventDefault();
                    this._commitInlineRename(sessionId, input.value);
                } else if (ev.key === 'Escape') {
                    ev.preventDefault();
                    this._commitInlineRename(sessionId, null);
                }
            });

            tabsEl.addEventListener('focusout', (ev: FocusEvent) => {
                const input = ev.target as HTMLInputElement | null;
                if (input && input.classList.contains('pts-tab-rename-input') && input.dataset.renameSession) {
                    this._commitInlineRename(input.dataset.renameSession, input.value);
                }
            });
        }

        this._root.addEventListener('click', (ev: MouseEvent) => {
            const target = ev.target as HTMLElement | null;
            if (!target) {
                return;
            }
            if (!target.closest('.pts-create-wrap')) {
                this._closeCreateMenu();
            }
            if (!target.closest('.pts-action-wrap')) {
                this._closeActionMenu();
            }
            if (!target.closest('.pts-links-wrap')) {
                this._closeLinksMenu();
            }
            if (!target.closest('#pts-context-menu')) {
                this._closeContextMenu();
            }
            if (target.classList.contains('pts-tab-rename-input') || target.id === 'pts-links-manual-input') {
                return;
            }

            const openLinkBtn = target.closest('[data-open-link-target]') as HTMLElement | null;
            if (openLinkBtn && openLinkBtn.dataset.openLinkTarget) {
                this._closeLinksMenu();
                this._closeContextMenu();
                void this._openTerminalTarget(openLinkBtn.dataset.openLinkTarget);
                return;
            }

            const revealLinkBtn = target.closest('[data-reveal-link-target]') as HTMLElement | null;
            if (revealLinkBtn && revealLinkBtn.dataset.revealLinkTarget) {
                this._closeLinksMenu();
                this._closeContextMenu();
                void this._revealTerminalTarget(revealLinkBtn.dataset.revealLinkTarget);
                return;
            }

            if (target.closest('#pts-links-manual-btn')) {
                const input = this._q<HTMLInputElement>('#pts-links-manual-input');
                const val = input?.value?.trim() || '';
                if (val) {
                    this._closeLinksMenu();
                    void this._openTerminalTarget(val);
                }
                return;
            }

            const ctxBtn = target.closest('[data-ctx-action]') as HTMLElement | null;
            if (ctxBtn) {
                const ctxAct = ctxBtn.dataset.ctxAction || '';
                const ctxVal = ctxBtn.dataset.ctxTarget || '';
                this._closeContextMenu();
                this._handleContextAction(ctxAct, ctxVal);
                return;
            }

            const viewTabBtn = target.closest('[data-view-tab]') as HTMLElement | null;
            if (viewTabBtn) {
                const view = viewTabBtn.dataset.viewTab === 'setting' ? 'setting' : 'terminal';
                this._switchViewTab(view);
                return;
            }

            const spawnBtn = target.closest('[data-spawn-profile]') as HTMLElement | null;
            if (spawnBtn && spawnBtn.dataset.spawnProfile) {
                void this.spawnProfile(spawnBtn.dataset.spawnProfile);
                return;
            }

            const closeBtn = target.closest('[data-close-session]') as HTMLElement | null;
            if (closeBtn) {
                ev.stopPropagation();
                const sessionId = closeBtn.dataset.closeSession;
                if (sessionId) {
                    void this._closeSession(sessionId);
                }
                return;
            }

            const tabBtn = target.closest('[data-select-session]') as HTMLElement | null;
            if (tabBtn) {
                const sessionId = tabBtn.dataset.selectSession || null;
                this._activateSession(sessionId);
                return;
            }

            const presetBtn = target.closest('[data-add-preset]') as HTMLElement | null;
            if (presetBtn && presetBtn.dataset.addPreset) {
                this._addPresetProfile(presetBtn.dataset.addPreset);
                return;
            }

            const profActionBtn = target.closest('[data-profile-action]') as HTMLElement | null;
            if (profActionBtn) {
                this._handleProfileRowAction(
                    profActionBtn.dataset.profileAction || '',
                    profActionBtn.dataset.profileId || ''
                );
                return;
            }

            const kbActionBtn = target.closest('[data-keybind-action]') as HTMLElement | null;
            if (kbActionBtn) {
                this._handleKeybindRowAction(
                    kbActionBtn.dataset.keybindAction || '',
                    kbActionBtn.dataset.keybindName as TerminalKeyAction
                );
                return;
            }

            const actionBtn = target.closest('[data-action]') as HTMLElement | null;
            if (actionBtn) {
                void this._handleToolbarAction(actionBtn.dataset.action || '');
            }
        });

        const linksMenu = this._q<HTMLElement>('#pts-links-menu');
        if (linksMenu) {
            linksMenu.addEventListener('keydown', (ev: KeyboardEvent) => {
                const input = ev.target as HTMLInputElement | null;
                if (ev.key === 'Escape') {
                    ev.preventDefault();
                    this._closeLinksMenu();
                    if (this._activeId) {
                        this._entries.get(this._activeId)?.term.focus();
                    }
                    return;
                }
                if (input && input.id === 'pts-links-manual-input' && ev.key === 'Enter') {
                    ev.preventDefault();
                    const val = input.value.trim();
                    if (val) {
                        this._closeLinksMenu();
                        void this._openTerminalTarget(val);
                    }
                }
            });
        }

        const host = this._q<HTMLElement>('#xterm-host');
        if (host) {
            host.addEventListener('mousedown', (ev: MouseEvent) => {
                this._lastMouseDownPos = { x: ev.clientX, y: ev.clientY, button: ev.button };
                if (ev.button === 0) {
                    this._closeContextMenu();
                    this._closeActionMenu();
                    this._closeLinksMenu();
                }
                if (!this._activeId) {
                    return;
                }
                const entry = this._entries.get(this._activeId);
                if (entry && ev.button !== 2) {
                    requestAnimationFrame(() => {
                        if (!this._disposed && this._viewTab === 'terminal') {
                            entry.term.focus();
                        }
                    });
                }
            });

            host.addEventListener(
                'paste',
                (ev: ClipboardEvent) => {
                    const clipText = ev.clipboardData?.getData('text/plain') || readClipboardText();
                    ev.preventDefault();
                    ev.stopPropagation();
                    (ev as any).stopImmediatePropagation?.();
                    const entry = this._activeId ? this._entries.get(this._activeId) : undefined;
                    if (entry && clipText) {
                        this._pasteToEntry(entry, clipText);
                    }
                },
                true
            );

            host.addEventListener('contextmenu', (ev: MouseEvent) => {
                ev.preventDefault();
                ev.stopPropagation();
                const entry = this._activeId ? this._entries.get(this._activeId) : undefined;
                if (!entry) {
                    return;
                }
                this._showContextMenu(entry, ev);
            });

            host.addEventListener('focusin', () => {
                if (!this._terminalFocused) {
                    this._terminalFocused = true;
                    reportTerminalFocus(true);
                }
            });

            host.addEventListener('focusout', (ev: FocusEvent) => {
                const related = ev.relatedTarget as Node | null;
                if (related && host.contains(related)) {
                    return;
                }
                setTimeout(() => {
                    if (this._disposed) {
                        return;
                    }
                    const shadowOrDoc = this._root.getRootNode?.() as Document | ShadowRoot | undefined;
                    const activeEl =
                        shadowOrDoc && 'activeElement' in shadowOrDoc
                            ? shadowOrDoc.activeElement
                            : document.activeElement;
                    if (activeEl && host.contains(activeEl)) {
                        return;
                    }
                    if (this._terminalFocused) {
                        this._terminalFocused = false;
                        reportTerminalFocus(false);
                    }
                }, 0);
            });

            if (typeof ResizeObserver !== 'undefined') {
                this._resizeObserver = new ResizeObserver(() => {
                    this._scheduleFit(false);
                });
                this._resizeObserver.observe(host);
            }
        }
    }

    private _bindBroadcasts(): void {
        this._unsubscribers.push(
            subscribeHostBroadcast<{ id: string; data: string }>('pty-data', (ev) => {
                if (this._disposed || !ev?.id) {
                    return;
                }
                const entry = this._entries.get(ev.id);
                if (entry && typeof ev.data === 'string') {
                    entry.term.write(ev.data);
                    if (entry.linkCollector.pushChunk(ev.data) && entry.info.id === this._activeId) {
                        this._scheduleLinksUiUpdate();
                    }
                }
            })
        );

        this._unsubscribers.push(
            subscribeHostBroadcast<{ id: string; exitCode: number }>('pty-exit', (ev) => {
                if (this._disposed || !ev?.id) {
                    return;
                }
                const entry = this._entries.get(ev.id);
                if (!entry) {
                    return;
                }
                entry.info.running = false;
                entry.info.exitCode = ev.exitCode;
                entry.term.writeln(`\r\n\x1b[90m[Process exited with code ${ev.exitCode}]\x1b[0m`);
                this._renderEmptyAndTabs();
                this._updateStatusBar();
            })
        );

        this._unsubscribers.push(
            subscribeHostBroadcast<TerminalSettings>('settings-changed', (next) => {
                if (this._disposed || !next) {
                    return;
                }
                this._settings = sanitizeSettings(next);
                this._syncDraftsFromSettings();
                this._populateSettingsForm();
                this._renderCreateMenu();
                this._renderEmptyAndTabs();
                this._applySettingsToAllTerminals();
            })
        );

        this._unsubscribers.push(
            subscribeHostBroadcast('restart-active', () => {
                if (!this._disposed) {
                    void this.restartActiveSession();
                }
            })
        );

        this._unsubscribers.push(
            subscribeHostBroadcast<TerminalShortcutPayload>('shortcut', (payload) => {
                if (this._disposed || !payload) {
                    return;
                }
                if (this._recordingAction) {
                    this._handleRecorderKeyInput(payload);
                    return;
                }
                if (!this._terminalFocused || this._viewTab !== 'terminal') {
                    return;
                }
                const active = this._activeId ? this._entries.get(this._activeId) : undefined;
                if (!active) {
                    return;
                }

                // Ctrl+C smart copy vs SIGINT
                if (
                    payload.ctrlKey &&
                    !payload.shiftKey &&
                    !payload.altKey &&
                    String(payload.key || '').toLowerCase() === 'c'
                ) {
                    if (active.term.hasSelection()) {
                        this._copyEntrySelection(active);
                    } else {
                        ptyWrite(active.info.id, '\x03');
                    }
                    return;
                }

                const kbAction = matchKeybinding(payload, this._settings.keybindings);
                if (kbAction && this._executeKeyAction(kbAction, active)) {
                    return;
                }

                const mapped = shortcutPayloadToSequence(payload);
                if (mapped.action === 'copy') {
                    this._copyEntrySelection(active);
                } else if (mapped.action === 'paste') {
                    this._pasteToEntry(active);
                } else if (mapped.action === 'copy-or-sigint') {
                    if (active.term.hasSelection()) {
                        this._copyEntrySelection(active);
                    } else {
                        ptyWrite(active.info.id, '\x03');
                    }
                } else if (mapped.action === 'zoom-in') {
                    void this._adjustFontSize(1);
                } else if (mapped.action === 'zoom-out') {
                    void this._adjustFontSize(-1);
                } else if (mapped.action === 'zoom-reset') {
                    void this._setFontSize(DEFAULT_SETTINGS.fontSize);
                } else if (mapped.sequence) {
                    ptyWrite(active.info.id, mapped.sequence);
                }
            })
        );
    }

    private async _handleToolbarAction(action: string): Promise<void> {
        switch (action) {
            case 'toggle-create-menu':
                this._closeActionMenu();
                this._closeLinksMenu();
                this._toggleCreateMenu();
                break;
            case 'toggle-action-menu':
                this._closeCreateMenu();
                this._closeLinksMenu();
                this._toggleActionMenu();
                break;
            case 'toggle-links-menu':
                this._closeCreateMenu();
                this._closeActionMenu();
                this._toggleLinksMenu();
                break;
            case 'prev-tab':
                this.activateTabRelative(-1);
                break;
            case 'next-tab':
                this.activateTabRelative(1);
                break;
            case 'restart':
                this._closeActionMenu();
                await this.restartActiveSession();
                break;
            case 'clear': {
                this._closeActionMenu();
                const entry = this._activeId ? this._entries.get(this._activeId) : undefined;
                entry?.term.clear();
                entry?.term.focus();
                break;
            }
            case 'copy':
                this._closeActionMenu();
                this._copyEntrySelection();
                if (this._activeId) {
                    this._entries.get(this._activeId)?.term.focus();
                }
                break;
            case 'paste':
                this._closeActionMenu();
                this._pasteToEntry();
                if (this._activeId) {
                    this._entries.get(this._activeId)?.term.focus();
                }
                break;
            case 'font-inc':
                this._closeActionMenu();
                await this._adjustFontSize(1);
                break;
            case 'font-dec':
                this._closeActionMenu();
                await this._adjustFontSize(-1);
                break;
            case 'new-profile-custom':
                this._openProfileEditor(null, 'shell');
                break;
            case 'cancel-profile-edit':
                this._editingProfileId = null;
                this._q('#cfg-profile-editor')?.classList.add('hidden');
                break;
            case 'save-profile-edit':
                this._commitProfileEditor();
                break;
            case 'reset-keybindings':
                this._draftKeybindings = { ...DEFAULT_KEYBINDINGS };
                this._setRecordingAction(null);
                this._renderKeybindingsList();
                this._setSettingStatus('Keybindings reset in draft — click Save & Apply.');
                break;
            case 'save-settings':
                await this._saveSettingsFromForm();
                break;
            case 'reset-settings':
                this._settings = sanitizeSettings(
                    await persistSettings({
                        ...DEFAULT_SETTINGS,
                        profiles: DEFAULT_PROFILES.map((p) => ({ ...p })),
                        keybindings: { ...DEFAULT_KEYBINDINGS },
                    })
                );
                this._syncDraftsFromSettings();
                this._populateSettingsForm();
                this._renderCreateMenu();
                this._renderEmptyAndTabs();
                this._applySettingsToAllTerminals();
                this._setSettingStatus('Reset all settings, profiles, and keybindings to defaults.');
                this._flashStatus('Reset to defaults');
                break;
            default:
                break;
        }
    }

    private _addPresetProfile(presetId: string): void {
        if (presetId === '__custom_shell') {
            this._openProfileEditor(null, 'shell');
            return;
        }
        if (presetId === '__custom_agent') {
            this._openProfileEditor(null, 'ai-agent');
            return;
        }
        const tpl = PROFILE_TEMPLATES.find((t) => t.suggestedId === presetId);
        if (!tpl) return;

        let nextId = tpl.suggestedId;
        const used = new Set(this._draftProfiles.map((p) => p.id));
        let counter = 2;
        while (used.has(nextId)) {
            nextId = `${tpl.suggestedId}-${counter++}`;
        }

        this._draftProfiles.push({
            id: nextId,
            name: counter > 2 ? `${tpl.name} (${counter - 1})` : tpl.name,
            kind: tpl.kind,
            command: tpl.command,
            args: tpl.args,
        });
        this._renderDefaultProfileOptions();
        this._renderProfilesList();
        this._setSettingStatus(`Added "${tpl.name}" to draft profiles — click Save & Apply.`);
    }

    private _handleProfileRowAction(action: string, profileId: string): void {
        const idx = this._draftProfiles.findIndex((p) => p.id === profileId);
        if (idx === -1) return;
        const target = this._draftProfiles[idx];

        if (action === 'set-default') {
            const sel = this._q<HTMLSelectElement>('#cfg-defaultProfile');
            if (sel) sel.value = profileId;
            this._renderProfilesList();
        } else if (action === 'edit') {
            this._openProfileEditor(target, target.kind);
        } else if (action === 'duplicate') {
            const copyId = `${target.id}-copy-${Date.now().toString(36).slice(-3)}`;
            this._draftProfiles.push({
                ...target,
                id: copyId,
                name: `${target.name} Copy`,
                builtIn: false,
            });
            this._renderDefaultProfileOptions();
            this._renderProfilesList();
        } else if (action === 'delete') {
            if (this._draftProfiles.length <= 1) {
                this._setSettingStatus('Cannot delete the last remaining profile.');
                return;
            }
            this._draftProfiles.splice(idx, 1);
            const sel = this._q<HTMLSelectElement>('#cfg-defaultProfile');
            if (sel && sel.value === profileId) {
                sel.value = this._draftProfiles[0].id;
            }
            if (this._editingProfileId === profileId) {
                this._editingProfileId = null;
                this._q('#cfg-profile-editor')?.classList.add('hidden');
            }
            this._renderDefaultProfileOptions();
            this._renderProfilesList();
        }
    }

    private _openProfileEditor(profile: TerminalProfileConfig | null, fallbackKind: TerminalProfileKind): void {
        this._editingProfileId = profile ? profile.id : '__new__';
        const editor = this._q('#cfg-profile-editor');
        editor?.classList.remove('hidden');

        const setVal = (id: string, v: string) => {
            const el = this._q<HTMLInputElement | HTMLSelectElement>(`#${id}`);
            if (el) el.value = v;
        };

        setVal('prof-edit-name', profile?.name || '');
        setVal('prof-edit-kind', profile?.kind || fallbackKind);
        setVal('prof-edit-command', profile?.command || '');
        setVal('prof-edit-args', profile?.args || '');
        setVal('prof-edit-dirflag', profile?.projectDirFlag || '');
        setVal('prof-edit-cwd', profile?.cwd || '');
        this._q<HTMLInputElement>('#prof-edit-name')?.focus();
    }

    private _commitProfileEditor(): void {
        const val = (id: string) => this._q<HTMLInputElement | HTMLSelectElement>(`#${id}`)?.value?.trim() || '';
        const name = val('prof-edit-name');
        const kind: TerminalProfileKind = val('prof-edit-kind') === 'ai-agent' ? 'ai-agent' : 'shell';
        const command = val('prof-edit-command');
        const args = val('prof-edit-args');
        const projectDirFlag = val('prof-edit-dirflag') || undefined;
        const cwd = val('prof-edit-cwd') || undefined;

        if (!command) {
            this._setSettingStatus('Command / Executable cannot be empty.');
            return;
        }

        if (this._editingProfileId && this._editingProfileId !== '__new__') {
            const idx = this._draftProfiles.findIndex((p) => p.id === this._editingProfileId);
            if (idx >= 0) {
                this._draftProfiles[idx] = {
                    ...this._draftProfiles[idx],
                    name: name || command,
                    kind,
                    command,
                    args,
                    projectDirFlag,
                    cwd,
                };
            }
        } else {
            const baseSlug = (name || command).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'profile';
            let nextId = baseSlug;
            const used = new Set(this._draftProfiles.map((p) => p.id));
            let c = 2;
            while (used.has(nextId)) {
                nextId = `${baseSlug}-${c++}`;
            }
            this._draftProfiles.push({
                id: nextId,
                name: name || command,
                kind,
                command,
                args,
                projectDirFlag,
                cwd,
            });
        }

        this._editingProfileId = null;
        this._q('#cfg-profile-editor')?.classList.add('hidden');
        this._renderDefaultProfileOptions();
        this._renderProfilesList();
        this._setSettingStatus('Profile updated in draft — click Save & Apply.');
    }

    private _handleKeybindRowAction(action: string, name: TerminalKeyAction): void {
        if (!name) return;
        if (action === 'record') {
            const nextAction = this._recordingAction === name ? null : name;
            this._setRecordingAction(nextAction);
            this._renderKeybindingsList();
            if (nextAction) {
                this._setSettingStatus('Press key combination (e.g. Alt+Shift+L, Ctrl+Shift+V) or Esc to cancel.');
                requestAnimationFrame(() => {
                    if (this._disposed || this._recordingAction !== nextAction) return;
                    const activeBtn = this._q<HTMLElement>(
                        `[data-keybind-action="record"][data-keybind-name="${nextAction}"]`
                    );
                    activeBtn?.focus?.();
                });
            }
        } else if (action === 'clear') {
            this._draftKeybindings[name] = '';
            if (this._recordingAction === name) {
                this._setRecordingAction(null);
            }
            this._renderKeybindingsList();
        }
    }

    private _setRecordingAction(action: TerminalKeyAction | null): void {
        this._recordingAction = action;
        if (action) {
            this._attachRecorderListener();
            reportTerminalFocus(true);
        } else {
            this._detachRecorderListener();
            if (!this._terminalFocused || this._viewTab !== 'terminal') {
                reportTerminalFocus(false);
            }
        }
    }

    private _attachRecorderListener(): void {
        if (this._recorderCaptureListener || typeof window === 'undefined') {
            return;
        }
        this._recorderCaptureListener = (e: KeyboardEvent) => {
            if (this._disposed || !this._recordingAction) {
                return;
            }
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation?.();
            this._handleRecorderKeyInput({
                key: e.key || '',
                code: e.code || '',
                ctrlKey: e.ctrlKey,
                shiftKey: e.shiftKey,
                altKey: e.altKey,
                metaKey: e.metaKey,
            });
        };
        window.addEventListener('keydown', this._recorderCaptureListener, true);
    }

    private _detachRecorderListener(): void {
        if (!this._recorderCaptureListener || typeof window === 'undefined') {
            this._recorderCaptureListener = null;
            return;
        }
        window.removeEventListener('keydown', this._recorderCaptureListener, true);
        this._recorderCaptureListener = null;
    }

    private _handleRecorderKeyInput(keyLike: KeyInputLike): void {
        const activeAction = this._recordingAction;
        if (!activeAction) {
            return;
        }
        const keyStr = String(keyLike.key || '');
        if (keyStr === 'Escape' || keyLike.code === 'Escape') {
            this._setRecordingAction(null);
            this._renderKeybindingsList();
            this._setSettingStatus('Key recording cancelled.');
            return;
        }
        if (
            keyStr === 'Control' ||
            keyStr === 'Shift' ||
            keyStr === 'Alt' ||
            keyStr === 'Meta' ||
            keyStr === 'AltGraph'
        ) {
            return;
        }
        const chord = keyEventToChord(keyLike);
        if (!chord) {
            this._setSettingStatus('Include Ctrl / Alt / Meta modifier (or press F1–F12, Esc to cancel).');
            return;
        }
        this._draftKeybindings[activeAction] = chord;
        this._setRecordingAction(null);
        this._renderKeybindingsList();
        const meta = KEYBINDING_CATALOG.find((m) => m.action === activeAction);
        this._setSettingStatus(`Recorded "${chord}" for ${meta?.label || activeAction} — click Save & Apply.`);
    }

    private async _adjustFontSize(delta: number): Promise<void> {
        await this._setFontSize(this._settings.fontSize + delta);
    }

    private async _setFontSize(size: number): Promise<void> {
        const next = Math.max(10, Math.min(24, Math.round(size)));
        if (next === this._settings.fontSize) {
            return;
        }
        this._settings = sanitizeSettings(await persistSettings({ fontSize: next }));
        this._populateSettingsForm();
        this._applySettingsToAllTerminals();
    }

    private _populateSettingsForm(): void {
        const setVal = (id: string, val: string | number) => {
            const el = this._q<HTMLInputElement | HTMLSelectElement>(`#${id}`);
            if (el) {
                el.value = String(val);
            }
        };
        const setChecked = (id: string, checked: boolean) => {
            const el = this._q<HTMLInputElement>(`#${id}`);
            if (el) {
                el.checked = Boolean(checked);
            }
        };

        this._renderDefaultProfileOptions(this._settings.defaultProfile);
        setVal('cfg-theme', this._settings.theme);
        setVal('cfg-cursorStyle', this._settings.cursorStyle);
        setVal('cfg-fontSize', this._settings.fontSize);
        setVal('cfg-fontFamily', this._settings.fontFamily);
        setChecked('cfg-autoStartOnOpen', this._settings.autoStartOnOpen);
        setChecked('cfg-cursorBlink', this._settings.cursorBlink);
        setChecked('cfg-stripXdgEnv', this._settings.stripXdgEnv);
        setChecked('cfg-preferWorkerBackend', this._settings.preferWorkerBackend);

        this._renderPresetButtons();
        this._renderProfilesList();
        this._renderKeybindingsList();
    }

    private _renderDefaultProfileOptions(selectedId?: string): void {
        const sel = this._q<HTMLSelectElement>('#cfg-defaultProfile');
        if (!sel) return;
        const prev = selectedId || sel.value || this._settings.defaultProfile;
        sel.innerHTML = '';
        for (const prof of this._draftProfiles) {
            const opt = document.createElement('option');
            opt.value = prof.id;
            opt.textContent = `${prof.name} [${prof.kind === 'ai-agent' ? 'AI' : 'Shell'}]`;
            sel.appendChild(opt);
        }
        if (this._draftProfiles.some((p) => p.id === prev)) {
            sel.value = prev;
        }
    }

    private _renderPresetButtons(): void {
        const row = this._q<HTMLElement>('#cfg-preset-row');
        if (!row) return;
        row.innerHTML = '';

        for (const tpl of PROFILE_TEMPLATES) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'pts-btn';
            btn.dataset.addPreset = tpl.suggestedId;
            btn.textContent = `+ ${tpl.name}`;
            row.appendChild(btn);
        }

        const customShell = document.createElement('button');
        customShell.type = 'button';
        customShell.className = 'pts-btn';
        customShell.dataset.addPreset = '__custom_shell';
        customShell.textContent = '+ Custom Shell';
        row.appendChild(customShell);

        const customAgent = document.createElement('button');
        customAgent.type = 'button';
        customAgent.className = 'pts-btn';
        customAgent.dataset.addPreset = '__custom_agent';
        customAgent.textContent = '+ Custom AI Agent';
        row.appendChild(customAgent);
    }

    private _renderProfilesList(): void {
        const list = this._q<HTMLElement>('#cfg-profiles-list');
        if (!list) return;
        list.innerHTML = '';

        const currentDefault =
            this._q<HTMLSelectElement>('#cfg-defaultProfile')?.value || this._settings.defaultProfile;

        for (const prof of this._draftProfiles) {
            const isDef = prof.id === currentDefault;
            const row = document.createElement('div');
            row.className = `pts-profile-row${isDef ? ' is-default' : ''}`;

            const info = document.createElement('div');
            info.className = 'pts-profile-info';

            const nameRow = document.createElement('div');
            nameRow.className = 'pts-profile-name';
            const titleSpan = document.createElement('span');
            titleSpan.textContent = isDef ? `★ ${prof.name}` : prof.name;
            const pill = document.createElement('span');
            pill.className = `pts-kind-pill ${prof.kind}`;
            pill.textContent = prof.kind === 'ai-agent' ? 'AI Agent' : 'Shell';
            nameRow.appendChild(titleSpan);
            nameRow.appendChild(pill);

            const cmdSpan = document.createElement('div');
            cmdSpan.className = 'pts-profile-cmd';
            const flagNote = prof.projectDirFlag ? ` ${prof.projectDirFlag} {projectRoot}` : '';
            cmdSpan.textContent = `${prof.command} ${prof.args}${flagNote}`.trim();

            info.appendChild(nameRow);
            info.appendChild(cmdSpan);

            const actions = document.createElement('div');
            actions.className = 'pts-row-actions';

            const mkBtn = (label: string, act: string, extraClass = '') => {
                const b = document.createElement('button');
                b.type = 'button';
                b.className = `pts-btn compact${extraClass ? ` ${extraClass}` : ''}`;
                b.dataset.profileAction = act;
                b.dataset.profileId = prof.id;
                b.textContent = label;
                return b;
            };

            if (!isDef) {
                actions.appendChild(mkBtn('Set Default', 'set-default'));
            }
            actions.appendChild(mkBtn('Edit', 'edit'));
            actions.appendChild(mkBtn('Duplicate', 'duplicate'));
            if (this._draftProfiles.length > 1) {
                actions.appendChild(mkBtn('Delete', 'delete', 'danger'));
            }

            row.appendChild(info);
            row.appendChild(actions);
            list.appendChild(row);
        }
    }

    private _renderKeybindingsList(): void {
        const list = this._q<HTMLElement>('#cfg-keybindings-list');
        if (!list) return;
        list.innerHTML = '';

        for (const meta of KEYBINDING_CATALOG) {
            const chord = this._draftKeybindings[meta.action] || '';
            const isRec = this._recordingAction === meta.action;

            const row = document.createElement('div');
            row.className = 'pts-keybind-row';

            const info = document.createElement('div');
            info.className = 'pts-keybind-info';
            const lbl = document.createElement('div');
            lbl.className = 'pts-profile-name';
            lbl.textContent = meta.label;
            const desc = document.createElement('div');
            desc.className = 'pts-keybind-desc';
            desc.textContent = meta.description;
            info.appendChild(lbl);
            info.appendChild(desc);

            const right = document.createElement('div');
            right.className = 'pts-row-actions';

            const pill = document.createElement('span');
            pill.className = `pts-chord-pill${!chord ? ' unbound' : ''}`;
            pill.textContent = isRec ? 'Press keys (Esc cancel)...' : chord || 'Unbound';

            const recBtn = document.createElement('button');
            recBtn.type = 'button';
            recBtn.className = `pts-btn compact${isRec ? ' recording' : ''}`;
            recBtn.dataset.keybindAction = 'record';
            recBtn.dataset.keybindName = meta.action;
            recBtn.textContent = isRec ? 'Listening...' : 'Record';

            const clrBtn = document.createElement('button');
            clrBtn.type = 'button';
            clrBtn.className = 'pts-btn compact';
            clrBtn.dataset.keybindAction = 'clear';
            clrBtn.dataset.keybindName = meta.action;
            clrBtn.textContent = 'Clear';

            right.appendChild(pill);
            right.appendChild(recBtn);
            right.appendChild(clrBtn);
            row.appendChild(info);
            row.appendChild(right);
            list.appendChild(row);
        }
    }

    private _setSettingStatus(text: string): void {
        const el = this._q('#setting-save-status');
        if (el) {
            el.textContent = text;
        }
    }

    private async _saveSettingsFromForm(): Promise<void> {
        const val = (id: string): string => this._q<HTMLInputElement | HTMLSelectElement>(`#${id}`)?.value ?? '';
        const checked = (id: string): boolean => Boolean(this._q<HTMLInputElement>(`#${id}`)?.checked);

        const next = await persistSettings({
            defaultProfile: val('cfg-defaultProfile') || 'cmd',
            profiles: sanitizeProfiles(this._draftProfiles),
            keybindings: { ...this._draftKeybindings },
            theme: val('cfg-theme') as TerminalThemeId,
            cursorStyle: val('cfg-cursorStyle') as TerminalSettings['cursorStyle'],
            fontSize: Number(val('cfg-fontSize') || DEFAULT_SETTINGS.fontSize),
            fontFamily: val('cfg-fontFamily'),
            autoStartOnOpen: checked('cfg-autoStartOnOpen'),
            cursorBlink: checked('cfg-cursorBlink'),
            stripXdgEnv: checked('cfg-stripXdgEnv'),
            preferWorkerBackend: checked('cfg-preferWorkerBackend'),
        });

        this._settings = sanitizeSettings(next);
        this._syncDraftsFromSettings();
        this._populateSettingsForm();
        this._renderCreateMenu();
        this._renderEmptyAndTabs();
        this._applySettingsToAllTerminals();
        this._setSettingStatus('Saved and applied.');
        this._flashStatus('Settings saved');
    }

    private _applyThemeStage(): void {
        this._root.dataset.theme = this._settings.theme;
        const stage = this._q<HTMLElement>('.pts-term-stage');
        const palette = THEMES[this._settings.theme] || THEMES['catppuccin-mocha'];
        if (stage) {
            stage.style.background = palette.background;
        }
    }

    private _applySettingsToAllTerminals(): void {
        this._applyThemeStage();
        const palette = THEMES[this._settings.theme] || THEMES['catppuccin-mocha'];
        for (const entry of this._entries.values()) {
            entry.term.options.fontFamily = this._settings.fontFamily;
            entry.term.options.fontSize = this._settings.fontSize;
            entry.term.options.lineHeight = this._settings.lineHeight;
            entry.term.options.cursorStyle = this._settings.cursorStyle;
            entry.term.options.cursorBlink = this._settings.cursorBlink;
            entry.term.options.scrollback = this._settings.scrollback;
            entry.term.options.theme = palette;
        }
        this._scheduleFit(false);
    }

    private _scheduleFit(focusAfter: boolean): void {
        if (this._fitRaf) {
            cancelAnimationFrame(this._fitRaf);
        }
        this._fitRaf = requestAnimationFrame(() => {
            this._fitRaf = 0;
            if (this._disposed || !this._activeId || this._viewTab !== 'terminal') {
                return;
            }
            const entry = this._entries.get(this._activeId);
            if (!entry) {
                return;
            }
            const rect = entry.wrapperEl.getBoundingClientRect();
            if (rect.width < 20 || rect.height < 20) {
                return;
            }
            try {
                entry.fitAddon.fit();
            } catch {
                return;
            }
            const cols = entry.term.cols;
            const rows = entry.term.rows;
            if (cols > 0 && rows > 0 && (cols !== entry.lastCols || rows !== entry.lastRows)) {
                entry.lastCols = cols;
                entry.lastRows = rows;
                entry.info.cols = cols;
                entry.info.rows = rows;
                ptyResize(entry.info.id, cols, rows);
            }
            this._updateStatusBar();
            if (focusAfter) {
                entry.term.focus();
            }
        });
    }

    private _estimateGridSize(): { cols: number; rows: number } {
        const host = this._q<HTMLElement>('#xterm-host');
        if (!host) {
            return { cols: 100, rows: 28 };
        }
        const rect = host.getBoundingClientRect();
        if (rect.width < 40 || rect.height < 40) {
            return { cols: 100, rows: 28 };
        }
        const approxCharW = Math.max(6, this._settings.fontSize * 0.62);
        const approxCharH = Math.max(12, this._settings.fontSize * this._settings.lineHeight * 1.15);
        return {
            cols: Math.max(40, Math.floor((rect.width - 16) / approxCharW)),
            rows: Math.max(12, Math.floor((rect.height - 12) / approxCharH)),
        };
    }

    private _renderEmptyAndTabs(): void {
        const emptyEl = this._q<HTMLElement>('#pts-empty-state');
        const emptyBtns = this._q<HTMLElement>('#pts-empty-buttons');
        const tabsEl = this._q<HTMLElement>('#pts-tabs');
        const hasAny = this._entries.size > 0;
        emptyEl?.classList.toggle('hidden', hasAny);

        if (!hasAny && emptyBtns) {
            emptyBtns.innerHTML = '';
            for (const prof of this._settings.profiles.slice(0, 5)) {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = `pts-btn${prof.id === this._settings.defaultProfile ? ' primary' : ''}`;
                btn.dataset.spawnProfile = prof.id;
                btn.textContent = `+ ${prof.name}`;
                emptyBtns.appendChild(btn);
            }
        }

        if (!tabsEl) {
            return;
        }
        tabsEl.innerHTML = '';

        this._tabOrder = this._tabOrder.filter((id) => this._entries.has(id));
        for (const id of this._entries.keys()) {
            if (!this._tabOrder.includes(id)) {
                this._tabOrder.push(id);
            }
        }

        this._tabOrder.forEach((sessionId, idx) => {
            const entry = this._entries.get(sessionId);
            if (!entry) {
                return;
            }
            const isActive = entry.info.id === this._activeId;
            const tab = document.createElement('button');
            tab.type = 'button';
            tab.className = `pts-tab${isActive ? ' active' : ''}${entry.info.running ? '' : ' exited'}`;
            tab.dataset.selectSession = entry.info.id;
            tab.setAttribute('role', 'tab');
            tab.setAttribute('aria-selected', isActive ? 'true' : 'false');
            tab.title = `${idx + 1}: ${entry.info.command} (PID ${entry.info.pid}) — click to switch, double-click to rename, middle-click or × to close`;

            const num = document.createElement('span');
            num.className = 'pts-tab-index';
            num.textContent = `${idx + 1}:`;

            const dot = document.createElement('span');
            dot.className = `pts-tab-dot${entry.info.running ? '' : ' exited'}`;

            tab.appendChild(num);
            tab.appendChild(dot);

            if (this._renamingId === entry.info.id) {
                const input = document.createElement('input');
                input.type = 'text';
                input.className = 'pts-tab-rename-input';
                input.dataset.renameSession = entry.info.id;
                input.value = entry.info.title;
                tab.appendChild(input);
            } else {
                const label = document.createElement('span');
                label.className = 'pts-tab-label';
                label.textContent =
                    entry.info.profileKind === 'ai-agent' ? `${entry.info.title} [AI]` : entry.info.title;
                tab.appendChild(label);
            }

            const close = document.createElement('span');
            close.className = 'pts-tab-close';
            close.dataset.closeSession = entry.info.id;
            close.title = 'Close session';
            close.textContent = '×';

            tab.appendChild(close);
            tabsEl.appendChild(tab);
        });
    }

    private _updateStatusBar(): void {
        const active = this._activeId ? this._entries.get(this._activeId) : undefined;
        const dotEl = this._q<HTMLElement>('#status-dot');
        const stateEl = this._q<HTMLElement>('#status-state');
        const backendEl = this._q<HTMLElement>('#status-backend');
        const dimsEl = this._q<HTMLElement>('#status-dims');
        const cwdEl = this._q<HTMLElement>('#status-cwd');
        const countEl = this._q<HTMLElement>('#status-tab-count');

        const total = this._tabOrder.length;
        const activeIndex = this._activeId ? this._tabOrder.indexOf(this._activeId) + 1 : 0;
        if (countEl) {
            countEl.textContent = `${activeIndex}/${total}`;
        }

        if (!active) {
            if (dotEl) dotEl.className = 'pts-status-dot';
            if (stateEl) stateEl.textContent = 'Idle';
            if (backendEl) backendEl.textContent = 'ConPTY';
            if (dimsEl) dimsEl.textContent = '--';
            if (cwdEl) cwdEl.textContent = '';
            return;
        }

        const { info } = active;
        if (dotEl) {
            dotEl.className = `pts-status-dot ${info.running ? 'running' : 'exited'}`;
        }
        if (stateEl) {
            stateEl.textContent = info.running ? `PID ${info.pid}` : `Exited (${info.exitCode ?? 0})`;
        }
        if (backendEl) {
            backendEl.textContent = info.backend;
        }
        if (dimsEl) {
            dimsEl.textContent = `${active.term.cols}x${active.term.rows}`;
        }
        if (cwdEl) {
            cwdEl.textContent = info.cwd;
            cwdEl.title = info.cwd;
        }
    }

    private _setStatusText(text: string, mode: 'running' | 'exited' | 'idle'): void {
        const dotEl = this._q<HTMLElement>('#status-dot');
        const stateEl = this._q<HTMLElement>('#status-state');
        if (dotEl) {
            dotEl.className = `pts-status-dot${mode === 'idle' ? '' : ` ${mode}`}`;
        }
        if (stateEl) {
            stateEl.textContent = text;
        }
    }

    private _flashStatus(msg: string): void {
        const stateEl = this._q<HTMLElement>('#status-state');
        if (!stateEl) {
            return;
        }
        stateEl.textContent = msg;
        if (this._flashTimer) {
            clearTimeout(this._flashTimer);
        }
        this._flashTimer = setTimeout(() => {
            this._flashTimer = null;
            if (!this._disposed) {
                this._updateStatusBar();
            }
        }, 1600);
    }

    private _activateTerminalLink(entry: MountedTerminalEntry, ev: MouseEvent | undefined, rawTarget: string): void {
        if (!rawTarget) {
            return;
        }
        if (ev && typeof ev.button === 'number' && ev.button !== 0) {
            return;
        }
        if (ev && this._lastMouseDownPos && this._lastMouseDownPos.button === 0) {
            const dist = Math.hypot(ev.clientX - this._lastMouseDownPos.x, ev.clientY - this._lastMouseDownPos.y);
            if (dist > 5) {
                return;
            }
        }
        void this._openTerminalTarget(rawTarget, entry.info.cwd);
    }

    private async _openTerminalTarget(rawTarget: string, explicitCwd?: string): Promise<void> {
        const active = this._activeId ? this._entries.get(this._activeId) : undefined;
        const cwd = explicitCwd || active?.info.cwd;
        const trimmed = String(rawTarget || '').trim();
        if (!trimmed) {
            return;
        }
        try {
            const res = await requestOpenLink(trimmed, cwd);
            if (res.ok) {
                this._flashStatus(`Opened ${extractDisplayName(res.resolvedTarget)}`);
            } else {
                this._flashStatus(res.error || `Cannot open ${extractDisplayName(trimmed)}`);
            }
        } catch (err: any) {
            this._flashStatus(`Open failed: ${err?.message || err}`);
        }
    }

    private async _revealTerminalTarget(rawTarget: string, explicitCwd?: string): Promise<void> {
        const active = this._activeId ? this._entries.get(this._activeId) : undefined;
        const cwd = explicitCwd || active?.info.cwd;
        try {
            const res = await requestRevealLink(rawTarget, cwd);
            if (res.ok) {
                this._flashStatus(`Revealed ${extractDisplayName(res.resolvedTarget)}`);
            } else {
                this._flashStatus(res.error || `Not found: ${extractDisplayName(rawTarget)}`);
            }
        } catch (err: any) {
            this._flashStatus(`Reveal failed: ${err?.message || err}`);
        }
    }

    private _showLinkHover(target: string, displayName: string): void {
        this._hoveredLink = { target, displayName };
        const pill = this._q<HTMLElement>('#pts-link-hover-pill');
        if (!pill) {
            return;
        }
        const parsed = parseRawLinkInput(target);
        const displayPath = parsed.localCandidate || parsed.cleanTarget;
        pill.textContent = `Click to open: ${displayName} — ${displayPath}`;
        pill.title = displayPath;
        pill.classList.remove('hidden');
    }

    private _hideLinkHover(): void {
        this._hoveredLink = null;
        this._q('#pts-link-hover-pill')?.classList.add('hidden');
    }

    private _scheduleLinksUiUpdate(): void {
        if (this._linksRefreshTimer) {
            return;
        }
        this._linksRefreshTimer = setTimeout(() => {
            this._linksRefreshTimer = null;
            if (this._disposed) {
                return;
            }
            this._updateLinksButtonBadge();
            const menu = this._q<HTMLElement>('#pts-links-menu');
            if (menu && !menu.classList.contains('hidden')) {
                this._renderLinksMenu();
            }
        }, 120);
    }

    private _updateLinksButtonBadge(): void {
        const btn = this._q<HTMLElement>('#btn-links-menu');
        if (!btn) {
            return;
        }
        const active = this._activeId ? this._entries.get(this._activeId) : undefined;
        const count = active ? active.linkCollector.getRecentLinks().length : 0;
        btn.textContent = `Files (${count}) ▾`;
        btn.classList.toggle('has-links', count > 0);
    }

    private _toggleLinksMenu(): void {
        const menu = this._q<HTMLElement>('#pts-links-menu');
        if (!menu) {
            return;
        }
        const willOpen = menu.classList.contains('hidden');
        if (willOpen) {
            this._renderLinksMenu();
        }
        menu.classList.toggle('hidden', !willOpen);
        if (willOpen) {
            requestAnimationFrame(() => {
                if (!this._disposed) {
                    this._q<HTMLInputElement>('#pts-links-manual-input')?.focus();
                }
            });
        }
    }

    private _closeLinksMenu(): void {
        this._q('#pts-links-menu')?.classList.add('hidden');
    }

    private _renderLinksMenu(): void {
        const menu = this._q<HTMLElement>('#pts-links-menu');
        if (!menu) {
            return;
        }
        menu.innerHTML = '';

        const active = this._activeId ? this._entries.get(this._activeId) : undefined;
        const selectedRaw = active?.term?.hasSelection() ? active.term.getSelection().trim() : '';

        const manualRow = document.createElement('div');
        manualRow.className = 'pts-links-manual-row';
        const input = document.createElement('input');
        input.id = 'pts-links-manual-input';
        input.className = 'pts-links-manual-input';
        input.type = 'text';
        input.placeholder = 'Paste file path or file:/// URI & Enter...';
        if (selectedRaw && selectedRaw.length < 260 && !selectedRaw.includes('\n')) {
            input.value = selectedRaw;
        }
        const openManualBtn = document.createElement('button');
        openManualBtn.id = 'pts-links-manual-btn';
        openManualBtn.type = 'button';
        openManualBtn.className = 'pts-btn compact primary';
        openManualBtn.textContent = 'Open';
        manualRow.appendChild(input);
        manualRow.appendChild(openManualBtn);
        menu.appendChild(manualRow);

        const links: RecentTerminalLink[] = active ? active.linkCollector.getRecentLinks() : [];
        if (links.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'pts-links-empty';
            empty.textContent = 'No file paths or links captured in this session yet.';
            menu.appendChild(empty);
            return;
        }

        // Prioritize Markdown artifacts & local files slightly while preserving recency within groups
        const ordered = links.slice().sort((a, b) => {
            const score = (k: RecentTerminalLink['kind']) => (k === 'markdown' ? 0 : k === 'url' ? 2 : 1);
            const diff = score(a.kind) - score(b.kind);
            return diff !== 0 ? diff : b.timestamp - a.timestamp;
        });

        const head = document.createElement('div');
        head.className = 'pts-menu-section';
        head.textContent = `Recent Files & Links (${ordered.length})`;
        menu.appendChild(head);

        for (const item of ordered) {
            const row = document.createElement('div');
            row.className = 'pts-link-row';

            const openBtn = document.createElement('button');
            openBtn.type = 'button';
            openBtn.className = 'pts-link-open-btn';
            openBtn.dataset.openLinkTarget = item.target;
            openBtn.title = `Click to open: ${item.target}`;

            const badge = document.createElement('span');
            badge.className = `pts-link-badge ${item.kind}`;
            badge.textContent =
                item.kind === 'markdown'
                    ? 'MD'
                    : item.kind === 'url'
                      ? 'URL'
                      : item.kind === 'folder'
                        ? 'DIR'
                        : 'FILE';

            const main = document.createElement('div');
            main.className = 'pts-link-row-main';
            const title = document.createElement('span');
            title.className = 'pts-link-row-title';
            title.textContent = item.rawLabel && item.rawLabel !== item.displayName
                ? `${item.rawLabel} (${item.displayName})`
                : item.displayName;
            const sub = document.createElement('span');
            sub.className = 'pts-link-row-path';
            sub.textContent = item.target;
            main.appendChild(title);
            main.appendChild(sub);

            openBtn.appendChild(badge);
            openBtn.appendChild(main);
            row.appendChild(openBtn);

            if (item.kind !== 'url') {
                const revealBtn = document.createElement('button');
                revealBtn.type = 'button';
                revealBtn.className = 'pts-btn compact';
                revealBtn.dataset.revealLinkTarget = item.target;
                revealBtn.title = 'Reveal in Explorer';
                revealBtn.textContent = 'Dir';
                row.appendChild(revealBtn);
            }

            menu.appendChild(row);
        }
    }

    private _showContextMenu(entry: MountedTerminalEntry, ev: MouseEvent): void {
        const menu = this._q<HTMLElement>('#pts-context-menu');
        const stage = this._q<HTMLElement>('.pts-term-stage');
        if (!menu || !stage) {
            return;
        }
        this._closeLinksMenu();
        this._closeActionMenu();
        this._closeCreateMenu();
        menu.innerHTML = '';

        const selection = entry.term.hasSelection() ? entry.term.getSelection().trim() : '';
        const hovered = this._hoveredLink;
        const resolvedCandidate = hovered
            ? hovered.target
            : selection && selection.length < 400 && !selection.includes('\r\n\r\n')
              ? selection.replace(/\r?\n/g, '').trim()
              : '';
        const candidateLabel = hovered
            ? hovered.displayName
            : resolvedCandidate
              ? extractDisplayName(resolvedCandidate)
              : '';

        const addItem = (label: string, action: string, targetVal?: string) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'pts-context-item';
            btn.dataset.ctxAction = action;
            if (targetVal) {
                btn.dataset.ctxTarget = targetVal;
            }
            btn.textContent = label;
            menu.appendChild(btn);
        };
        const addSep = () => {
            const sep = document.createElement('div');
            sep.className = 'pts-context-sep';
            menu.appendChild(sep);
        };

        if (resolvedCandidate) {
            const shortLabel = candidateLabel.length > 34 ? `${candidateLabel.slice(0, 31)}...` : candidateLabel;
            addItem(`Open "${shortLabel}"`, 'open-link', resolvedCandidate);
            if (!/^https?:\/\//i.test(resolvedCandidate)) {
                addItem('Reveal in Explorer', 'reveal-link', resolvedCandidate);
            }
            addItem('Copy Path / Link', 'copy-text', resolvedCandidate);
            addSep();
        }

        if (entry.term.hasSelection()) {
            addItem('Copy Selection', 'copy-selection');
        }
        addItem('Paste', 'paste');

        const linkCount = entry.linkCollector.getRecentLinks().length;
        if (linkCount > 0) {
            addSep();
            addItem(`Open Recent Files (${linkCount})...`, 'open-files-menu');
        }

        menu.classList.remove('hidden');
        const stageRect = stage.getBoundingClientRect();
        const relX = ev.clientX - stageRect.left;
        const relY = ev.clientY - stageRect.top;
        menu.style.left = `${Math.max(4, Math.min(stageRect.width - 210, relX))}px`;
        menu.style.top = `${Math.max(4, Math.min(stageRect.height - 160, relY))}px`;
    }

    private _closeContextMenu(): void {
        this._q('#pts-context-menu')?.classList.add('hidden');
    }

    private _handleContextAction(action: string, targetVal: string): void {
        const entry = this._activeId ? this._entries.get(this._activeId) : undefined;
        switch (action) {
            case 'open-link':
                if (targetVal) {
                    void this._openTerminalTarget(targetVal, entry?.info.cwd);
                }
                break;
            case 'reveal-link':
                if (targetVal) {
                    void this._revealTerminalTarget(targetVal, entry?.info.cwd);
                }
                break;
            case 'copy-text':
                if (targetVal && writeClipboardText(targetVal)) {
                    this._flashStatus('Copied link');
                }
                break;
            case 'copy-selection':
                this._copyEntrySelection(entry);
                break;
            case 'paste':
                this._pasteToEntry(entry);
                break;
            case 'open-files-menu':
                this._toggleLinksMenu();
                return;
            default:
                break;
        }
        entry?.term.focus();
    }
}
