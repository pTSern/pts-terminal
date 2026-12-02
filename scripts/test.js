'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const rootDir = path.resolve(__dirname, '..');

function stripAnsi(text) {
    return String(text || '').replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
}

async function waitForOutputAndExit(manager, id, expectedToken, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
        let collected = '';
        let exited = false;
        let exitCode = null;
        let settled = false;

        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(new Error(
                `Timed out waiting for "${expectedToken}" on ${id}. Collected=${JSON.stringify(stripAnsi(collected))}`
            ));
        }, timeoutMs);

        const tryResolve = () => {
            const clean = stripAnsi(collected);
            if (!settled && clean.includes(expectedToken) && exited) {
                settled = true;
                cleanup();
                resolve({ collected: clean, exitCode });
            }
        };

        const onData = (ev) => {
            if (ev.id !== id) return;
            collected += ev.data;
            tryResolve();
        };

        const onExit = (ev) => {
            if (ev.id !== id) return;
            exited = true;
            exitCode = ev.exitCode;
            tryResolve();
        };

        const cleanup = () => {
            clearTimeout(timer);
            manager.removeListener('data', onData);
            manager.removeListener('exit', onExit);
        };

        manager.on('data', onData);
        manager.on('exit', onExit);
    });
}

async function waitForOutput(manager, id, expectedToken, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
        let collected = '';
        let settled = false;

        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            manager.removeListener('data', onData);
            reject(new Error(
                `Timed out waiting for live output "${expectedToken}" on ${id}. Collected=${JSON.stringify(stripAnsi(collected))}`
            ));
        }, timeoutMs);

        const onData = (ev) => {
            if (ev.id !== id) return;
            collected += ev.data;
            const clean = stripAnsi(collected);
            if (!settled && clean.includes(expectedToken)) {
                settled = true;
                clearTimeout(timer);
                manager.removeListener('data', onData);
                resolve(clean);
            }
        };

        manager.on('data', onData);
    });
}

