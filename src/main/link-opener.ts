import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { parseRawLinkInput } from '../core/link-detector';

export interface ShellAdapterLike {
    openExternal?: (url: string) => Promise<void> | void;
    openPath?: (fullPath: string) => Promise<string> | string;
    openItem?: (fullPath: string) => boolean;
    showItemInFolder?: (fullPath: string) => void;
}

export interface OpenLinkRequest {
    target: string;
    cwd?: string;
    reveal?: boolean;
}

export interface OpenLinkResult {
    ok: boolean;
    kind: 'url' | 'file' | 'folder' | 'not-found' | 'error';
    resolvedTarget: string;
    line?: number;
    col?: number;
    error?: string;
}

export interface ResolvedLocalTarget {
    fullPath: string;
    isDirectory: boolean;
    line?: number;
    col?: number;
}

function getDefaultShellAdapter(): ShellAdapterLike {
    try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { shell } = require('electron');
        return shell || {};
    } catch {
        return {};
    }
}

function expandEnvAndHome(input: string): string {
    let out = String(input || '').trim();
    if (!out) {
        return out;
    }

    // Expand Windows %ENV_VAR% placeholders
    out = out.replace(/%([A-Za-z_][A-Za-z0-9_]*)%/g, (full, name) => {
        const val = process.env[name];
        return typeof val === 'string' && val.length > 0 ? val : full;
    });

    // Expand leading ~/ or ~\
    if (out === '~' || out.startsWith('~/') || out.startsWith('~\\')) {
        out = path.join(os.homedir(), out.slice(out === '~' ? 1 : 2));
    }

    return out;
}

function safeStatExists(candidate: string): { fullPath: string; isDirectory: boolean } | null {
    if (!candidate) {
        return null;
    }
    try {
        if (!fs.existsSync(candidate)) {
            return null;
        }
        const resolved = path.resolve(candidate);
        const st = fs.statSync(resolved);
        return { fullPath: resolved, isDirectory: st.isDirectory() };
    } catch {
        return null;
    }
}

function discoverRecentArtifactDirs(maxDirs = 12): string[] {
    const roots: string[] = [];
    const home = os.homedir();
    const candidates = [
        path.join(home, '.gemini', 'antigravity-cli', 'brain'),
        path.join(home, '.gemini', 'antigravity', 'brain'),
    ];

    const subdirs: Array<{ dir: string; mtimeMs: number }> = [];
    for (const brainDir of candidates) {
        try {
            if (!fs.existsSync(brainDir)) continue;
            const entries = fs.readdirSync(brainDir, { withFileTypes: true });
            for (const ent of entries) {
                if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
                const full = path.join(brainDir, ent.name);
                try {
                    const st = fs.statSync(full);
                    subdirs.push({ dir: full, mtimeMs: st.mtimeMs });
                } catch {
                    // Ignore unreadable folders.
                }
            }
        } catch {
            // Ignore inaccessible brain root.
        }
    }

    subdirs.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (let i = 0; i < Math.min(maxDirs, subdirs.length); i++) {
        roots.push(subdirs[i].dir);
    }
    return roots;
}

function discoverGlobalConfigRoots(): string[] {
    const roots: string[] = [];
    const geminiDir = path.join(os.homedir(), '.gemini');
    try {
        if (fs.existsSync(geminiDir)) {
            roots.push(geminiDir);
            const resolvedGemini = fs.realpathSync(geminiDir);
            if (resolvedGemini && !roots.includes(resolvedGemini)) {
                roots.push(resolvedGemini);
            }
            const geminiParent = path.dirname(resolvedGemini);
            if (geminiParent && fs.existsSync(geminiParent) && !roots.includes(geminiParent)) {
                roots.push(geminiParent);
            }
        }
    } catch {
        // Ignore inaccessible global config roots.
    }
    return roots;
}

/**
 * Resolves a local file:// URI, absolute path, relative path, or standalone artifact filename to an existing disk path.
 */
