import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

declare const Editor: any;

const WATCHED_ASSET_EXTS = new Set([
    '.ts',
    '.tsx',
    '.js',
    '.jsx',
    '.mjs',
    '.cjs',
    '.json',
    '.jsonc',
    '.txt',
    '.md',
    '.markdown',
    '.effect',
    '.inc',
    '.chunk',
    '.mtl',
    '.pmtl',
    '.glsl',
    '.vert',
    '.frag',
    '.atlas',
    '.plist',
    '.xml',
    '.csv',
    '.yaml',
    '.yml',
    '.fnt',
    '.labelatlas',
]);

const IGNORED_EXACT_NAMES = new Set(['4913', '.ds_store', 'thumbs.db', 'desktop.ini']);
const MAX_HASH_FILE_BYTES = 4 * 1024 * 1024; // 4 MB safety cap for content hashing

export interface FileFingerprint {
    mtimeMs: number;
    size: number;
    hash: string | null;
}

/**
 * Returns true if a relative path under `assets/` represents a developer-editable script/data/shader
 * file (excluding Cocos `.meta`, `.fire`, `.scene`, `.prefab`, `.anim`, and Neovim swap/temp files).
 */
export function shouldWatchAssetFile(relPath: string): boolean {
    const normalized = String(relPath || '').replace(/\\/g, '/').trim();
    if (!normalized) {
        return false;
    }

    const segments = normalized.split('/').filter(Boolean);
    if (segments.length === 0) {
        return false;
    }

    for (const seg of segments) {
        if (seg.startsWith('.')) {
            return false;
        }
    }

    const base = segments[segments.length - 1];
    const lowerBase = base.toLowerCase();

    if (IGNORED_EXACT_NAMES.has(lowerBase)) {
        return false;
    }
    if (
        lowerBase.endsWith('.meta') ||
        lowerBase.endsWith('.swp') ||
        lowerBase.endsWith('.swo') ||
        lowerBase.endsWith('.swx') ||
        lowerBase.endsWith('.tmp') ||
        lowerBase.endsWith('.bak') ||
        lowerBase.endsWith('.orig') ||
        lowerBase.endsWith('~') ||
        lowerBase.startsWith('#') ||
        lowerBase.startsWith('.#')
    ) {
        return false;
    }

    const ext = path.extname(lowerBase);
    return WATCHED_ASSET_EXTS.has(ext);
}

