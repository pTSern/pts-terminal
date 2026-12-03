import { ChildProcess, spawn, spawnSync } from 'child_process';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as path from 'path';
import * as readline from 'readline';
import { buildProfileCommand } from '../core/settings';
import { disposePtyTerm } from './pty-cleanup';
import {
    CreatePtyRequest,
    PtyBackendKind,
    PtySessionInfo,
    PtySessionSnapshot,
    TerminalProfileKind,
    TerminalSettings,
} from '../core/types';

const MAX_RING_BUFFER_CHARS = 128 * 1024;

const WIN_OS_SYNTHESIZED_ENV_KEYS = new Set([
    'allusersprofile',
    'appdata',
    'commonprogramfiles',
    'commonprogramfiles(x86)',
    'commonprogramw6432',
    'computername',
    'comspec',
    'driverdata',
    'homedrive',
    'homepath',
    'localappdata',
    'logonserver',
    'number_of_processors',
    'onedrive',
    'onedriveconsumer',
    'os',
    'pathext',
    'processor_architecture',
    'processor_architew6432',
    'processor_identifier',
    'processor_level',
    'processor_revision',
    'programdata',
    'programfiles',
    'programfiles(x86)',
    'programw6432',
    'psmodulepath',
    'public',
    'sessionname',
    'ssh_auth_sock',
    'systemdrive',
    'systemroot',
    'temp',
    'tmp',
    'userdomain',
    'userdomain_roamingprofile',
    'username',
    'userprofile',
    'windir',
]);

export interface RegEnvEntry {
    name: string;
    type: string;
    value: string;
}

/**
 * Parses `reg.exe query <key>` stdout into structured environment entries.
 */
export function parseRegQueryOutput(stdout: string): RegEnvEntry[] {
    const entries: RegEnvEntry[] = [];
    for (const rawLine of String(stdout || '').split(/\r?\n/)) {
        const m = /^\s{4}(.+?)\s{4}(REG_(?:EXPAND_)?SZ)\s{4}(.*)$/i.exec(rawLine);
        if (!m) {
            continue;
        }
        const name = m[1].trim();
        if (!name) {
            continue;
        }
        entries.push({
            name,
            type: m[2].toUpperCase(),
            value: m[3] ?? '',
        });
    }
    return entries;
}

function queryWindowsRegistryEnvKey(regPath: string): RegEnvEntry[] | null {
    try {
        const res = spawnSync('reg.exe', ['query', regPath], {
            encoding: 'utf-8',
            stdio: ['ignore', 'pipe', 'ignore'],
            windowsHide: true,
            timeout: 3000,
        });
        if (res.status !== 0 || typeof res.stdout !== 'string') {
            return null;
        }
        return parseRegQueryOutput(res.stdout);
    } catch {
        return null;
    }
}

function setEnvCaseInsensitive(env: Record<string, string>, key: string, value: string): void {
    const lower = key.toLowerCase();
    for (const existing of Object.keys(env)) {
        if (existing.toLowerCase() === lower && existing !== key) {
            delete env[existing];
        }
    }
    env[key] = value;
}

function getEnvCaseInsensitive(env: Record<string, string>, key: string): string | undefined {
    const lower = key.toLowerCase();
    for (const [k, v] of Object.entries(env)) {
        if (k.toLowerCase() === lower) {
            return v;
        }
    }
    return undefined;
}

function deleteEnvCaseInsensitive(env: Record<string, string>, key: string): void {
    const lower = key.toLowerCase();
    for (const existing of Object.keys(env)) {
        if (existing.toLowerCase() === lower) {
            delete env[existing];
        }
    }
}

function expandWindowsEnvVars(input: string, env: Record<string, string>): string {
    return String(input || '').replace(/%([^%\r\n]+)%/g, (full, name) => {
        const val = getEnvCaseInsensitive(env, name);
        return typeof val === 'string' ? val : full;
    });
}

export interface BuildFreshPtyEnvOptions {
    platform?: NodeJS.Platform;
    baseEnv?: NodeJS.ProcessEnv;
    stripXdgEnv?: boolean;
    queryRegistry?: (regPath: string) => RegEnvEntry[] | null;
}

/**
 * Constructs a clean PTY environment matching a fresh OS terminal.
 * On Windows, reads live HKLM + HKCU Registry environment blocks instead of inheriting stale
 * user/proxy variables (e.g. removed ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN) frozen inside
 * Cocos Dashboard / Electron's `process.env`.
 */
