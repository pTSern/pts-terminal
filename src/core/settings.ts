import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DEFAULT_KEYBINDINGS, sanitizeKeybindings } from './keybindings';
import { TerminalProfileConfig, TerminalProfileKind, TerminalSettings } from './types';

export const DEFAULT_PROFILES: TerminalProfileConfig[] = [
    {
        id: 'cmd',
        name: 'Command Prompt (CMD)',
        kind: 'shell',
        command: process.platform === 'win32' ? 'cmd.exe' : process.env.SHELL || '/bin/sh',
        args: '',
        builtIn: true,
    },
    {
        id: 'powershell',
        name: 'Windows PowerShell',
        kind: 'shell',
        command: process.platform === 'win32' ? 'powershell.exe' : process.env.SHELL || '/bin/bash',
        args: process.platform === 'win32' ? '-NoLogo' : '',
        builtIn: true,
    },
    {
        id: 'agy',
        name: 'Agy CLI',
        kind: 'ai-agent',
        command: 'agy',
        args: '',
        projectDirFlag: '--add-dir',
        builtIn: true,
    },
    {
        id: 'agy-continue',
        name: 'Agy Continue (-c)',
        kind: 'ai-agent',
        command: 'agy',
        args: '-c',
        projectDirFlag: '--add-dir',
        builtIn: true,
    },
];

export const PROFILE_TEMPLATES: Array<Omit<TerminalProfileConfig, 'id' | 'builtIn'> & { suggestedId: string }> = [
    {
        suggestedId: 'git-bash',
        name: 'Git Bash',
        kind: 'shell',
        command: 'git-bash',
        args: '--login -i',
    },
    {
        suggestedId: 'pwsh',
        name: 'PowerShell 7 (pwsh)',
        kind: 'shell',
        command: 'pwsh.exe',
        args: '-NoLogo',
    },
    {
        suggestedId: 'claude',
        name: 'Claude Code',
        kind: 'ai-agent',
        command: 'claude',
        args: '--add-dir "{projectRoot}"',
    },
    {
        suggestedId: 'omp',
        name: 'OMP Agent',
        kind: 'ai-agent',
        command: 'omp',
        args: '',
    },
    {
        suggestedId: 'codex',
        name: 'Codex CLI',
        kind: 'ai-agent',
        command: 'codex',
        args: '',
    },
];

export const DEFAULT_SETTINGS: TerminalSettings = {
    defaultProfile: 'cmd',
    profiles: DEFAULT_PROFILES.map((p) => ({ ...p })),
    keybindings: { ...DEFAULT_KEYBINDINGS },
    agyCommand: 'agy',
    agyArgs: '',
    customCommand: '',
    customArgs: '',
    autoStartOnOpen: true,
    stripXdgEnv: true,
    fontFamily: "'Hack Nerd Font', 'Hack', 'Cascadia Mono', Consolas, monospace",
    fontSize: 13,
    lineHeight: 1.25,
    scrollback: 5000,
    cursorStyle: 'block',
    cursorBlink: true,
    theme: 'catppuccin-mocha',
    preferWorkerBackend: false,
};

