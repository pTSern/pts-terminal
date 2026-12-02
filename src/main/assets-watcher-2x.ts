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

/**
 * Returns true if a relative path under `assets/` represents a developer-editable script/data/shader
 * file (excluding Cocos `.meta`, `.fire`, `.prefab`, `.anim`, and Neovim swap/temp files).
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
        // Drop filename segment if it looks like a file (contains a dot)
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

export interface AssetsWatcher2xOptions {
    projectRoot: string;
    hasActiveSession: () => boolean;
    debounceMs?: number;
    cooldownMs?: number;
    refreshAssetDb?: (dbUrl: string) => Promise<void>;
    fspathToUrl?: (absPath: string) => string | null | undefined;
}

async function defaultRefreshAssetDb(dbUrl: string): Promise<void> {
    if (typeof Editor === 'undefined') {
        return;
    }

    // Cocos Creator 3.x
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
 * without requiring the developer to Alt-Tab away from and back into the Editor window.
 */
export function attachAssetsWatcher(options: AssetsWatcher2xOptions): () => void {
    const assetsDir = path.join(path.resolve(options.projectRoot), 'assets');
    if (!fs.existsSync(assetsDir)) {
        return () => {};
    }

    const debounceMs = Math.max(50, options.debounceMs ?? 250);
    const cooldownMs = Math.max(100, options.cooldownMs ?? 800);
    const refreshFn = options.refreshAssetDb || defaultRefreshAssetDb;
    const fspathToUrlFn = options.fspathToUrl || defaultFspathToUrl;

    const pendingPaths = new Set<string>();
    const recentRefreshes = new Map<string, number>();
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let refreshing = false;
    let disposed = false;

    const flush = async (): Promise<void> => {
        if (disposed || refreshing || pendingPaths.size === 0) {
            return;
        }
        refreshing = true;
        const batch = Array.from(pendingPaths);
        pendingPaths.clear();

        try {
            const urls = computeRefreshTargets(batch, assetsDir, {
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
                recentRefreshes.set(dbUrl, Date.now());
                await refreshFn(dbUrl).catch(() => {});
            }
        } finally {
            refreshing = false;
            if (!disposed && pendingPaths.size > 0) {
                scheduleFlush();
            }
        }
    };

    const scheduleFlush = (): void => {
        if (disposed) {
            return;
        }
        if (debounceTimer) {
            clearTimeout(debounceTimer);
        }
        debounceTimer = setTimeout(() => {
            debounceTimer = null;
            void flush();
        }, debounceMs);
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
        // Recursive fs.watch may be unsupported on some platforms; fail silently.
        watcher = null;
    }

    return () => {
        disposed = true;
        if (debounceTimer) {
            clearTimeout(debounceTimer);
            debounceTimer = null;
        }
        pendingPaths.clear();
        recentRefreshes.clear();
        try {
            watcher?.close();
        } catch {
            // Ignore close errors.
        }
        watcher = null;
    };
}

export const attachAssetsWatcher2x = attachAssetsWatcher;
export { defaultRefreshAssetDb };