export function buildFreshPtyEnv(options?: BuildFreshPtyEnvOptions): Record<string, string> {
    const platform = options?.platform || process.platform;
    const baseEnv = options?.baseEnv || process.env;
    const env: Record<string, string> = {};

    if (platform === 'win32') {
        const queryReg = options?.queryRegistry || queryWindowsRegistryEnvKey;
        const hklm = queryReg('HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment');
        const hkcu = queryReg('HKCU\\Environment');

        if (hklm || hkcu) {
            // 1. Seed OS-synthesized runtime variables only (drops stale user vars & Electron leaks).
            for (const [k, v] of Object.entries(baseEnv)) {
                if (typeof v === 'string' && WIN_OS_SYNTHESIZED_ENV_KEYS.has(k.toLowerCase())) {
                    setEnvCaseInsensitive(env, k, v);
                }
            }

            let hklmPath = '';
            let hkcuPath = '';
            const expandKeys = new Set<string>();

            // 2. Apply live Machine (HKLM) environment.
            for (const entry of hklm || []) {
                if (entry.name.toLowerCase() === 'path') {
                    hklmPath = entry.value;
                    continue;
                }
                setEnvCaseInsensitive(env, entry.name, entry.value);
                if (entry.type === 'REG_EXPAND_SZ') {
                    expandKeys.add(entry.name);
                }
            }

            // 3. Apply live User (HKCU) environment (overrides HKLM, merges PATH like Explorer).
            for (const entry of hkcu || []) {
                if (entry.name.toLowerCase() === 'path') {
                    hkcuPath = entry.value;
                    continue;
                }
                setEnvCaseInsensitive(env, entry.name, entry.value);
                if (entry.type === 'REG_EXPAND_SZ') {
                    expandKeys.add(entry.name);
                }
            }

            // 4. Expand %VAR% references (2 passes handle nested references like %USERPROFILE%).
            for (let pass = 0; pass < 2; pass++) {
                for (const key of expandKeys) {
                    const cur = getEnvCaseInsensitive(env, key);
                    if (typeof cur === 'string') {
                        setEnvCaseInsensitive(env, key, expandWindowsEnvVars(cur, env));
                    }
                }
            }

            const combinedPathParts = [
                hklmPath ? expandWindowsEnvVars(hklmPath, env) : '',
                hkcuPath ? expandWindowsEnvVars(hkcuPath, env) : '',
            ].filter(Boolean);
            const fallbackPath = getEnvCaseInsensitive(baseEnv as Record<string, string>, 'Path') || '';
            const finalPath = combinedPathParts.length > 0 ? combinedPathParts.join(';') : fallbackPath;
            if (finalPath) {
                setEnvCaseInsensitive(env, 'Path', finalPath);
            }
        } else {
            for (const [k, v] of Object.entries(baseEnv)) {
                if (typeof v === 'string') env[k] = v;
            }
        }
    } else {
        for (const [k, v] of Object.entries(baseEnv)) {
            if (typeof v === 'string') env[k] = v;
        }
    }

    setEnvCaseInsensitive(env, 'TERM', 'xterm-256color');
    setEnvCaseInsensitive(env, 'COLORTERM', 'truecolor');
    if (options?.stripXdgEnv) {
        deleteEnvCaseInsensitive(env, 'XDG_DATA_HOME');
        deleteEnvCaseInsensitive(env, 'XDG_CACHE_HOME');
        deleteEnvCaseInsensitive(env, 'XDG_STATE_HOME');
        deleteEnvCaseInsensitive(env, 'XDG_CONFIG_HOME');
    }
    return env;
}

interface ManagedSession {
    info: PtySessionInfo;
    buffer: string;
    write: (data: string) => void;
    resize: (cols: number, rows: number) => void;
    kill: () => void;
}

export function findNodeExecutable(): string {
    const candidates =
        process.platform === 'win32'
            ? ['C:\\Program Files\\nodejs\\node.exe', 'node.exe', 'node']
            : ['node', '/usr/local/bin/node', '/usr/bin/node'];
    for (const cmd of candidates) {
        try {
            if (path.isAbsolute(cmd) && !fs.existsSync(cmd)) continue;
            const res = spawnSync(cmd, ['--version'], { stdio: 'pipe', windowsHide: true });
            if (res.status === 0) return cmd;
        } catch (_) {}
    }
    return 'node';
}

function tryLoadInProcessPty(): any | null {
    try {
        const modPath = path.resolve(__dirname, '..', '..', 'node_modules', 'node-pty');
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const pty = require(modPath);
        if (pty && typeof pty.spawn === 'function') return pty;
    } catch (_) {}
    try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const pty = require('node-pty');
        if (pty && typeof pty.spawn === 'function') return pty;
    } catch (_) {}
    return null;
}

export class PtySessionManager extends EventEmitter {
    private _sessions = new Map<string, ManagedSession>();
    private _nextSeq = 1;
    private _workerProc: ChildProcess | null = null;
    private _pendingWorkerCreates = new Map<string, { resolve: (pid: number) => void; reject: (err: Error) => void }>();