function sanitizeProfileId(rawId: string, fallbackIdx: number): string {
    const clean = String(rawId || '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '');
    return clean || `profile-${fallbackIdx + 1}`;
}

export function sanitizeProfiles(raw: unknown): TerminalProfileConfig[] {
    if (!Array.isArray(raw) || raw.length === 0) {
        return DEFAULT_PROFILES.map((p) => ({ ...p }));
    }

    const out: TerminalProfileConfig[] = [];
    const seen = new Set<string>();

    raw.forEach((item, idx) => {
        if (!item || typeof item !== 'object') return;
        const rec = item as any;
        const command = typeof rec.command === 'string' ? rec.command.trim() : '';
        if (!command) return;

        let id = sanitizeProfileId(rec.id || rec.name || '', idx);
        while (seen.has(id)) {
            id = `${id}-${idx + 1}`;
        }
        seen.add(id);

        const kind: TerminalProfileKind = rec.kind === 'ai-agent' ? 'ai-agent' : 'shell';
        out.push({
            id,
            name: typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : command,
            kind,
            command,
            args: typeof rec.args === 'string' ? rec.args.trim() : '',
            cwd: typeof rec.cwd === 'string' && rec.cwd.trim() ? rec.cwd.trim() : undefined,
            projectDirFlag:
                typeof rec.projectDirFlag === 'string' && rec.projectDirFlag.trim()
                    ? rec.projectDirFlag.trim()
                    : undefined,
            builtIn: Boolean(rec.builtIn),
        });
    });

    if (out.length === 0) {
        return DEFAULT_PROFILES.map((p) => ({ ...p }));
    }
    return out;
}

export function sanitizeSettings(raw: Partial<TerminalSettings> | null | undefined): TerminalSettings {
    const merged: TerminalSettings = {
        ...DEFAULT_SETTINGS,
        ...(raw || {}),
    };

    merged.profiles = sanitizeProfiles(raw?.profiles);

    // Upgrade legacy customCommand if profiles weren't customized yet
    if (
        (!raw?.profiles || !Array.isArray(raw.profiles)) &&
        typeof raw?.customCommand === 'string' &&
        raw.customCommand.trim()
    ) {
        merged.profiles.push({
            id: 'custom',
            name: 'Custom',
            kind: 'shell',
            command: raw.customCommand.trim(),
            args: typeof raw.customArgs === 'string' ? raw.customArgs.trim() : '',
        });
    }

    const profileIds = new Set(merged.profiles.map((p) => p.id));
    if (typeof merged.defaultProfile !== 'string' || !profileIds.has(merged.defaultProfile)) {
        merged.defaultProfile = profileIds.has('cmd') ? 'cmd' : merged.profiles[0].id;
    }

    merged.keybindings = sanitizeKeybindings(raw?.keybindings);

    if (
        merged.theme !== 'catppuccin-mocha' &&
        merged.theme !== 'catppuccin-macchiato' &&
        merged.theme !== 'cocos-dark' &&
        merged.theme !== 'cocos'
    ) {
        merged.theme = DEFAULT_SETTINGS.theme;
    }
    if (merged.cursorStyle !== 'block' && merged.cursorStyle !== 'underline' && merged.cursorStyle !== 'bar') {
        merged.cursorStyle = DEFAULT_SETTINGS.cursorStyle;
    }
    merged.fontSize = Math.max(10, Math.min(24, Number(merged.fontSize) || DEFAULT_SETTINGS.fontSize));
    merged.lineHeight = Math.max(1.0, Math.min(2.0, Number(merged.lineHeight) || DEFAULT_SETTINGS.lineHeight));
    merged.scrollback = Math.max(500, Math.min(50000, Number(merged.scrollback) || DEFAULT_SETTINGS.scrollback));
    merged.autoStartOnOpen = merged.autoStartOnOpen !== false;
    merged.stripXdgEnv = merged.stripXdgEnv !== false;
    merged.cursorBlink = merged.cursorBlink !== false;
    merged.preferWorkerBackend = Boolean(merged.preferWorkerBackend);
    merged.agyCommand = typeof merged.agyCommand === 'string' && merged.agyCommand.trim() ? merged.agyCommand.trim() : 'agy';
    merged.agyArgs = typeof merged.agyArgs === 'string' ? merged.agyArgs.trim() : '';
    merged.customCommand = typeof merged.customCommand === 'string' ? merged.customCommand.trim() : '';
    merged.customArgs = typeof merged.customArgs === 'string' ? merged.customArgs.trim() : '';
    merged.fontFamily =
        typeof merged.fontFamily === 'string' && merged.fontFamily.trim()
            ? merged.fontFamily.trim()
            : DEFAULT_SETTINGS.fontFamily;
    return merged;
}

export function getSettingsFilePath(projectRoot?: string): string {
    if (projectRoot && fs.existsSync(projectRoot)) {
        const settingsDir = path.join(projectRoot, 'settings');
        if (fs.existsSync(settingsDir)) {
            return path.join(settingsDir, 'pts-terminal.json');
        }
    }
    return path.join(os.homedir(), '.pts-terminal', 'settings.json');
}

function getLegacySettingsFilePath(projectRoot?: string): string | null {
    if (projectRoot && fs.existsSync(projectRoot)) {
        const settingsDir = path.join(projectRoot, 'settings');
        if (fs.existsSync(settingsDir)) {
            return path.join(settingsDir, 'pts-agy-terminal.json');
        }
    }
    return null;
}

export function loadSettingsFromDisk(projectRoot?: string): TerminalSettings {
    const file = getSettingsFilePath(projectRoot);
    try {
        if (fs.existsSync(file)) {
            return sanitizeSettings(JSON.parse(fs.readFileSync(file, 'utf-8')));
        }
        const legacy = getLegacySettingsFilePath(projectRoot);
        if (legacy && fs.existsSync(legacy)) {
            const legacyRaw = JSON.parse(fs.readFileSync(legacy, 'utf-8'));
            return sanitizeSettings({ ...legacyRaw, defaultProfile: 'cmd' });
        }
    } catch (_) {}
    return sanitizeSettings(DEFAULT_SETTINGS);
}

export function saveSettingsToDisk(partial: Partial<TerminalSettings>, projectRoot?: string): TerminalSettings {
    const current = loadSettingsFromDisk(projectRoot);
    const next = sanitizeSettings({ ...current, ...(partial || {}) });
    const file = getSettingsFilePath(projectRoot);
    try {
        const dir = path.dirname(file);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
        fs.writeFileSync(file, JSON.stringify(next, null, 2), 'utf-8');
    } catch (err) {
        console.warn('[pts-terminal] Failed to save settings:', err);
    }
    return next;
}

export function splitCommandArgs(raw: string): string[] {
    if (!raw || !raw.trim()) return [];
    const args: string[] = [];
    const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(raw)) !== null) {
        args.push(m[1] ?? m[2] ?? m[3]);
    }
    return args;
}