function normalizeCacheKey(absPath: string): string {
    const resolved = path.resolve(absPath);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function safeHashFile(absPath: string, size: number): string | null {
    if (size > MAX_HASH_FILE_BYTES) {
        return null;
    }
    try {
        const buf = fs.readFileSync(absPath);
        return crypto.createHash('sha1').update(buf).digest('hex');
    } catch {
        return null;
    }
}

function seedFingerprints(assetsDir: string, map: Map<string, FileFingerprint>): void {
    const stack: Array<{ dir: string; relPrefix: string }> = [{ dir: assetsDir, relPrefix: '' }];
    let visited = 0;
    const MAX_SEED_ENTRIES = 25000;

    while (stack.length > 0 && visited < MAX_SEED_ENTRIES) {
        const cur = stack.pop()!;
        let entries: fs.Dirent[];
        try {
            entries = fs.readdirSync(cur.dir, { withFileTypes: true });
        } catch {
            continue;
        }
        for (const ent of entries) {
            if (ent.name.startsWith('.')) {
                continue;
            }
            const full = path.join(cur.dir, ent.name);
            const rel = cur.relPrefix ? `${cur.relPrefix}/${ent.name}` : ent.name;
            if (ent.isDirectory()) {
                stack.push({ dir: full, relPrefix: rel });
                continue;
            }
            if (!ent.isFile() || !shouldWatchAssetFile(rel)) {
                continue;
            }
            visited++;
            try {
                const st = fs.statSync(full);
                map.set(normalizeCacheKey(full), {
                    mtimeMs: st.mtimeMs,
                    size: st.size,
                    hash: null,
                });
            } catch {
                // Ignore transient unreadable file.
            }
        }
    }
}

function toDbUrlFallback(absPath: string, assetsDir: string): string {
    const rel = path.relative(assetsDir, absPath).replace(/\\/g, '/').replace(/^\/+/, '');
    if (!rel || rel === '.') {
        return 'db://assets';
    }
    if (rel.startsWith('..')) {
        return '';
    }
    return `db://assets/${rel}`;
}

function findLowestCommonDbDir(urls: string[]): string {
    if (urls.length === 0) {
        return 'db://assets';
    }
    const splitDirs = urls.map((u) => {
        const stripped = u.replace(/^db:\/\/assets\/?/, '');
        const parts = stripped ? stripped.split('/') : [];
        if (parts.length > 0 && parts[parts.length - 1].includes('.')) {
            parts.pop();
        }
        return parts;
    });

    const common: string[] = [];
    const minLen = Math.min(...splitDirs.map((p) => p.length));
    for (let i = 0; i < minLen; i++) {
        const candidate = splitDirs[0][i];
        if (splitDirs.every((p) => p[i] === candidate)) {
            common.push(candidate);
        } else {
            break;
        }
    }
    return common.length > 0 ? `db://assets/${common.join('/')}` : 'db://assets';
}

export interface ComputeRefreshTargetsOptions {
    existsSync?: (p: string) => boolean;
    fspathToUrl?: (p: string) => string | null | undefined;
    maxIndividualTargets?: number;
}

/**
 * Resolves changed absolute file paths under `assets/` into deduplicated `db://assets/...` refresh URLs.
 * - Existing tracked file (with `.meta`) -> refresh exact file URL.
 * - Newly created file (without `.meta`) or deleted file -> refresh nearest existing parent directory URL.
 * - Large bursts (> maxIndividualTargets) -> collapse into lowest common parent directory URL.
 */
export function computeRefreshTargets(
    absPaths: string[],
    assetsDir: string,
    options?: ComputeRefreshTargetsOptions
): string[] {
    const exists = options?.existsSync || fs.existsSync;
    const maxIndividual = Math.max(1, options?.maxIndividualTargets ?? 6);
    const resolvedAssetsDir = path.resolve(assetsDir);

    const resolveUrl = (targetAbs: string): string => {
        try {
            const mapped = options?.fspathToUrl?.(targetAbs);
            if (typeof mapped === 'string' && mapped.startsWith('db://')) {
                return mapped;
            }
        } catch {
            // Fall through to deterministic path mapping.
        }
        return toDbUrlFallback(targetAbs, resolvedAssetsDir);
    };

    const urlSet = new Set<string>();
    for (const rawAbs of absPaths) {
        if (!rawAbs) continue;
        const absPath = path.resolve(rawAbs);
        const rel = path.relative(resolvedAssetsDir, absPath);
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
            continue;
        }

        const fileExists = exists(absPath);
        const metaExists = fileExists && exists(`${absPath}.meta`);
        if (fileExists && metaExists) {
            const fileUrl = resolveUrl(absPath);
            if (fileUrl) {
                urlSet.add(fileUrl);
            }
            continue;
        }

        // New file (missing .meta) or deleted file -> walk up to nearest existing dir inside assets/
        let parentDir = path.dirname(absPath);
        while (parentDir.length > resolvedAssetsDir.length && !exists(parentDir)) {
            parentDir = path.dirname(parentDir);
        }
        const parentUrl = resolveUrl(parentDir.length >= resolvedAssetsDir.length ? parentDir : resolvedAssetsDir);
        if (parentUrl) {
            urlSet.add(parentUrl);
        }
    }

    const urls = Array.from(urlSet);
    if (urls.length > maxIndividual) {
        return [findLowestCommonDbDir(urls)];
    }
    return urls;
}

export interface VerifiedChangeEntry {
    absPath: string;
    kind: 'created' | 'modified' | 'deleted';
    mtimeMs: number | null;
}

/**
 * Filters raw `fs.watch` paths down to files that genuinely changed on disk (created, deleted,
 * or modified with different mtime/size AND different content SHA-1 hash), updating `fingerprints`.
 */