    public listSessions(): PtySessionInfo[] {
        return Array.from(this._sessions.values()).map((s) => ({ ...s.info }));
    }

    public getSnapshot(id: string): PtySessionSnapshot | null {
        const s = this._sessions.get(id);
        if (!s) return null;
        return { session: { ...s.info }, buffer: s.buffer };
    }

    public async createSession(
        req: CreatePtyRequest,
        settings: TerminalSettings,
        projectRoot: string
    ): Promise<PtySessionInfo> {
        const profile = req.profile || settings.defaultProfile || 'cmd';
        const resolved = req.command
            ? {
                  file: req.command,
                  args: req.args || [],
                  title: req.title || path.basename(req.command),
                  kind: 'shell' as TerminalProfileKind,
                  cwd: undefined as string | undefined,
              }
            : buildProfileCommand(profile, settings, projectRoot);

        const seq = this._nextSeq++;
        const id = `pty-${seq}-${Date.now().toString(36)}`;
        const title = req.title || `${resolved.title} #${seq}`;
        const cols = Math.max(20, Math.min(400, Number(req.cols) || 100));
        const rows = Math.max(6, Math.min(200, Number(req.rows) || 30));
        const candidateCwd = req.cwd || resolved.cwd;
        const cwd = candidateCwd && fs.existsSync(candidateCwd) ? candidateCwd : projectRoot || process.cwd();

        const env = buildFreshPtyEnv({
            stripXdgEnv: settings.stripXdgEnv,
        });

        const ptyMod = settings.preferWorkerBackend ? null : tryLoadInProcessPty();
        if (ptyMod) {
            try {
                return this._spawnInProcess(ptyMod, {
                    id,
                    title,
                    profile,
                    kind: resolved.kind,
                    file: resolved.file,
                    args: resolved.args,
                    cwd,
                    cols,
                    rows,
                    env,
                });
            } catch (err) {
                console.warn('[pts-terminal] In-process node-pty failed, falling back to node-worker:', err);
            }
        }

        return this._spawnViaWorker({
            id,
            title,
            profile,
            kind: resolved.kind,
            file: resolved.file,
            args: resolved.args,
            cwd,
            cols,
            rows,
            env,
        });
    }

    public write(id: string, data: string): boolean {
        const s = this._sessions.get(id);
        if (!s || !s.info.running) return false;
        s.write(data);
        return true;
    }

    public resize(id: string, cols: number, rows: number): boolean {
        const s = this._sessions.get(id);
        if (!s || !s.info.running) return false;
        const safeCols = Math.max(10, Math.min(400, Math.floor(cols || 80)));
        const safeRows = Math.max(4, Math.min(200, Math.floor(rows || 24)));
        s.info.cols = safeCols;
        s.info.rows = safeRows;
        s.resize(safeCols, safeRows);
        return true;
    }

    public kill(id: string): boolean {
        const s = this._sessions.get(id);
        if (!s) return false;
        if (s.info.running) {
            s.info.running = false;
            s.kill();
        }
        this._sessions.delete(id);
        return true;
    }

    public disposeAll(): void {
        for (const s of this._sessions.values()) {
            if (!s.info.running) continue;
            s.info.running = false;
            try {
                s.kill();
            } catch (_) {}
        }
        this._sessions.clear();
        if (this._workerProc && !this._workerProc.killed) {
            try {
                this._workerProc.kill();
            } catch (_) {}
        }
        this._workerProc = null;
    }

    private _appendOutput(id: string, data: string): void {
        const s = this._sessions.get(id);
        if (!s) return;
        s.buffer += data;
        if (s.buffer.length > MAX_RING_BUFFER_CHARS) {
            s.buffer = s.buffer.slice(s.buffer.length - MAX_RING_BUFFER_CHARS);
        }
        this.emit('data', { id, data });
    }

    private _markExit(id: string, exitCode: number): void {
        const s = this._sessions.get(id);
        if (s) {
            s.info.running = false;
            s.info.exitCode = exitCode;
        }
        this.emit('exit', { id, exitCode });
    }

