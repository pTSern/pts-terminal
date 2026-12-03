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
    if (pkg.panel) {
        assert.strictEqual(pkg.panel.icon, './static/icon.png');
    }
    if (pkg.panels) {
        assert.strictEqual(pkg.panels.default?.icon, './static/icon.png');
    }
    assert.ok(pkg.panel || pkg.panels, 'package.json must declare panel (2.x) or panels (3.x)');
    assert.ok(fs.existsSync(path.join(rootDir, 'static', 'icon.png')), 'static/icon.png must exist');

    const mainMod = require(path.join(rootDir, 'dist', 'main.js'));
    assert.strictEqual(typeof mainMod.load, 'function');
    assert.strictEqual(typeof mainMod.unload, 'function');
    assert.strictEqual(typeof mainMod.methods.ptyCreate, 'function');
    assert.strictEqual(typeof mainMod.messages['pty-create'], 'function');

    if (pkg.contributions?.messages) {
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
    assert.ok(panel2x.template.includes('id="btn-action-menu"'));
    assert.ok(panel2x.template.includes('id="pts-action-menu"'));
    assert.ok(panel2x.template.includes('id="btn-links-menu"'));
    assert.ok(panel2x.template.includes('id="pts-links-menu"'));
    assert.ok(panel2x.template.includes('id="pts-link-hover-pill"'));
    assert.ok(panel2x.template.includes('id="pts-context-menu"'));
    assert.ok(!panel2x.style.includes(':has(') && !panel2x.style.includes('inset:'), 'CSS must stay Chromium 87 safe');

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
    assert.strictEqual(keybindingsMod.DEFAULT_KEYBINDINGS.nextTab, 'Alt+Shift+L');
    assert.strictEqual(keybindingsMod.DEFAULT_KEYBINDINGS.prevTab, 'Alt+Shift+H');
    assert.strictEqual(keybindingsMod.DEFAULT_KEYBINDINGS.newTab, 'Alt+Shift+N');
    assert.strictEqual(keybindingsMod.DEFAULT_KEYBINDINGS.closeTab, 'Alt+Shift+Q');
    assert.strictEqual(keybindingsMod.DEFAULT_KEYBINDINGS.renameTab, 'Alt+Shift+R');
    assert.strictEqual(keybindingsMod.DEFAULT_KEYBINDINGS.copy, 'Ctrl+Shift+C');
    assert.strictEqual(keybindingsMod.DEFAULT_KEYBINDINGS.paste, 'Ctrl+Shift+V');
    assert.strictEqual(keybindingsMod.DEFAULT_KEYBINDINGS.zoomIn, 'Ctrl+=');
    assert.strictEqual(keybindingsMod.DEFAULT_KEYBINDINGS.zoomOut, 'Ctrl+-');
    assert.strictEqual(keybindingsMod.DEFAULT_KEYBINDINGS.zoomReset, 'Ctrl+0');
    assert.strictEqual(keybindingsMod.normalizeKeyChord('ctrl + shift + tab'), 'Ctrl+Shift+Tab');
    assert.strictEqual(keybindingsMod.normalizeKeyChord('Alt+Shift+l'), 'Alt+Shift+L');
    assert.strictEqual(keybindingsMod.normalizeKeyChord('Ctrl+SHIFT+V'), 'Ctrl+Shift+V');
    assert.strictEqual(
        keybindingsMod.keyEventToChord({ key: 'Dead', code: 'KeyL', altKey: true, shiftKey: true }),
        'Alt+Shift+L'
    );
    const customKb = keybindingsMod.sanitizeKeybindings({ nextTab: 'Ctrl+Alt+N', closeTab: '' });
    assert.strictEqual(customKb.nextTab, 'Ctrl+Alt+N');
    assert.strictEqual(customKb.closeTab, '');
    assert.strictEqual(
        keybindingsMod.matchKeybinding({ key: 'n', ctrlKey: true, altKey: true }, customKb),
        'nextTab'
    );
    assert.strictEqual(
        keybindingsMod.matchKeybinding({ key: 'L', altKey: true, shiftKey: true }, keybindingsMod.DEFAULT_KEYBINDINGS),
        'nextTab'
    );
    assert.strictEqual(keybindingsMod.getRelativeTabId(['a', 'b', 'c'], 'c', 1), 'a');
    assert.strictEqual(keybindingsMod.getRelativeTabId(['a', 'b', 'c'], 'a', -1), 'c');

    // Paste payload formatter: strip trailing newlines and preserve LF (\n) instead of CR (\r) inside bracketed paste
    assert.strictEqual(
        keybindingsMod.formatTerminalPastePayload('hello world\r\n', { bracketedPasteMode: true, profileKind: 'ai-agent' }),
        '\x1b[200~hello world\x1b[201~'
    );
    assert.strictEqual(
        keybindingsMod.formatTerminalPastePayload('line1\r\nline2\r\n', { bracketedPasteMode: true, profileKind: 'ai-agent' }),
        '\x1b[200~line1\nline2\x1b[201~'
    );
    assert.strictEqual(
        keybindingsMod.formatTerminalPastePayload('line1\r\nline2\n', { bracketedPasteMode: false, profileKind: 'ai-agent' }),
        'line1\x1b\rline2'
    );
    assert.strictEqual(
        keybindingsMod.formatTerminalPastePayload('echo 1\r\necho 2\r\n', { bracketedPasteMode: false, profileKind: 'shell' }),
        'echo 1 echo 2'
    );
    assert.strictEqual(keybindingsMod.formatTerminalPastePayload('\r\n', { bracketedPasteMode: true }), '');

    const guardMod = require(path.join(rootDir, 'dist', 'main', 'keyboard-guard-2x.js'));
    const hostBridgeMod = require(path.join(rootDir, 'dist', 'panel', 'host-bridge.js'));
    guardMod.setTerminalFocus2x(true);
    assert.strictEqual(guardMod.shouldIntercept2xInput({ type: 'keyDown', key: 's', control: true }), true);
    assert.strictEqual(guardMod.shouldIntercept2xInput({ type: 'keyDown', key: 'Tab', code: 'Tab' }), true);
    assert.strictEqual(guardMod.shouldIntercept2xInput({ type: 'keyDown', key: 'Tab', code: 'Tab', shift: true }), true);
    assert.strictEqual(guardMod.shouldIntercept2xInput({ type: 'keyDown', key: 'Tab', code: 'Tab', alt: true }), false);
    assert.strictEqual(guardMod.shouldIntercept2xInput({ type: 'keyDown', key: 'F12' }), false);
    guardMod.setTerminalFocus2x(false);
    assert.strictEqual(guardMod.shouldIntercept2xInput({ type: 'keyDown', key: 'Tab', code: 'Tab' }), false);
    assert.deepStrictEqual(
        hostBridgeMod.shortcutPayloadToSequence({ key: 'Tab', code: 'Tab', ctrlKey: false, shiftKey: false, altKey: false, metaKey: false }),
        { action: 'sequence', sequence: '\t' }
    );
    assert.deepStrictEqual(
        hostBridgeMod.shortcutPayloadToSequence({ key: 'Tab', code: 'Tab', ctrlKey: false, shiftKey: true, altKey: false, metaKey: false }),
        { action: 'sequence', sequence: '\x1b[Z' }
    );
    // Purged hardcoded TUI shortcuts: Ctrl+V -> raw \x16 (nvim Visual Block), Ctrl+C -> raw \x03, no implicit zoom/copy/paste
    assert.deepStrictEqual(
        hostBridgeMod.shortcutPayloadToSequence({ key: 'v', code: 'KeyV', ctrlKey: true, shiftKey: false, altKey: false, metaKey: false }),
        { action: 'sequence', sequence: '\x16' }
    );
    assert.deepStrictEqual(
        hostBridgeMod.shortcutPayloadToSequence({ key: 'c', code: 'KeyC', ctrlKey: true, shiftKey: false, altKey: false, metaKey: false }),
        { action: 'sequence', sequence: '\x03' }
    );
    assert.deepStrictEqual(
        hostBridgeMod.shortcutPayloadToSequence({ key: 'V', code: 'KeyV', ctrlKey: true, shiftKey: true, altKey: false, metaKey: false }),
        { action: 'sequence', sequence: '' }
    );
    assert.deepStrictEqual(
        hostBridgeMod.shortcutPayloadToSequence({ key: '=', code: 'Equal', ctrlKey: true, shiftKey: false, altKey: false, metaKey: false }),
        { action: 'sequence', sequence: '' }
    );

    const { PtySessionManager, parseRegQueryOutput, buildFreshPtyEnv } = require(path.join(rootDir, 'dist', 'main', 'pty-host.js'));

    // Verify Windows fresh Registry env builder drops stale Electron/Dashboard vars (e.g. removed ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN)
    const parsedReg = parseRegQueryOutput([
        'HKEY_CURRENT_USER\\Environment',
        '    CLAUDE_CONFIG_DIR    REG_SZ    E:\\.ai\\claude',
        '    GOPATH    REG_EXPAND_SZ    %USERPROFILE%\\go',
        '    Path    REG_EXPAND_SZ    C:\\Users\\Test\\.local\\bin;%USERPROFILE%\\go\\bin',
    ].join('\r\n'));
    assert.strictEqual(parsedReg.length, 3);
    const freshMockEnv = buildFreshPtyEnv({
        platform: 'win32',
        stripXdgEnv: true,
        baseEnv: {
            SYSTEMROOT: 'C:\\Windows',
            USERPROFILE: 'C:\\Users\\Test',
            ANTHROPIC_BASE_URL: 'https://stale.example.com/',
            ANTHROPIC_AUTH_TOKEN: 'stale-secret',
            VIPSHOME: 'E:\\Editor\\Creator\\3.8.8\\sharp',
            XDG_DATA_HOME: 'E:\\.ai\\opencode\\data',
        },
        queryRegistry: (key) => {
            if (key.startsWith('HKLM')) {
                return [{ name: 'Path', type: 'REG_EXPAND_SZ', value: '%SystemRoot%\\system32' }];
            }
            return parsedReg;
        },
    });
    assert.strictEqual(freshMockEnv.ANTHROPIC_BASE_URL, undefined, 'Stale process.env ANTHROPIC_BASE_URL must be purged');
    assert.strictEqual(freshMockEnv.ANTHROPIC_AUTH_TOKEN, undefined, 'Stale process.env ANTHROPIC_AUTH_TOKEN must be purged');
    assert.strictEqual(freshMockEnv.VIPSHOME, undefined, 'Cocos Electron VIPSHOME leak must be purged');
    assert.strictEqual(freshMockEnv.CLAUDE_CONFIG_DIR, 'E:\\.ai\\claude');
    assert.strictEqual(freshMockEnv.GOPATH, 'C:\\Users\\Test\\go');
    assert.strictEqual(freshMockEnv.Path, 'C:\\Windows\\system32;C:\\Users\\Test\\.local\\bin;C:\\Users\\Test\\go\\bin');
    assert.strictEqual(freshMockEnv.XDG_DATA_HOME, undefined);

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

        console.log('[test 7/7] Checking file/URL/OSC-8/wrapped link detection & Windows shell.openPath opener ...');
        const os = require('os');
        const linkDet = require(path.join(rootDir, 'dist', 'core', 'link-detector.js'));
        const linkOpener = require(path.join(rootDir, 'dist', 'main', 'link-opener.js'));
        const { createTerminalPathLinkProvider } = require(path.join(rootDir, 'dist', 'panel', 'link-provider.js'));

        // Markdown link with %20 spaces + #L fragment
        const mdSample = 'Summary: [Report.md](file:///C:/Users/Wild%20Boar%20PC/docs/Report.md#L10-L20)';
        const mdMatches = linkDet.extractLinksFromText(mdSample);
        assert.ok(mdMatches.some((m) => m.kind === 'markdown' && m.target.includes('file:///C:/Users/Wild%20Boar%20PC/docs/Report.md#L10-L20')));

        // Unquoted Windows path containing spaces must stop at extension without eating prose or adjacent path
        const multiPathLine = 'Check C:\\Users\\Wild Boar PC\\docs\\my note.md and src/main.ts:12 ok';
        const multiMatches = linkDet.extractLinksFromText(multiPathLine);
        assert.strictEqual(multiMatches.length, 2, `Expected 2 separate path matches, got ${JSON.stringify(multiMatches)}`);
        assert.strictEqual(multiMatches[0].target, 'C:\\Users\\Wild Boar PC\\docs\\my note.md');
        assert.strictEqual(multiMatches[1].target, 'src/main.ts:12');

        // Strip trailing box borders and join split TUI segments
        const joinedBox = linkDet.joinSplitPathSegments(
            '│ C:\\Users\\Wild Boar PC\\.gemini\\antigravity-cli\\   │',
            '│ brain\\Summary.md                                      │'
        );
        assert.strictEqual(joinedBox, 'C:\\Users\\Wild Boar PC\\.gemini\\antigravity-cli\\brain\\Summary.md');

        // OSC 8 stream chunk extraction + basename recall
        const collector = new linkDet.PtySessionLinkCollector(20);
        collector.pushChunk('\x1b]8;;file:///C:/Users/Wild%20Boar%20PC/');
        collector.pushChunk('Summary.md\x07Summary.md\x1b]8;;\x07\r\n');
        const recent = collector.getRecentLinks();
        assert.ok(recent.some((r) => r.displayName === 'Summary.md' && r.target.includes('Wild Boar PC')));
        const baseMatches = linkDet.extractLinksFromText('Open Summary.md now', {
            includeHttp: false,
            knownBasenames: collector.getKnownBasenames(),
        });
        assert.strictEqual(baseMatches.length, 1);
        assert.strictEqual(baseMatches[0].displayName, 'Summary.md');

        // Wrapped buffer range calculation (isWrapped + spaces)
        const fakeRows = [
            '│ See C:\\Users\\Wild Boar ',
            'PC\\docs\\Notes.md',
        ];
        const fakeBuffer = {
            length: fakeRows.length,
            getNullCell: () => {
                let ch = ' ';
                let w = 1;
                let code = 32;
                return {
                    _set(c, width) { ch = c; w = width; code = c ? c.charCodeAt(0) : 0; },
                    getChars: () => ch,
                    getWidth: () => w,
                    getCode: () => code,
                };
            },
            getLine(idx) {
                if (idx < 0 || idx >= fakeRows.length) return null;
                const rowText = fakeRows[idx];
                return {
                    isWrapped: idx === 1,
                    length: rowText.length,
                    translateToString: () => rowText,
                    getCell(col, out) {
                        out._set(rowText[col] || '', 1);
                        return out;
                    },
                };
            },
        };
        let activatedTarget = '';
        const provider = createTerminalPathLinkProvider(
            { cols: 80, buffer: { active: fakeBuffer } },
            {
                collector,
                onActivate: (_ev, target) => { activatedTarget = target; },
            }
        );
        let provided = [];
        provider.provideLinks(2, (res) => { provided = res || []; });
        assert.strictEqual(provided.length, 1, `Expected wrapped link across rows 1..2, got ${JSON.stringify(provided)}`);
        assert.strictEqual(provided[0].range.start.y, 1);
        assert.strictEqual(provided[0].range.end.y, 2);
        provided[0].activate({});
        assert.strictEqual(activatedTarget, 'C:\\Users\\Wild Boar PC\\docs\\Notes.md');

        // Box-wrapped rows (isWrapped: false) must prefer joined path over partial prefix on row 1
        const boxRows = [
            '│ C:\\Users\\Wild Boar PC\\.gemini\\',
            '│ brain\\Summary.md │',
        ];
        const boxBuffer = {
            length: boxRows.length,
            getNullCell: fakeBuffer.getNullCell,
            getLine(idx) {
                const rowText = boxRows[idx];
                return rowText ? {
                    isWrapped: false,
                    length: rowText.length,
                    translateToString: () => rowText,
                    getCell(col, out) { out._set(rowText[col] || '', 1); return out; },
                } : null;
            },
        };
        let boxActivated = '';
        const boxProvider = createTerminalPathLinkProvider(
            { cols: 80, buffer: { active: boxBuffer } },
            { collector, onActivate: (_ev, t) => { boxActivated = t; } }
        );
        let boxLinks = [];
        boxProvider.provideLinks(1, (res) => { boxLinks = res || []; });
        assert.strictEqual(boxLinks.length, 1);
        boxLinks[0].activate({});
        assert.strictEqual(boxActivated, 'C:\\Users\\Wild Boar PC\\.gemini\\brain\\Summary.md');

        // 3-row box-wrapped canonical .md path + Ink CUF cursor-right space preservation + bare GEMINI.md/Install.md
        const inkChunk = 'Edited C:\\Users\\Wild\x1b[1CBoar\x1b[1CPC\\.gemini\\GEMINI.md\r\n';
        collector.pushChunk(inkChunk);
        assert.strictEqual(collector.getKnownBasenames().get('gemini.md'), 'C:\\Users\\Wild Boar PC\\.gemini\\GEMINI.md');

        const threeBoxRows = [
            '│ E:/.ai/agy/.gemini/antigravity-cli/brain/bd13  │',
            '│ 5bd0-c65d-45eb-a803-e978820ac1f0/SPACE_PATH_A  │',
            '│ ND_WEZTERM_FIX.md                              │',
        ];
        const threeBoxBuffer = {
            length: threeBoxRows.length,
            getNullCell: fakeBuffer.getNullCell,
            getLine(idx) {
                const rowText = threeBoxRows[idx];
                return rowText ? {
                    isWrapped: false,
                    length: rowText.length,
                    translateToString: () => rowText,
                    getCell(col, out) { out._set(rowText[col] || '', 1); return out; },
                } : null;
            },
        };
        let threeActivated = '';
        const threeProvider = createTerminalPathLinkProvider(
            { cols: 50, buffer: { active: threeBoxBuffer } },
            { collector, onActivate: (_ev, t) => { threeActivated = t; } }
        );
        for (const rowNum of [1, 2, 3]) {
            let rowLinks = [];
            threeProvider.provideLinks(rowNum, (res) => { rowLinks = res || []; });
            assert.strictEqual(rowLinks.length, 1, `Expected 3-row joined link on row ${rowNum}, got ${JSON.stringify(rowLinks)}`);
            rowLinks[0].activate({});
            assert.strictEqual(
                threeActivated,
                'E:/.ai/agy/.gemini/antigravity-cli/brain/bd135bd0-c65d-45eb-a803-e978820ac1f0/SPACE_PATH_AND_WEZTERM_FIX.md'
            );
        }

        // Well-known bare doc basenames work even with an empty collector
        const emptyCollector = new linkDet.PtySessionLinkCollector(10);
        const docRow = 'Updated global GEMINI.md and Install.md';
        const docBuffer = {
            length: 1,
            getNullCell: fakeBuffer.getNullCell,
            getLine(idx) {
                return idx === 0 ? {
                    isWrapped: false,
                    length: docRow.length,
                    translateToString: () => docRow,
                    getCell(col, out) { out._set(docRow[col] || '', 1); return out; },
                } : null;
            },
        };
        const bareProvider = createTerminalPathLinkProvider(
            { cols: 80, buffer: { active: docBuffer } },
            { collector: emptyCollector, onActivate: () => {} }
        );
        let bareLinks = [];
        bareProvider.provideLinks(1, (res) => { bareLinks = res || []; });
        assert.deepStrictEqual(bareLinks.map((l) => l.text), ['GEMINI.md', 'Install.md']);

        // Main-process resolution & shell.openPath / showItemInFolder / openExternal dispatch
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pts-term-link-'));
        try {
            const hostGemini = path.join(os.homedir(), '.gemini', 'GEMINI.md');
            if (fs.existsSync(hostGemini)) {
                const resolvedGemini = linkOpener.resolveLocalTarget('GEMINI.md', { cwd: tmpDir, projectRoot: tmpDir });
                assert.ok(resolvedGemini && resolvedGemini.fullPath.toLowerCase().endsWith('gemini.md'));
            }
            const spacedDir = path.join(tmpDir, 'Wild Boar Folder');
            fs.mkdirSync(spacedDir, { recursive: true });
            const mdFile = path.join(spacedDir, 'Guide Note.md');
            fs.writeFileSync(mdFile, '# Test', 'utf-8');

            const fileUri = `file:///${mdFile.replace(/\\/g, '/').replace(/ /g, '%20')}#L3-L5`;
            let openedPath = '';
            let revealedPath = '';
            let openedExt = '';
            const shellAdapter = {
                openPath: async (p) => { openedPath = p; return ''; },
                showItemInFolder: (p) => { revealedPath = p; },
                openExternal: async (u) => { openedExt = u; },
            };

            const openRes = await linkOpener.openResolvedTarget(fileUri, { cwd: tmpDir, projectRoot: tmpDir, shellAdapter });
            assert.strictEqual(openRes.ok, true);
            assert.strictEqual(openRes.kind, 'file');
            assert.strictEqual(openRes.line, 3);
            assert.strictEqual(openedPath, path.resolve(mdFile));

            const relRes = await linkOpener.openResolvedTarget('Wild Boar Folder\\Guide Note.md', {
                cwd: tmpDir,
                projectRoot: tmpDir,
                reveal: true,
                shellAdapter,
            });
            assert.strictEqual(relRes.ok, true);
            assert.strictEqual(revealedPath, path.resolve(mdFile));

            const urlRes = await linkOpener.openResolvedTarget('https://docs.cocos.com/', { shellAdapter });
            assert.strictEqual(urlRes.ok, true);
            assert.strictEqual(openedExt, 'https://docs.cocos.com/');
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
        }

        console.log('[test 8/8] Checking Cocos 2.x & 3.x assets watcher for nvim/CLI script auto-rebuild ...');
        const watcherMod = require(path.join(rootDir, 'dist', 'main', 'assets-watcher-2x.js'));
        assert.strictEqual(typeof watcherMod.attachAssetsWatcher, 'function');
        assert.strictEqual(typeof watcherMod.defaultRefreshAssetDb, 'function');
        assert.strictEqual(typeof watcherMod.defaultQueryAssetMtime, 'function');
        assert.strictEqual(typeof watcherMod.verifyDiskFileChanges, 'function');

        // Verify defaultRefreshAssetDb & defaultQueryAssetMtime dispatch on Cocos 3.x and 2.x
        const prevEditorForWatch = global.Editor;
        try {
            const calls3x = [];
            global.Editor = {
                Message: {
                    async request(pkg, method, url) {
                        calls3x.push([pkg, method, url]);
                        if (method === 'query-asset-mtime') return 1700000000000;
                    },
                },
            };
            await watcherMod.defaultRefreshAssetDb('db://assets/scripts/Hero.ts');
            const mtime3x = await watcherMod.defaultQueryAssetMtime('db://assets/scripts/Hero.ts');
            assert.strictEqual(mtime3x, 1700000000000);
            assert.deepStrictEqual(calls3x, [
                ['asset-db', 'refresh-asset', 'db://assets/scripts/Hero.ts'],
                ['asset-db', 'query-asset-mtime', 'db://assets/scripts/Hero.ts'],
            ]);

            const calls2x = [];
            global.Editor = {
                assetdb: {
                    refresh(url, cb) { calls2x.push(url); cb?.(null); },
                },
            };
            await watcherMod.defaultRefreshAssetDb('db://assets/scripts/Hero.ts');
            assert.deepStrictEqual(calls2x, ['db://assets/scripts/Hero.ts']);
        } finally {
            global.Editor = prevEditorForWatch;
        }
        assert.strictEqual(watcherMod.shouldWatchAssetFile('scripts/Player.ts'), true);
        assert.strictEqual(watcherMod.shouldWatchAssetFile('shaders/glow.effect'), true);
        assert.strictEqual(watcherMod.shouldWatchAssetFile('data/config.json'), true);
        assert.strictEqual(watcherMod.shouldWatchAssetFile('scripts/Player.ts.meta'), false);
        assert.strictEqual(watcherMod.shouldWatchAssetFile('scripts/Player.ts.swp'), false);
        assert.strictEqual(watcherMod.shouldWatchAssetFile('scripts/Player.ts~'), false);
        assert.strictEqual(watcherMod.shouldWatchAssetFile('scripts/4913'), false);
        assert.strictEqual(watcherMod.shouldWatchAssetFile('.git/HEAD'), false);
        assert.strictEqual(watcherMod.shouldWatchAssetFile('scenes/Main.fire'), false);
        assert.strictEqual(watcherMod.shouldWatchAssetFile('prefabs/Hero.prefab'), false);

        const watchTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pts-term-watch-'));
        try {
            const assetsDir = path.join(watchTmp, 'assets');
            const scriptsDir = path.join(assetsDir, 'scripts');
            fs.mkdirSync(scriptsDir, { recursive: true });
            const existingScript = path.join(scriptsDir, 'Hero.ts');
            fs.writeFileSync(existingScript, 'export const a = 1;\n', 'utf-8');
            fs.writeFileSync(`${existingScript}.meta`, '{"ver":"1.0.0"}', 'utf-8');
            const newScript = path.join(scriptsDir, 'NewFile.ts');
            fs.writeFileSync(newScript, 'export const b = 2;\n', 'utf-8');

            assert.deepStrictEqual(watcherMod.computeRefreshTargets([existingScript], assetsDir), [
                'db://assets/scripts/Hero.ts',
            ]);
            assert.deepStrictEqual(watcherMod.computeRefreshTargets([newScript], assetsDir), [
                'db://assets/scripts',
            ]);
            assert.deepStrictEqual(
                watcherMod.computeRefreshTargets([path.join(scriptsDir, 'Deleted.ts')], assetsDir),
                ['db://assets/scripts']
            );
            const burst = Array.from({ length: 8 }, (_, i) => path.join(scriptsDir, `sub${i}`, `F${i}.ts`));
            assert.deepStrictEqual(
                watcherMod.computeRefreshTargets(burst, assetsDir, { existsSync: () => true }),
                ['db://assets/scripts']
            );

            // Pure change verification: unchanged mtime/size, identical-byte touch, and transient non-existent files must be skipped
            const fpMap = new Map();
            const firstPass = watcherMod.verifyDiskFileChanges([existingScript], fpMap);
            assert.strictEqual(firstPass.length, 1);
            assert.strictEqual(firstPass[0].kind, 'created');
            // Same mtime + size -> skipped
            assert.strictEqual(watcherMod.verifyDiskFileChanges([existingScript], fpMap).length, 0);
            // Bump mtime without changing bytes (simulating `touch` or no-op `:w`) -> hash matches -> skipped
            const futureSec = (Date.now() + 5000) / 1000;
            fs.utimesSync(existingScript, futureSec, futureSec);
            assert.strictEqual(watcherMod.verifyDiskFileChanges([existingScript], fpMap).length, 0);
            // Transient file that never existed -> skipped
            assert.strictEqual(watcherMod.verifyDiskFileChanges([path.join(scriptsDir, 'NeverExisted.ts')], fpMap).length, 0);
            // Real byte change -> detected
            fs.writeFileSync(existingScript, 'export const a = 99;\n', 'utf-8');
            const realEdit = watcherMod.verifyDiskFileChanges([existingScript], fpMap);
            assert.strictEqual(realEdit.length, 1);
            assert.strictEqual(realEdit[0].kind, 'modified');

            // Live fs.watch integration test (including Cocos 3.x queryAssetMtime suppression & content-hash skip)
            const refreshed = [];
            let active = false;
            let mockDbMtime = null;
            const detachWatcher = watcherMod.attachAssetsWatcher({
                projectRoot: watchTmp,
                hasActiveSession: () => active,
                debounceMs: 60,
                cooldownMs: 250,
                queryAssetMtime: async () => mockDbMtime,
                refreshAssetDb: async (url) => { refreshed.push(url); },
            });
            try {
                // Inactive session -> must NOT refresh
                fs.writeFileSync(existingScript, 'export const a = 2;\n', 'utf-8');
                await new Promise((r) => setTimeout(r, 180));
                assert.strictEqual(refreshed.length, 0);

                // Active session -> swap/meta ignored
                active = true;
                fs.writeFileSync(path.join(scriptsDir, 'Hero.ts.swp'), 'swap', 'utf-8');
                fs.writeFileSync(path.join(scriptsDir, '4913'), 'probe', 'utf-8');
                fs.writeFileSync(`${existingScript}.meta`, '{"ver":"1.0.1"}', 'utf-8');
                await new Promise((r) => setTimeout(r, 180));
                assert.strictEqual(refreshed.length, 0, `Ignored temp/meta files should not refresh: ${JSON.stringify(refreshed)}`);

                // Real byte change when asset-db has older mtime -> refreshes exact URL ONCE
                mockDbMtime = 1000;
                fs.writeFileSync(existingScript, 'export const a = 3;\n', 'utf-8');
                await new Promise((r) => setTimeout(r, 220));
                assert.deepStrictEqual(
                    refreshed,
                    ['db://assets/scripts/Hero.ts'],
                    `Expected single refresh, got ${JSON.stringify(refreshed)}`
                );

                // Wait past cooldown, then bump mtime WITHOUT changing bytes -> SHA-1 gate suppresses refresh
                await new Promise((r) => setTimeout(r, 320));
                const nextSec = (Date.now() + 9000) / 1000;
                fs.utimesSync(existingScript, nextSec, nextSec);
                await new Promise((r) => setTimeout(r, 220));
                assert.strictEqual(
                    refreshed.length,
                    1,
                    `No-op mtime bump with identical bytes must NOT trigger refresh: ${JSON.stringify(refreshed)}`
                );

                // Real byte change when Cocos 3.x queryAssetMtime ALREADY matches disk mtime -> suppressed
                fs.writeFileSync(existingScript, 'export const a = 4;\n', 'utf-8');
                mockDbMtime = fs.statSync(existingScript).mtimeMs;
                await new Promise((r) => setTimeout(r, 220));
                assert.strictEqual(
                    refreshed.length,
                    1,
                    `Already-synced asset-db mtime must NOT trigger redundant refresh: ${JSON.stringify(refreshed)}`
                );
            } finally {
                detachWatcher();
            }
        } finally {
            fs.rmSync(watchTmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
        }

        console.log('[test 9/9] Checking live PTY survival across Cocos 2.x package hot-reload (unload -> reload -> load) ...');
        const mainJsPath = require.resolve(path.join(rootDir, 'dist', 'main.js'));
        const reloadedBroadcasts = [];
        const prevEditorReload = global.Editor;
        try {
            global.Editor = {
                Ipc: {
                    sendToWins(ch, payload) {
                        reloadedBroadcasts.push({ ch, payload });
                    },
                },
                Panel: {},
            };
            mainMod.load();
            const liveSess = await mainMod.ptyCreate({ profile: 'cmd', cols: 80, rows: 24 });
            assert.strictEqual(liveSess.running, true);

            // Simulate Cocos 2.4.5 Watching packages hot-reload (~60ms between unload & load)
            mainMod.unload();
            delete require.cache[mainJsPath];
            await new Promise((r) => setTimeout(r, 80));
            const reloadedMain = require(mainJsPath);
            reloadedMain.load();

            const afterList = reloadedMain.ptyList();
            const survivor = afterList.find((s) => s.id === liveSess.id);
            assert.ok(survivor && survivor.running, 'Running PTY must survive Cocos 2.x package hot-reload');

            reloadedBroadcasts.length = 0;
            reloadedMain.ptyWrite({ id: liveSess.id, data: 'echo HOT_RELOAD_ALIVE\r' });
            const deadline = Date.now() + 5000;
            while (Date.now() < deadline) {
                const joinedOut = reloadedBroadcasts
                    .filter((b) => b.ch === 'pts-terminal:pty-data' && b.payload?.id === liveSess.id)
                    .map((b) => b.payload.data)
                    .join('');
                if (joinedOut.includes('HOT_RELOAD_ALIVE')) {
                    break;
                }
                await new Promise((r) => setTimeout(r, 50));
            }
            const finalJoined = reloadedBroadcasts
                .filter((b) => b.ch === 'pts-terminal:pty-data' && b.payload?.id === liveSess.id)
                .map((b) => b.payload.data)
                .join('');
            assert.ok(finalJoined.includes('HOT_RELOAD_ALIVE'), `Expected surviving PTY output, got ${JSON.stringify(finalJoined)}`);

            reloadedMain.ptyKill(liveSess.id);
            await new Promise((r) => setTimeout(r, 150));
            reloadedMain.unload();
        } finally {
            global.Editor = prevEditorReload;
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