async function runTests() {
    console.log('[test 1/6] Checking built pts-terminal exports, UI tabs & xterm vendor bundle ...');
    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf-8'));
    assert.strictEqual(pkg.name, 'pts-terminal');
    assert.strictEqual(pkg.panel?.icon, './static/icon.png');
    assert.strictEqual(pkg.panels?.default?.icon, './static/icon.png');
    assert.ok(fs.existsSync(path.join(rootDir, 'static', 'icon.png')), 'static/icon.png must exist');

    const mainMod = require(path.join(rootDir, 'dist', 'main.js'));
    assert.strictEqual(typeof mainMod.load, 'function');
    assert.strictEqual(typeof mainMod.unload, 'function');
    assert.strictEqual(typeof mainMod.methods.ptyCreate, 'function');
    assert.strictEqual(typeof mainMod.messages['pty-create'], 'function');

    for (const msgName of Object.keys(pkg.contributions.messages)) {
        for (const methodName of pkg.contributions.messages[msgName].methods) {
            assert.strictEqual(
                typeof mainMod.methods[methodName],
                'function',
                `Missing main.methods.${methodName} for message ${msgName}`
            );
        }
        assert.ok(mainMod.messages[msgName], `Missing 2.x main.messages['${msgName}']`);
    }

    const panel2x = require(path.join(rootDir, 'dist', 'panel', 'terminal-panel-2x.js'));
    const panel3x = require(path.join(rootDir, 'dist', 'panel', 'terminal-panel-3x.js'));
    assert.ok(panel2x.template.includes('id="panel-root"'));
    assert.ok(panel3x.template.includes('id="panel-root"'));
    assert.ok(panel2x.template.includes('id="btn-create-menu"'));
    assert.ok(panel2x.template.includes('data-view-tab="terminal"'));
    assert.ok(panel2x.template.includes('data-view-tab="setting"'));
    assert.ok(!panel2x.template.includes('pts-mode-badge'), 'WezTerm modal badge should be removed');
    assert.ok(panel2x.template.includes('pts-term-bottombar'));
    assert.ok(panel2x.template.includes('id="status-tab-count"'));
    assert.ok(panel3x.template.includes('data-action="prev-tab"'));
    assert.ok(panel3x.template.includes('data-action="next-tab"'));
    assert.ok(panel2x.template.includes('value="cocos"'));
    assert.ok(panel3x.template.includes('value="cocos"'));
    assert.ok(panel2x.style.includes('.xterm'));
    assert.ok(panel2x.style.includes('[data-theme="cocos"]') && panel2x.style.includes('#2b2b2b'));

    // Verify Cocos 2.4.x panelInfo discovery (pts-terminal.default when "panels" exists in package.json)
    assert.strictEqual(mainMod.messages['pts-terminal:open-panel'], undefined, 'No duplicate prefixed 2.x open-panel key');
    const panel3xSrc = fs.readFileSync(path.join(rootDir, 'dist', 'panel', 'terminal-panel-3x.js'), 'utf-8');
    assert.ok(panel3xSrc.includes('Panel?.extend') || panel3xSrc.includes('extend'), 'panel-3x must support 2.4.x extend fallback');
    assert.ok(panel3xSrc.includes('Panel?.define') || panel3xSrc.includes('define'), 'panel-3x must support 3.x define');

    const prevEditor = global.Editor;
    try {
        let openedId = '';
        global.Editor = {
            Ipc: {},
            Panel: {
                open(id) { openedId = id; },
            },
            Package: {
                panelInfo(id) {
                    return id === 'pts-terminal.default' ? { main: './dist/panel/terminal-panel-3x.js' } : null;
                },
            },
        };
        const openOk = await mainMod.openPanel();
        assert.strictEqual(openOk, true);
        assert.strictEqual(openedId, 'pts-terminal.default');
    } finally {
        global.Editor = prevEditor;
    }

    console.log('[test 2/6] Checking browser xterm bundle in DOM-safe CJS require ...');
    const prevSelf = globalThis.self;
    if (typeof globalThis.self === 'undefined') {
        globalThis.self = globalThis;
    }
    const xtermBundle = require(path.join(rootDir, 'dist', 'vendor', 'xterm-bundle.js'));
    if (prevSelf === undefined) {
        delete globalThis.self;
    }
    assert.strictEqual(typeof xtermBundle.Terminal, 'function');
    assert.strictEqual(typeof xtermBundle.FitAddon, 'function');
    assert.strictEqual(typeof xtermBundle.WebLinksAddon, 'function');

    console.log('[test 3/6] Checking default CMD profile, custom Shell/AI profiles & custom keybindings ...');
    const settingsMod = require(path.join(rootDir, 'dist', 'core', 'settings.js'));
    assert.strictEqual(settingsMod.DEFAULT_SETTINGS.defaultProfile, 'cmd');

    const sanitized = settingsMod.sanitizeSettings({
        fontSize: 99,
        theme: 'invalid',
        cursorStyle: 'bar',
        profiles: [
            ...settingsMod.DEFAULT_PROFILES,
            { id: 'git-bash', name: 'Git Bash', kind: 'shell', command: 'git-bash', args: '--login -i' },
            { id: 'claude', name: 'Claude Code', kind: 'ai-agent', command: 'claude', args: '--add-dir "{projectRoot}"' },
            { id: 'omp', name: 'OMP Agent', kind: 'ai-agent', command: 'omp', args: '' },
        ],
    });
    assert.strictEqual(sanitized.fontSize, 24);
    assert.strictEqual(sanitized.theme, 'catppuccin-mocha');
    assert.strictEqual(sanitized.cursorStyle, 'bar');
    assert.strictEqual(settingsMod.sanitizeSettings({ theme: 'cocos' }).theme, 'cocos');

    const cmdProfile = settingsMod.buildProfileCommand('cmd', sanitized, rootDir);
    assert.ok(cmdProfile.file && cmdProfile.kind === 'shell');
    const claudeProfile = settingsMod.buildProfileCommand('claude', sanitized, rootDir);
    assert.strictEqual(claudeProfile.file, 'claude');
    assert.strictEqual(claudeProfile.kind, 'ai-agent');
    assert.deepStrictEqual(claudeProfile.args, ['--add-dir', rootDir]);

    const keybindingsMod = require(path.join(rootDir, 'dist', 'core', 'keybindings.js'));
    assert.strictEqual(keybindingsMod.normalizeKeyChord('ctrl + shift + tab'), 'Ctrl+Shift+Tab');
    const customKb = keybindingsMod.sanitizeKeybindings({ nextTab: 'Ctrl+Alt+N', closeTab: '' });
    assert.strictEqual(customKb.nextTab, 'Ctrl+Alt+N');
    assert.strictEqual(customKb.closeTab, '');
    assert.strictEqual(
        keybindingsMod.matchKeybinding({ key: 'n', ctrlKey: true, altKey: true }, customKb),
        'nextTab'
    );
    assert.strictEqual(
        keybindingsMod.matchKeybinding({ key: ']', altKey: true }, keybindingsMod.DEFAULT_KEYBINDINGS),
        'nextTab'
    );
    assert.strictEqual(keybindingsMod.getRelativeTabId(['a', 'b', 'c'], 'c', 1), 'a');
    assert.strictEqual(keybindingsMod.getRelativeTabId(['a', 'b', 'c'], 'a', -1), 'c');

    const guardMod = require(path.join(rootDir, 'dist', 'main', 'keyboard-guard-2x.js'));
    guardMod.setTerminalFocus2x(true);
    assert.strictEqual(guardMod.shouldIntercept2xInput({ type: 'keyDown', key: 's', control: true }), true);
    assert.strictEqual(guardMod.shouldIntercept2xInput({ type: 'keyDown', key: 'F12' }), false);
    guardMod.setTerminalFocus2x(false);

    const { PtySessionManager } = require(path.join(rootDir, 'dist', 'main', 'pty-host.js'));
    const manager = new PtySessionManager();

    try {
        console.log('[test 4/6] Spawning real ConPTY (in-process node-pty) ...');
        const inProc = await manager.createSession(
            {
                profile: 'custom',
                command: 'node.exe',
                args: ['-e', "console.log('PTY_42_' + (40 + 2))"],
                cols: 90,
                rows: 24,
            },
            { ...settingsMod.DEFAULT_SETTINGS, preferWorkerBackend: false },
            rootDir
        );
        assert.strictEqual(inProc.backend, 'in-process');
        const resInProc = await waitForOutputAndExit(manager, inProc.id, 'PTY_42_42');
        assert.strictEqual(resInProc.exitCode, 0);

        console.log('[test 5/6] Spawning out-of-process node-worker ConPTY ...');
        const workerSess = await manager.createSession(
            {
                profile: 'custom',
                command: 'node.exe',
                args: ['-e', "console.log('WORKER_' + (30 + 3))"],
                cols: 90,
                rows: 24,
            },
            { ...settingsMod.DEFAULT_SETTINGS, preferWorkerBackend: true },
            rootDir
        );
        assert.strictEqual(workerSess.backend, 'node-worker');
        const resWorker = await waitForOutputAndExit(manager, workerSess.id, 'WORKER_33');
        assert.strictEqual(resWorker.exitCode, 0);

        console.log('[test 6/6] Testing interactive CMD default profile resize + write + kill + agy CLI probe ...');
        const interactive = await manager.createSession(
            { profile: 'cmd', cols: 80, rows: 24 },
            { ...settingsMod.DEFAULT_SETTINGS, preferWorkerBackend: false },
            rootDir
        );
        const outputPromise = waitForOutput(manager, interactive.id, 'CMD_PIPE_99', 10000);
        assert.strictEqual(manager.resize(interactive.id, 110, 32), true);
        assert.strictEqual(manager.write(interactive.id, 'echo CMD_PIPE_99\r\n'), true);
        await outputPromise;
        assert.strictEqual(manager.kill(interactive.id), true);

        const resolvedAgy = settingsMod.resolveAgyBinary('agy');
        if (fs.existsSync(resolvedAgy)) {
            const agyCheck = await manager.createSession(
                {
                    profile: 'custom',
                    command: resolvedAgy,
                    args: ['--version'],
                    cols: 100,
                    rows: 24,
                },
                { ...settingsMod.DEFAULT_SETTINGS, preferWorkerBackend: false },
                rootDir
            );
            const agyRes = await waitForOutputAndExit(manager, agyCheck.id, '.', 12000);
            console.log(`           agy --version output: ${agyRes.collected.trim().replace(/\r?\n/g, ' | ')}`);
        }

        console.log('[pts-terminal] All tests passed!');
    } finally {
        manager.disposeAll();
    }

    await new Promise((r) => setTimeout(r, 150));
    process.exit(0);
}

runTests().catch((err) => {
    console.error('[pts-terminal] Test failure:', err);
    process.exit(1);
});