    private _spawnInProcess(
        ptyMod: any,
        opts: {
            id: string;
            title: string;
            profile: string;
            kind: TerminalProfileKind;
            file: string;
            args: string[];
            cwd: string;
            cols: number;
            rows: number;
            env: Record<string, string>;
        }
    ): PtySessionInfo {
        const term = ptyMod.spawn(opts.file, opts.args, {
            name: 'xterm-256color',
            cols: opts.cols,
            rows: opts.rows,
            cwd: opts.cwd,
            env: opts.env,
            useConpty: process.platform === 'win32',
        });

        const info: PtySessionInfo = {
            id: opts.id,
            title: opts.title,
            profile: opts.profile,
            profileKind: opts.kind,
            command: `${opts.file} ${opts.args.join(' ')}`.trim(),
            cwd: opts.cwd,
            pid: term.pid || 0,
            cols: opts.cols,
            rows: opts.rows,
            running: true,
            backend: 'in-process' as PtyBackendKind,
        };

        const session: ManagedSession = {
            info,
            buffer: '',
            write: (data: string) => term.write(data),
            resize: (cols: number, rows: number) => {
                try {
                    term.resize(cols, rows);
                } catch (_) {}
            },
            kill: () => {
                disposePtyTerm(term, true);
            },
        };
        this._sessions.set(opts.id, session);

        term.onData((data: string) => {
            this._appendOutput(opts.id, data);
        });
        term.onExit(({ exitCode }: { exitCode: number }) => {
            this._markExit(opts.id, exitCode);
            // Release Windows ConPTY sockets & worker thread cleanly without spawning conpty_console_list_agent.js
            setTimeout(() => {
                disposePtyTerm(term, false);
            }, 50);
        });

        return { ...info };
    }

    private async _spawnViaWorker(opts: {
        id: string;
        title: string;
        profile: string;
        kind: TerminalProfileKind;
        file: string;
        args: string[];
        cwd: string;
        cols: number;
        rows: number;
        env: Record<string, string>;
    }): Promise<PtySessionInfo> {
        const worker = this._ensureWorker();

        const info: PtySessionInfo = {
            id: opts.id,
            title: opts.title,
            profile: opts.profile,
            profileKind: opts.kind,
            command: `${opts.file} ${opts.args.join(' ')}`.trim(),
            cwd: opts.cwd,
            pid: 0,
            cols: opts.cols,
            rows: opts.rows,
            running: true,
            backend: 'node-worker',
        };

        const session: ManagedSession = {
            info,
            buffer: '',
            write: (data: string) => this._sendWorker({ type: 'write', id: opts.id, data }),
            resize: (cols: number, rows: number) => this._sendWorker({ type: 'resize', id: opts.id, cols, rows }),
            kill: () => this._sendWorker({ type: 'kill', id: opts.id }),
        };
        this._sessions.set(opts.id, session);

        const pid = await new Promise<number>((resolve, reject) => {
            this._pendingWorkerCreates.set(opts.id, { resolve, reject });
            worker.stdin?.write(
                JSON.stringify({
                    type: 'create',
                    id: opts.id,
                    file: opts.file,
                    args: opts.args,
                    cwd: opts.cwd,
                    cols: opts.cols,
                    rows: opts.rows,
                    env: opts.env,
                }) + '\n'
            );
        });

        info.pid = pid;
        return { ...info };
    }

    private _ensureWorker(): ChildProcess {
        if (this._workerProc && !this._workerProc.killed) {
            return this._workerProc;
        }
        const workerScript = path.join(__dirname, 'pty-worker.js');
        const nodeExe = findNodeExecutable();
        const proc = spawn(nodeExe, [workerScript], {
            cwd: path.resolve(__dirname, '..', '..'),
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
        });
        this._workerProc = proc;

        if (proc.stdout) {
            const rl = readline.createInterface({ input: proc.stdout, crlfDelay: Infinity });
            rl.on('line', (line: string) => {
                if (!line.trim()) return;
                let msg: any;
                try {
                    msg = JSON.parse(line);
                } catch (_) {
                    return;
                }
                if (msg.type === 'created') {
                    const p = this._pendingWorkerCreates.get(msg.id);
                    if (p) {
                        this._pendingWorkerCreates.delete(msg.id);
                        p.resolve(msg.pid || 0);
                    }
                } else if (msg.type === 'error') {
                    const p = this._pendingWorkerCreates.get(msg.id);
                    if (p) {
                        this._pendingWorkerCreates.delete(msg.id);
                        p.reject(new Error(msg.message || 'PTY worker failed'));
                    }
                } else if (msg.type === 'data') {
                    this._appendOutput(msg.id, msg.data || '');
                } else if (msg.type === 'exit') {
                    this._markExit(msg.id, msg.exitCode ?? 0);
                }
            });
        }

        proc.on('exit', () => {
            if (this._workerProc === proc) {
                this._workerProc = null;
            }
            for (const [id, p] of this._pendingWorkerCreates.entries()) {
                p.reject(new Error('PTY worker exited unexpectedly'));
                this._pendingWorkerCreates.delete(id);
            }
            for (const [id, s] of this._sessions.entries()) {
                if (s.info.backend === 'node-worker' && s.info.running) {
                    this._markExit(id, 1);
                }
            }
        });

        return proc;
    }

    private _sendWorker(payload: any): void {
        if (!this._workerProc || this._workerProc.killed || !this._workerProc.stdin) return;
        try {
            this._workerProc.stdin.write(JSON.stringify(payload) + '\n');
        } catch (_) {}
    }
}