export function resolveAgyBinary(configured = 'agy'): string {
    const candidates: string[] = [];
    if (configured && configured.trim()) {
        candidates.push(configured.trim());
    }
    if (process.platform === 'win32') {
        const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
        candidates.push(path.join(localApp, 'agy', 'bin', 'agy.exe'), 'agy.exe');
    } else {
        candidates.push('agy', '/usr/local/bin/agy');
    }

    for (const cmd of candidates) {
        try {
            if (path.isAbsolute(cmd)) {
                if (fs.existsSync(cmd)) return cmd;
                continue;
            }
            const res = spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', [cmd], {
                stdio: 'pipe',
                windowsHide: true,
            });
            if (res.status === 0) {
                const line = res.stdout.toString('utf-8').split(/\r?\n/)[0]?.trim();
                if (line) return line;
            }
        } catch (_) {}
    }
    return configured || 'agy';
}

export function resolveProfileExecutable(command: string): string {
    const cmd = String(command || '').trim();
    if (!cmd) return process.platform === 'win32' ? 'cmd.exe' : process.env.SHELL || '/bin/sh';

    if (cmd === 'agy' || cmd === 'agy.exe') {
        return resolveAgyBinary(cmd);
    }
    if (cmd === 'git-bash') {
        if (process.platform === 'win32') {
            const candidates = [
                'C:\\Program Files\\Git\\bin\\bash.exe',
                'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
                path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Git', 'bin', 'bash.exe'),
                'bash.exe',
            ];
            for (const c of candidates) {
                if (c && path.isAbsolute(c) && fs.existsSync(c)) return c;
            }
            return 'bash.exe';
        }
        return process.env.SHELL || '/bin/bash';
    }
    return cmd;
}

export function buildProfileCommand(
    profileId: string,
    settings: TerminalSettings,
    projectRoot?: string
): { file: string; args: string[]; title: string; kind: TerminalProfileKind; cwd?: string } {
    const profiles = sanitizeProfiles(settings.profiles);
    const matched = profiles.find((p) => p.id === profileId) || profiles.find((p) => p.id === settings.defaultProfile) || profiles[0];

    const rootValue = projectRoot || process.cwd();
    const rawArgs = splitCommandArgs(matched.args).map((a) => a.replace(/\{projectRoot\}/gi, rootValue));
    const dirArgs =
        matched.projectDirFlag &&
        projectRoot &&
        fs.existsSync(projectRoot) &&
        !rawArgs.some((a) => a === matched.projectDirFlag)
            ? [matched.projectDirFlag, projectRoot]
            : [];

    const extraLegacyAgyArgs =
        (matched.id === 'agy' || matched.id === 'agy-continue') && settings.agyArgs
            ? splitCommandArgs(settings.agyArgs)
            : [];

    const effectiveCommand =
        (matched.id === 'agy' || matched.id === 'agy-continue') && settings.agyCommand
            ? resolveAgyBinary(settings.agyCommand)
            : resolveProfileExecutable(matched.command);

    const expandedCwd = matched.cwd ? matched.cwd.replace(/\{projectRoot\}/gi, rootValue) : undefined;

    return {
        file: effectiveCommand,
        args: [...rawArgs, ...dirArgs, ...extraLegacyAgyArgs],
        title: matched.name,
        kind: matched.kind,
        cwd: expandedCwd,
    };
}
