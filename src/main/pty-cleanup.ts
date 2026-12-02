import { spawnSync } from 'child_process';

/**
 * Dispose a node-pty Terminal instance safely on Windows ConPTY and Electron.
 *
 * Avoids `node-pty`'s `WindowsPtyAgent.kill()`, which calls `child_process.fork`
 * (`conpty_console_list_agent.js`) using `process.execPath` — inside Electron/Cocos
 * that can fail with `AttachConsole failed` or launch a stray Editor process — and
 * explicitly disposes `_conoutSocketWorker` so Worker threads never linger after exit.
 */
export function disposePtyTerm(term: any, killProcessTree: boolean): void {
    if (!term) {
        return;
    }

    const agent = term._agent;
    if (process.platform === 'win32' && agent?._useConpty) {
        if (killProcessTree && term.pid) {
            try {
                spawnSync('taskkill.exe', ['/PID', String(term.pid), '/T', '/F'], {
                    stdio: 'ignore',
                    windowsHide: true,
                    timeout: 2000,
                });
            } catch {
                try {
                    process.kill(term.pid);
                } catch {
                    // Process already exited.
                }
            }
        }
        try {
            agent._inSocket?.destroy?.();
        } catch {
            // Ignore socket teardown errors.
        }
        try {
            agent._outSocket?.destroy?.();
        } catch {
            // Ignore socket teardown errors.
        }
        try {
            agent._ptyNative?.kill?.(agent._pty, agent._useConptyDll);
        } catch {
            // Ignore if native handle already closed.
        }
        try {
            agent._conoutSocketWorker?.dispose?.();
        } catch {
            // Ignore if conout worker already disposed.
        }
        return;
    }

    if (killProcessTree) {
        try {
            term.kill();
        } catch {
            // Process already exited.
        }
    }
}
