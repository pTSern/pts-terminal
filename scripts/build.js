'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');
const vendorDir = path.join(distDir, 'vendor');

function resolveBunBinary() {
    const candidates = [
        process.env.BUN_EXE,
        'E:\\.package\\bun\\bin\\bun.exe',
        'bun.exe',
        'bun',
    ].filter(Boolean);

    for (const candidate of candidates) {
        if (candidate.includes('\\') || candidate.includes('/')) {
            if (fs.existsSync(candidate)) {
                return candidate;
            }
            continue;
        }
        const probe = spawnSync('where.exe', [candidate], { encoding: 'utf-8', windowsHide: true });
        if (probe.status === 0 && probe.stdout) {
            const first = probe.stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
            if (first && fs.existsSync(first)) {
                return first;
            }
        }
    }
    throw new Error('Could not find bun binary to bundle xterm.js');
}

function runChecked(cmd, args) {
    const res = spawnSync(cmd, args, {
        cwd: rootDir,
        stdio: 'inherit',
        windowsHide: true,
    });
    if (res.error) {
        throw res.error;
    }
    if (res.status !== 0) {
        throw new Error(`Command failed (${res.status}): ${cmd} ${args.join(' ')}`);
    }
}

function build() {
    console.log('[pts-terminal] Compiling TypeScript in-place (safe for live Editor watcher)...');
    fs.mkdirSync(distDir, { recursive: true });
    const tscBin = path.join(rootDir, 'node_modules', 'typescript', 'bin', 'tsc');
    runChecked(process.execPath, [tscBin, '-p', path.join(rootDir, 'tsconfig.json')]);

    console.log('[pts-terminal] Bundling xterm.js via bun ...');
    fs.mkdirSync(vendorDir, { recursive: true });
    const bunBin = resolveBunBinary();
    const xtermEntry = path.join(rootDir, 'src', 'panel', 'xterm-entry.ts');
    const xtermBundle = path.join(vendorDir, 'xterm-bundle.js');
    const xtermBundleTmp = path.join(vendorDir, 'xterm-bundle.js.tmp');
    runChecked(bunBin, [
        'build',
        xtermEntry,
        '--outfile',
        xtermBundleTmp,
        '--format=cjs',
        '--target=browser',
        '--minify',
    ]);
    fs.renameSync(xtermBundleTmp, xtermBundle);

    console.log('[pts-terminal] Generating xterm-css.js ...');
    const xtermCssPath = path.join(rootDir, 'node_modules', '@xterm', 'xterm', 'css', 'xterm.css');
    const rawCss = fs.readFileSync(xtermCssPath, 'utf-8');
    const xtermCssPathOut = path.join(vendorDir, 'xterm-css.js');
    const xtermCssTmp = path.join(vendorDir, 'xterm-css.js.tmp');
    fs.writeFileSync(
        xtermCssTmp,
        `'use strict';\nmodule.exports = ${JSON.stringify(rawCss)};\n`,
        'utf-8'
    );
    fs.renameSync(xtermCssTmp, xtermCssPathOut);

    const requiredOutputs = [
        'dist/main.js',
        'dist/main/keyboard-guard-2x.js',
        'dist/main/pty-cleanup.js',
        'dist/main/pty-host.js',
        'dist/main/pty-worker.js',
        'dist/core/types.js',
        'dist/core/settings.js',
        'dist/core/keybindings.js',
        'dist/core/link-detector.js',
        'dist/main/link-opener.js',
        'dist/panel/host-bridge.js',
        'dist/panel/link-provider.js',
        'dist/panel/terminal-panel-core.js',
        'dist/panel/terminal-panel-2x.js',
        'dist/panel/terminal-panel-3x.js',
        'dist/vendor/xterm-bundle.js',
        'dist/vendor/xterm-css.js',
    ];

    for (const rel of requiredOutputs) {
        const full = path.join(rootDir, rel);
        if (!fs.existsSync(full)) {
            throw new Error(`Missing build output: ${rel}`);
        }
    }

    console.log('[pts-terminal] Build succeeded.');
}

build();