export function resolveLocalTarget(
    raw: string,
    opts?: { cwd?: string; projectRoot?: string; extraSearchRoots?: string[] }
): ResolvedLocalTarget | null {
    const parsed = parseRawLinkInput(raw);
    if (parsed.isHttpUrl || !parsed.localCandidate) {
        return null;
    }

    const candidate = expandEnvAndHome(parsed.localCandidate);
    if (!candidate) {
        return null;
    }

    // 1. Direct absolute / UNC path check
    if (path.isAbsolute(candidate) || candidate.startsWith('\\\\')) {
        const hit = safeStatExists(candidate);
        if (hit) {
            return { ...hit, line: parsed.line, col: parsed.col };
        }

        // Progressive right-trim on spaces in case unquoted text captured extra words after path
        let probe = candidate;
        for (let i = 0; i < 6; i++) {
            const sp = probe.lastIndexOf(' ');
            if (sp <= 3) break;
            probe = probe.slice(0, sp).replace(/[.,;!?`'">]+$/, '');
            const trimmedHit = safeStatExists(probe);
            if (trimmedHit) {
                return { ...trimmedHit, line: parsed.line, col: parsed.col };
            }
        }
        return null;
    }

    // 2. Relative path or bare filename resolution against session cwd, project root, brain artifacts, and ~/.gemini
    const searchRoots: string[] = [];
    const pushRoot = (dir?: string) => {
        if (dir && fs.existsSync(dir) && !searchRoots.includes(dir)) {
            searchRoots.push(dir);
        }
    };
    pushRoot(opts?.cwd);
    pushRoot(opts?.projectRoot);
    if (opts?.extraSearchRoots) {
        for (const r of opts.extraSearchRoots) {
            pushRoot(r);
        }
    }

    const isBareFilename = !candidate.includes('/') && !candidate.includes('\\');
    if (isBareFilename) {
        for (const artifactDir of discoverRecentArtifactDirs()) {
            pushRoot(artifactDir);
        }
        for (const cfgRoot of discoverGlobalConfigRoots()) {
            pushRoot(cfgRoot);
        }
    }

    for (const root of searchRoots) {
        const joined = path.resolve(root, candidate);
        const hit = safeStatExists(joined);
        if (hit) {
            return { ...hit, line: parsed.line, col: parsed.col };
        }
    }

    return null;
}

function launchViaWinCmdStart(filePath: string): void {
    const child = spawn('cmd.exe', ['/d', '/s', '/c', 'start', '""', filePath], {
        detached: true,
        windowsHide: true,
        stdio: 'ignore',
    });
    child.unref();
}

/**
 * Opens an external http(s) URL or local file/folder in the user's configured Windows/OS handler.
 */
export async function openResolvedTarget(
    raw: string,
    opts?: {
        cwd?: string;
        projectRoot?: string;
        reveal?: boolean;
        extraSearchRoots?: string[];
        shellAdapter?: ShellAdapterLike;
    }
): Promise<OpenLinkResult> {
    const parsed = parseRawLinkInput(raw);
    const shell = opts?.shellAdapter || getDefaultShellAdapter();

    if (parsed.isHttpUrl) {
        try {
            if (typeof shell.openExternal === 'function') {
                await shell.openExternal(parsed.cleanTarget);
                return { ok: true, kind: 'url', resolvedTarget: parsed.cleanTarget };
            }
            return {
                ok: false,
                kind: 'error',
                resolvedTarget: parsed.cleanTarget,
                error: 'Electron shell.openExternal is unavailable',
            };
        } catch (err: any) {
            return {
                ok: false,
                kind: 'error',
                resolvedTarget: parsed.cleanTarget,
                error: err?.message || String(err),
            };
        }
    }

    const resolved = resolveLocalTarget(raw, {
        cwd: opts?.cwd,
        projectRoot: opts?.projectRoot,
        extraSearchRoots: opts?.extraSearchRoots,
    });

    if (!resolved) {
        return {
            ok: false,
            kind: 'not-found',
            resolvedTarget: parsed.localCandidate || parsed.cleanTarget || raw,
            error: `Path does not exist: ${parsed.localCandidate || parsed.cleanTarget || raw}`,
        };
    }

    if (opts?.reveal) {
        try {
            if (typeof shell.showItemInFolder === 'function') {
                shell.showItemInFolder(resolved.fullPath);
                return {
                    ok: true,
                    kind: resolved.isDirectory ? 'folder' : 'file',
                    resolvedTarget: resolved.fullPath,
                    line: resolved.line,
                    col: resolved.col,
                };
            }
            if (process.platform === 'win32') {
                const child = spawn('explorer.exe', [`/select,${resolved.fullPath}`], {
                    detached: true,
                    windowsHide: true,
                    stdio: 'ignore',
                });
                child.unref();
                return {
                    ok: true,
                    kind: resolved.isDirectory ? 'folder' : 'file',
                    resolvedTarget: resolved.fullPath,
                };
            }
        } catch (err: any) {
            return {
                ok: false,
                kind: 'error',
                resolvedTarget: resolved.fullPath,
                error: err?.message || String(err),
            };
        }
    }

    try {
        if (typeof shell.openPath === 'function') {
            const errMsg = await Promise.resolve(shell.openPath(resolved.fullPath));
            if (!errMsg) {
                return {
                    ok: true,
                    kind: resolved.isDirectory ? 'folder' : 'file',
                    resolvedTarget: resolved.fullPath,
                    line: resolved.line,
                    col: resolved.col,
                };
            }
            if (process.platform === 'win32') {
                launchViaWinCmdStart(resolved.fullPath);
                return {
                    ok: true,
                    kind: resolved.isDirectory ? 'folder' : 'file',
                    resolvedTarget: resolved.fullPath,
                    line: resolved.line,
                    col: resolved.col,
                };
            }
            return {
                ok: false,
                kind: 'error',
                resolvedTarget: resolved.fullPath,
                error: errMsg,
            };
        }

        if (typeof shell.openItem === 'function') {
            const launched = shell.openItem(resolved.fullPath);
            if (launched) {
                return {
                    ok: true,
                    kind: resolved.isDirectory ? 'folder' : 'file',
                    resolvedTarget: resolved.fullPath,
                    line: resolved.line,
                    col: resolved.col,
                };
            }
        }

        if (process.platform === 'win32') {
            launchViaWinCmdStart(resolved.fullPath);
            return {
                ok: true,
                kind: resolved.isDirectory ? 'folder' : 'file',
                resolvedTarget: resolved.fullPath,
                line: resolved.line,
                col: resolved.col,
            };
        }

        return {
            ok: false,
            kind: 'error',
            resolvedTarget: resolved.fullPath,
            error: 'No OS file opener available',
        };
    } catch (err: any) {
        return {
            ok: false,
            kind: 'error',
            resolvedTarget: resolved.fullPath,
            error: err?.message || String(err),
        };
    }
}