export function verifyDiskFileChanges(
    absPaths: string[],
    fingerprints: Map<string, FileFingerprint>
): VerifiedChangeEntry[] {
    const verified: VerifiedChangeEntry[] = [];
    const seen = new Set<string>();

    for (const rawAbs of absPaths) {
        if (!rawAbs) continue;
        const absPath = path.resolve(rawAbs);
        const key = normalizeCacheKey(absPath);
        if (seen.has(key)) continue;
        seen.add(key);

        const prev = fingerprints.get(key);
        let st: fs.Stats | null = null;
        try {
            st = fs.statSync(absPath);
        } catch {
            st = null;
        }

        if (!st) {
            // Only emit deletion if this file actually existed previously.
            if (prev) {
                fingerprints.delete(key);
                verified.push({ absPath, kind: 'deleted', mtimeMs: null });
            }
            continue;
        }

        if (!st.isFile()) {
            continue;
        }

        // Fast skip: exact same size + mtimeMs means Windows emitted a metadata/AV/indexer event.
        if (prev && prev.size === st.size && Math.abs(prev.mtimeMs - st.mtimeMs) < 1) {
            continue;
        }

        const nextHash = safeHashFile(absPath, st.size);

        // Content-equality skip: if previous content hash matches byte-for-byte, ignore (e.g. `touch` / no-op `:w`).
        if (prev && prev.hash && nextHash && prev.hash === nextHash) {
            fingerprints.set(key, { mtimeMs: st.mtimeMs, size: st.size, hash: nextHash });
            continue;
        }

        fingerprints.set(key, {
            mtimeMs: st.mtimeMs,
            size: st.size,
            hash: nextHash,
        });
        verified.push({
            absPath,
            kind: prev ? 'modified' : 'created',
            mtimeMs: st.mtimeMs,
        });
    }

    return verified;
}

export interface AssetsWatcher2xOptions {
    projectRoot: string;
    hasActiveSession: () => boolean;
    debounceMs?: number;
    cooldownMs?: number;
    refreshAssetDb?: (dbUrl: string) => Promise<void>;
    queryAssetMtime?: (dbUrl: string) => Promise<number | null>;
    isDatabaseBusy?: () => Promise<boolean>;
    fspathToUrl?: (absPath: string) => string | null | undefined;
}

export async function defaultRefreshAssetDb(dbUrl: string): Promise<void> {
    if (typeof Editor === 'undefined') {
        return;
    }

    // Cocos Creator 3.x (`builtin/asset-db/dist/browser/index.js`)
    if (typeof Editor.Message?.request === 'function') {
        try {
            await Editor.Message.request('asset-db', 'refresh-asset', dbUrl);
            return;
        } catch {
            // Fall through if 3.x refresh-asset is unavailable.
        }
    }

    // Cocos Creator 2.4.x
    const db = Editor.assetdb;
    if (db && typeof db.refresh === 'function') {
        await new Promise<void>((resolve) => {
            try {
                db.refresh(dbUrl, () => resolve());
            } catch {
                resolve();
            }
        });
    }
}

export async function defaultQueryAssetMtime(dbUrl: string): Promise<number | null> {
    if (typeof Editor === 'undefined') {
        return null;
    }
    // Cocos Creator 3.x exposes `query-asset-mtime` returning `infoManager.get(source).time` (exact mtimeMs).
    if (typeof Editor.Message?.request === 'function') {
        try {
            const val = await Editor.Message.request('asset-db', 'query-asset-mtime', dbUrl);
            return typeof val === 'number' && Number.isFinite(val) ? val : null;
        } catch {
            return null;
        }
    }
    return null;
}

async function defaultIsDatabaseBusy(): Promise<boolean> {
    if (typeof Editor === 'undefined' || typeof Editor.Message?.request !== 'function') {
        return false;
    }
    try {
        return Boolean(await Editor.Message.request('asset-db', 'query-database-busy'));
    } catch {
        return false;
    }
}

