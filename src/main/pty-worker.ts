// Out-of-process ConPTY worker spawned via system node.exe if Electron ABI rejects in-process node-pty.
import * as path from 'path';
import * as readline from 'readline';
import { disposePtyTerm } from './pty-cleanup';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const pty = require(path.resolve(__dirname, '..', '..', 'node_modules', 'node-pty'));

const terms = new Map<string, any>();

function emit(obj: any): void {
    try {
        process.stdout.write(JSON.stringify(obj) + '\n');
    } catch (_) {}
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on('line', (line: string) => {
    if (!line.trim()) return;
    let msg: any;
    try {
        msg = JSON.parse(line);
    } catch (_) {
        return;
    }

    const { type, id } = msg;
    if (type === 'create') {
        try {
            const term = pty.spawn(msg.file, msg.args || [], {
                name: 'xterm-256color',
                cols: msg.cols || 100,
                rows: msg.rows || 30,
                cwd: msg.cwd || process.cwd(),
                env: msg.env || process.env,
                useConpty: process.platform === 'win32',
            });
            terms.set(id, term);
            term.onData((data: string) => {
                emit({ type: 'data', id, data });
            });
            term.onExit(({ exitCode }: { exitCode: number }) => {
                terms.delete(id);
                emit({ type: 'exit', id, exitCode });
                // Dispose Windows ConPTY worker thread cleanly without spawning conpty_console_list_agent.js
                setTimeout(() => {
                    disposePtyTerm(term, false);
                }, 50);
            });
            emit({ type: 'created', id, pid: term.pid || 0 });
        } catch (err: any) {
            emit({ type: 'error', id, message: err?.message || String(err) });
        }
    } else if (type === 'write') {
        const term = terms.get(id);
        if (term) {
            try {
                term.write(msg.data || '');
            } catch (_) {}
        }
    } else if (type === 'resize') {
        const term = terms.get(id);
        if (term) {
            try {
                term.resize(Math.max(10, Number(msg.cols) || 80), Math.max(4, Number(msg.rows) || 24));
            } catch (_) {}
        }
    } else if (type === 'kill') {
        const term = terms.get(id);
        if (term) {
            terms.delete(id);
            disposePtyTerm(term, true);
        }
    }
});

rl.on('close', () => {
    for (const term of terms.values()) {
        disposePtyTerm(term, true);
    }
    terms.clear();
    process.exit(0);
});