function defaultFspathToUrl(absPath: string): string | null {
    try {
        if (typeof Editor !== 'undefined' && typeof Editor.assetdb?.fspathToUrl === 'function') {
            return Editor.assetdb.fspathToUrl(absPath) || null;
        }
    } catch {
        // Ignore unavailable fspathToUrl (3.x uses deterministic db://assets/... mapping).
    }
    return null;
}

/**
 * Watches `<projectRoot>/assets` in both Cocos Creator 2.4.x and 3.x so edits saved via Neovim/CLI
 * inside `pts-terminal` trigger `asset-db` refresh and automatic TypeScript/JS recompilation
 * ONLY when files genuinely change on disk (verified via stat + SHA-1 + Cocos 3.x `query-asset-mtime`).
 */
export function attachAssetsWatcher(options: AssetsWatcher2xOptions): () => void {
    const assetsDir = path.join(path.resolve(options.projectRoot), 'assets');
    if (!fs.existsSync(assetsDir)) {
        return () => {};
    }

    const debounceMs = Math.max(50, options.debounceMs ?? 250);
    const cooldownMs = Math.max(100, options.cooldownMs ?? 1500);
    const refreshFn = options.refreshAssetDb || defaultRefreshAssetDb;
    const queryMtimeFn = options.queryAssetMtime || defaultQueryAssetMtime;
    const isBusyFn = options.isDatabaseBusy || defaultIsDatabaseBusy;
    const fspathToUrlFn = options.fspathToUrl || defaultFspathToUrl;

    const fingerprints = new Map<string, FileFingerprint>();
    seedFingerprints(assetsDir, fingerprints);

    const pendingPaths = new Set<string>();
    const recentRefreshes = new Map<string, number>();
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let refreshing = false;
    let disposed = false;

    const syncFingerprintForPath = (absPath: string): void => {
        if (!absPath) return;
        const resolved = path.resolve(absPath);
        const rel = path.relative(assetsDir, resolved);
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || !shouldWatchAssetFile(rel)) {
            return;
        }
        const key = normalizeCacheKey(resolved);
        try {
            const st = fs.statSync(resolved);
            if (st.isFile()) {
                const prev = fingerprints.get(key);
                fingerprints.set(key, {
                    mtimeMs: st.mtimeMs,
                    size: st.size,
                    hash: prev && prev.size === st.size && Math.abs(prev.mtimeMs - st.mtimeMs) < 1
                        ? prev.hash
                        : safeHashFile(resolved, st.size),
                });
            }
        } catch {
            fingerprints.delete(key);
        }
    };

    // Keep fingerprint cache aligned with Cocos 3.x's own internal asset-db writes (e.g. pts-code-inspector saves)
    // so internal Editor saves never trigger a redundant refresh.
    const broadcastCleanups: Array<() => void> = [];
    if (typeof Editor !== 'undefined' && typeof Editor.Message?.addBroadcastListener === 'function') {
        const onAssetMutated = (_uuid: string, info?: { file?: string }) => {
            if (!disposed && info?.file) {
                syncFingerprintForPath(info.file);
            }
        };
        const onAssetDeleted = (_uuid: string, info?: { file?: string }) => {
            if (!disposed && info?.file) {
                fingerprints.delete(normalizeCacheKey(info.file));
            }
        };
        for (const [evName, fn] of [
            ['asset-db:asset-change', onAssetMutated],
            ['asset-db:asset-add', onAssetMutated],
            ['asset-db:asset-delete', onAssetDeleted],
        ] as const) {
            try {
                Editor.Message.addBroadcastListener(evName, fn);
                broadcastCleanups.push(() => {
                    try {
                        Editor.Message.removeBroadcastListener?.(evName, fn);
                    } catch {
                        // Ignore teardown errors.
                    }
                });
            } catch {
                // Ignore unsupported broadcast listener registration.
            }
        }
    }

    const flush = async (): Promise<void> => {
        if (disposed || refreshing || pendingPaths.size === 0) {
            return;
        }

        // If Cocos 3.x asset-db is currently busy (e.g., focus refreshAllDatabase), defer cleanly.
        if (await isBusyFn().catch(() => false)) {
            if (!disposed) {
                scheduleFlush(Math.max(debounceMs, 500));
            }
            return;
        }

        refreshing = true;
        const batch = Array.from(pendingPaths);
        pendingPaths.clear();

        try {
            const verifiedChanges = verifyDiskFileChanges(batch, fingerprints);
            if (verifiedChanges.length === 0) {
                return;
            }

            // Map each verified file change to its mtimeMs so we can cross-check Cocos 3.x `query-asset-mtime`
            const mtimeByUrl = new Map<string, number>();
            const absByUrl = new Map<string, string>();
            const verifiedPaths: string[] = [];
            for (const change of verifiedChanges) {
                verifiedPaths.push(change.absPath);
                if (change.kind !== 'deleted' && typeof change.mtimeMs === 'number') {
                    const url = toDbUrlFallback(change.absPath, assetsDir);
                    if (url) {
                        mtimeByUrl.set(url, change.mtimeMs);
                        absByUrl.set(url, change.absPath);
                    }
                }
            }

            const urls = computeRefreshTargets(verifiedPaths, assetsDir, {
                fspathToUrl: fspathToUrlFn,
            });
            const now = Date.now();
            for (const [k, ts] of recentRefreshes.entries()) {
                if (now - ts > cooldownMs * 4) {
                    recentRefreshes.delete(k);
                }
            }

            for (const dbUrl of urls) {
                if (disposed) {
                    break;
                }
                const lastTs = recentRefreshes.get(dbUrl) || 0;
                if (Date.now() - lastTs < cooldownMs) {
                    continue;
                }

                // Cross-check Cocos 3.x's own cached mtimeMs: if asset-db ALREADY has this exact mtimeMs, skip!
                const diskMtime = mtimeByUrl.get(dbUrl);
                if (typeof diskMtime === 'number') {
                    const dbMtime = await queryMtimeFn(dbUrl).catch(() => null);
                    if (typeof dbMtime === 'number' && Math.abs(dbMtime - diskMtime) < 1) {
                        continue;
                    }
                }

                recentRefreshes.set(dbUrl, Date.now());
                await refreshFn(dbUrl).catch(() => {});
                // Stamp cooldown AFTER refresh completes (Cocos 3.x refreshAsset includes a 500ms settle delay
                // + 100ms autoRefreshAssetLazy) and resync fingerprint so trailing fs.watch events cannot loop.
                recentRefreshes.set(dbUrl, Date.now());
                const refreshedAbs = absByUrl.get(dbUrl);
                if (refreshedAbs) {
                    syncFingerprintForPath(refreshedAbs);
                }
            }
        } finally {
            refreshing = false;
            if (!disposed && pendingPaths.size > 0) {
                scheduleFlush();
            }
        }
    };

    const scheduleFlush = (delay = debounceMs): void => {
        if (disposed) {
            return;
        }
        if (debounceTimer) {
            clearTimeout(debounceTimer);
        }
        debounceTimer = setTimeout(() => {
            debounceTimer = null;
            void flush();
        }, delay);
    };

    let watcher: fs.FSWatcher | null = null;
    try {
        watcher = fs.watch(assetsDir, { recursive: true }, (_eventType, filename) => {
            if (disposed || !filename) {
                return;
            }
            if (!options.hasActiveSession()) {
                return;
            }
            const rel = String(filename);
            if (!shouldWatchAssetFile(rel)) {
                return;
            }
            pendingPaths.add(path.join(assetsDir, rel));
            scheduleFlush();
        });
        watcher.on('error', () => {
            // Ignore transient Windows ReadDirectoryChangesW buffer/handle errors.
        });
    } catch {
        watcher = null;
    }

    return () => {
        disposed = true;
        if (debounceTimer) {
            clearTimeout(debounceTimer);
            debounceTimer = null;
        }
        while (broadcastCleanups.length > 0) {
            broadcastCleanups.pop()?.();
        }
        pendingPaths.clear();
        recentRefreshes.clear();
        fingerprints.clear();
        try {
            watcher?.close();
        } catch {
            // Ignore close errors.
        }
        watcher = null;
    };
}

export const attachAssetsWatcher2x = attachAssetsWatcher;
