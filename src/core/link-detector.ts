export type DetectedLinkKind = 'markdown' | 'file' | 'folder' | 'url';

export interface ParsedLinkTarget {
    raw: string;
    cleanTarget: string;
    isHttpUrl: boolean;
    isFileUrl: boolean;
    localCandidate: string | null;
    line?: number;
    col?: number;
}

export interface DetectedTextMatch {
    startIndex: number;
    endIndex: number;
    raw: string;
    target: string;
    displayName: string;
    kind: DetectedLinkKind;
}

export interface RecentTerminalLink {
    target: string;
    displayName: string;
    kind: DetectedLinkKind;
    rawLabel?: string;
    timestamp: number;
}

const KNOWN_FILE_EXT_PATTERN =
    'md|markdown|txt|ts|tsx|js|jsx|mjs|cjs|json|jsonc|meta|scene|prefab|anim|mtl|pmtl|effect|shader|chunk|py|lua|yaml|yml|toml|ini|cfg|conf|sh|bat|ps1|cmd|html|htm|css|scss|less|xml|svg|png|jpg|jpeg|gif|webp|pdf|log|csv|sql|rs|go|java|kt|cs|cpp|c|h|hpp';

const LINE_COL_SUFFIX_RE = /(?:#L(\d+)(?:C(\d+))?(?:-L?\d+(?:C\d+)?)?|:(\d+)(?::(\d+))?)$/i;
const TRAILING_PUNCT_RE = /[.,;:!?`'")\]}]+$/;
const MARKDOWN_LINK_EXTRACT_RE = /^\[([^\]\r\n]+)\]\(([^)\r\n]+)\)$/;

const ESCAPE_ANSI_RE =
    /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[@-Z\\-_]|\x9b[0-?]*[ -/]*[@-~]/g;
const OSC8_LINK_RE = /\x1b\]8;[^;\x07\x1b]*;([^\x07\x1b]+)(?:\x07|\x1b\\)([^\x1b]*?)(?:\x1b\]8;;(?:\x07|\x1b\\)|$)/g;

/**
 * Normalizes a raw link, file:/// URI, Markdown link, or path string and splits line/column markers.
 */
export function parseRawLinkInput(raw: string): ParsedLinkTarget {
    let text = String(raw || '').trim();
    const mdMatch = MARKDOWN_LINK_EXTRACT_RE.exec(text);
    if (mdMatch) {
        text = mdMatch[2].trim();
    }

    if (
        (text.startsWith('<') && text.endsWith('>')) ||
        (text.startsWith('"') && text.endsWith('"')) ||
        (text.startsWith("'") && text.endsWith("'")) ||
        (text.startsWith('`') && text.endsWith('`'))
    ) {
        text = text.slice(1, -1).trim();
    }

    let line: number | undefined;
    let col: number | undefined;

    if (!/^https?:\/\//i.test(text)) {
        const suffix = LINE_COL_SUFFIX_RE.exec(text);
        if (suffix) {
            line = Number(suffix[1] || suffix[3]);
            if (suffix[2] || suffix[4]) {
                col = Number(suffix[2] || suffix[4]);
            }
            text = text.slice(0, suffix.index);
        }
    }

    const cleanTarget = text;
    if (/^https?:\/\//i.test(cleanTarget)) {
        return {
            raw: String(raw || ''),
            cleanTarget,
            isHttpUrl: true,
            isFileUrl: false,
            localCandidate: null,
            line,
            col,
        };
    }

    if (/^file:\/\//i.test(cleanTarget)) {
        const localPath = fileUrlToLocalPath(cleanTarget);
        return {
            raw: String(raw || ''),
            cleanTarget,
            isHttpUrl: false,
            isFileUrl: true,
            localCandidate: localPath,
            line,
            col,
        };
    }

    return {
        raw: String(raw || ''),
        cleanTarget,
        isHttpUrl: false,
        isFileUrl: false,
        localCandidate: cleanTarget || null,
        line,
        col,
    };
}

/**
 * Converts a file:/// URI into a normalized local filesystem path with %20 decoded.
 */
export function fileUrlToLocalPath(fileUrl: string): string {
    const trimmed = String(fileUrl || '').trim();
    if (!/^file:\/\//i.test(trimmed)) {
        return trimmed;
    }

    let rest = trimmed.replace(/^file:\/\//i, '');
    const hashIdx = rest.indexOf('#');
    if (hashIdx >= 0) {
        rest = rest.slice(0, hashIdx);
    }
    const qIdx = rest.indexOf('?');
    if (qIdx >= 0) {
        rest = rest.slice(0, qIdx);
    }

    // Handle file://localhost/C:/... vs file://server/share/... vs file:///C:/...
    if (rest.toLowerCase().startsWith('localhost/')) {
        rest = rest.slice('localhost'.length);
    } else if (!rest.startsWith('/') && rest.includes('/')) {
        // UNC path form file://server/share/path
        const decodedUnc = safeDecodeUri(rest);
        return '\\\\' + decodedUnc.replace(/\//g, '\\');
    }

    let decoded = safeDecodeUri(rest);
    if (/^\/[A-Za-z]:[\\/]/.test(decoded)) {
        decoded = decoded.slice(1);
    }
    if (/^[A-Za-z]:[\\/]/.test(decoded)) {
        decoded = decoded.replace(/\//g, '\\');
    }
    return decoded;
}

function safeDecodeUri(input: string): string {
    try {
        return decodeURIComponent(input);
    } catch {
        return input.replace(/%20/gi, ' ');
    }
}

export function classifyLinkKind(target: string): DetectedLinkKind {
    const parsed = parseRawLinkInput(target);
    if (parsed.isHttpUrl) {
        return 'url';
    }
    const candidate = (parsed.localCandidate || parsed.cleanTarget || '').toLowerCase();
    if (/\.(md|markdown)$/.test(candidate)) {
        return 'markdown';
    }
    if (/[\\/]$/.test(candidate)) {
        return 'folder';
    }
    return 'file';
}

export function extractDisplayName(target: string): string {
    const parsed = parseRawLinkInput(target);
    if (parsed.isHttpUrl) {
        return parsed.cleanTarget;
    }
    const p = (parsed.localCandidate || parsed.cleanTarget).replace(/[\\/]+$/, '');
    const idx = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
    const base = idx >= 0 ? p.slice(idx + 1) : p;
    if (parsed.line) {
        return `${base}:${parsed.line}`;
    }
    return base || parsed.cleanTarget;
}

function trimTrailingMatchedDelimiter(raw: string): string {
    let out = raw;
    if (/^https?:\/\//i.test(out)) {
        out = out.replace(TRAILING_PUNCT_RE, (suffix) => {
            if (suffix.startsWith(')')) {
                const opens = (out.match(/\(/g) || []).length;
                const closes = (out.match(/\)/g) || []).length;
                if (opens >= closes) {
                    return suffix.slice(1);
                }
            }
            return suffix;
        });
        return out;
    }
    return out.replace(/[.,;!?`'">]+$/, '');
}

/**
 * Extracts clickable URLs, Markdown links, file:/// URIs, Windows/POSIX paths, and relative file paths from plain text.
 */
export function extractLinksFromText(
    text: string,
    opts?: {
        includeHttp?: boolean;
        knownBasenames?: ReadonlyMap<string, string>;
    }
): DetectedTextMatch[] {
    if (!text) {
        return [];
    }

    const matches: DetectedTextMatch[] = [];
    const includeHttp = opts?.includeHttp !== false;

    const addMatch = (startIndex: number, endIndex: number, raw: string, target: string) => {
        if (endIndex <= startIndex || !target) {
            return;
        }
        for (const existing of matches) {
            if (startIndex < existing.endIndex && endIndex > existing.startIndex) {
                return;
            }
        }
        matches.push({
            startIndex,
            endIndex,
            raw,
            target,
            displayName: extractDisplayName(target),
            kind: classifyLinkKind(target),
        });
    };

    // 1. Markdown [label](target)
    const mdRe = /\[([^\]\r\n]{1,160})\]\(((?:file:\/\/\/|https?:\/\/|[A-Za-z]:[\\/]|~\/|\.\.?[\\/])[^)\r\n]+)\)/g;
    let m: RegExpExecArray | null;
    while ((m = mdRe.exec(text)) !== null) {
        const full = m[0];
        const target = m[2].trim();
        addMatch(m.index, m.index + full.length, full, target);
    }

    // 2. file:/// URIs (including encoded or unencoded Windows spaces before known extension)
    const fileUrlExtRe = new RegExp(
        `file:\\/\\/\\/[^\\r\\n"'<>\`)\\]]+?\\.(?:${KNOWN_FILE_EXT_PATTERN})(?:#L\\d+(?:C\\d+)?(?:-L?\\d+(?:C\\d+)?)?|:\\d+(?::\\d+)?)?`,
        'gi'
    );
    while ((m = fileUrlExtRe.exec(text)) !== null) {
        const raw = trimTrailingMatchedDelimiter(m[0]);
        addMatch(m.index, m.index + raw.length, raw, raw);
    }

    const fileUrlTokenRe = /file:\/\/\/[^\s"'<>`)\]]+/gi;
    while ((m = fileUrlTokenRe.exec(text)) !== null) {
        const raw = trimTrailingMatchedDelimiter(m[0]);
        addMatch(m.index, m.index + raw.length, raw, raw);
    }

    // 3. HTTP/HTTPS URLs when enabled
    if (includeHttp) {
        const httpRe = /https?:\/\/[^\s"'<>`()\[\]{}|\\^]+/gi;
        while ((m = httpRe.exec(text)) !== null) {
            const raw = trimTrailingMatchedDelimiter(m[0]);
            addMatch(m.index, m.index + raw.length, raw, raw);
        }
    }

    // 4. Quoted Windows paths (allows spaces safely inside quotes)
    const quotedWinRe = /(["'])([A-Za-z]:[\\/][^"'\r\n]{2,}?(?:#L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?|:\d+(?::\d+)?)?)\1/g;
    while ((m = quotedWinRe.exec(text)) !== null) {
        const inner = m[2];
        const innerStart = m.index + 1;
        addMatch(innerStart, innerStart + inner.length, inner, inner);
    }

    // 5a. Unquoted Windows paths WITHOUT spaces ending in known extension (prevents merging with trailing prose/relative paths)
    const winCompactExtRe = new RegExp(
        `(^|[\\s(\\[<'"\`|│┃=,:])([A-Za-z]:[\\\\/][^\\s"'<>|*?\`()\\[\\];:,]+?\\.(?:${KNOWN_FILE_EXT_PATTERN})(?:#L\\d+(?:C\\d+)?(?:-L?\\d+(?:C\\d+)?)?|:\\d+(?::\\d+)?)?)(?=$|[\\s)\\]>"'\`,;|│┃])`,
        'gi'
    );
    while ((m = winCompactExtRe.exec(text)) !== null) {
        const prefix = m[1];
        const matched = trimTrailingMatchedDelimiter(m[2]);
        const start = m.index + prefix.length;
        addMatch(start, start + matched.length, matched, matched);
    }

    // 5b. Unquoted Windows paths WITH spaces ending in known file extension (handles usernames like `Wild Boar PC`)
    const winExtRe = new RegExp(
        `(^|[\\s(\\[<'"\`|│┃=,:])([A-Za-z]:[\\\\/](?:[^\\\\/\\r\\n<>|*?\`"'()\\[\\];:]+?[\\\\/])*?[^\\\\/\\r\\n<>|*?\`"'()\\[\\];:]+?\\.(?:${KNOWN_FILE_EXT_PATTERN})(?:#L\\d+(?:C\\d+)?(?:-L?\\d+(?:C\\d+)?)?|:\\d+(?::\\d+)?)?)(?=$|[\\s)\\]>"'\`,;|│┃])`,
        'gi'
    );
    while ((m = winExtRe.exec(text)) !== null) {
        const prefix = m[1];
        const matched = trimTrailingMatchedDelimiter(m[2]);
        const start = m.index + prefix.length;
        addMatch(start, start + matched.length, matched, matched);
    }

    // 6. Unquoted Windows paths (folder or extensionless token without spaces)
    const winNoSpaceRe = /(^|[\s(\[<'"`|│┃=,:])([A-Za-z]:[\\/][^\s"'<>|*?`()\[\];,:]+)/g;
    while ((m = winNoSpaceRe.exec(text)) !== null) {
        const prefix = m[1];
        const matched = trimTrailingMatchedDelimiter(m[2]);
        const start = m.index + prefix.length;
        addMatch(start, start + matched.length, matched, matched);
    }

    // 7. UNC paths (\\server\share\file)
    const uncRe = /(^|[\s(\[<'"`|│┃])(\\\\[^\s\\/:*?"<>|]+\\[^\s"'<>|*?`()\[\];,]+)/g;
    while ((m = uncRe.exec(text)) !== null) {
        const prefix = m[1];
        const matched = trimTrailingMatchedDelimiter(m[2]);
        const start = m.index + prefix.length;
        addMatch(start, start + matched.length, matched, matched);
    }

    // 8. Relative / Home workspace paths (e.g. extensions/pts-terminal/README.md, ~/foo.md, ./src/main.ts:12)
    const relExtRe = new RegExp(
        `(^|[\\s(\\[<'"\`|│┃=,:])((?:~[\\\\/]|\\.\\.?[\\\\/]|(?:[A-Za-z0-9_@.-]+[\\\\/])+)[A-Za-z0-9_.@\\\\/-]+\\.(?:${KNOWN_FILE_EXT_PATTERN})(?:#L\\d+(?:C\\d+)?(?:-L?\\d+(?:C\\d+)?)?|:\\d+(?::\\d+)?)?)(?=$|[\\s)\\]>"'\`,;|│┃])`,
        'gi'
    );
    while ((m = relExtRe.exec(text)) !== null) {
        const prefix = m[1];
        const matched = trimTrailingMatchedDelimiter(m[2]);
        const start = m.index + prefix.length;
        addMatch(start, start + matched.length, matched, matched);
    }

    // 9. Tracked standalone basenames (e.g. truncated TUI display of COCOS_2X_INSPECTOR_CSS_HAS_FIX.md)
    if (opts?.knownBasenames && opts.knownBasenames.size > 0) {
        const fileWordRe = new RegExp(
            `(^|[\\s(\\[<'"\`|│┃=,:])([A-Za-z0-9_.-]+\\.(?:${KNOWN_FILE_EXT_PATTERN}))(?=$|[\\s)\\]>"'\`,;:|│┃])`,
            'gi'
        );
        while ((m = fileWordRe.exec(text)) !== null) {
            const prefix = m[1];
            const word = m[2];
            const fullTarget = opts.knownBasenames.get(word.toLowerCase());
            if (fullTarget) {
                const start = m.index + prefix.length;
                addMatch(start, start + word.length, word, fullTarget);
            }
        }
    }

    matches.sort((a, b) => a.startIndex - b.startIndex);
    return matches;
}

/**
 * Strips ANSI/VT escape sequences for path scanning.
 */
const ESCAPE_CSI_CUF_RE = /\x1b\[(\d*)C/g;
const ESCAPE_CSI_CURSOR_POS_RE = /\x1b\[\d*(?:;\d+)*[Hf]/g;

/**
 * Strips ANSI/VT escape sequences for path scanning while preserving Ink cursor spacing and row breaks.
 */
export function stripTerminalEscapes(text: string): string {
    return String(text || '')
        .replace(ESCAPE_CSI_CUF_RE, (_m, n) => ' '.repeat(Math.max(1, Math.min(8, Number(n || 1)))))
        .replace(ESCAPE_CSI_CURSOR_POS_RE, '\n')
        .replace(ESCAPE_ANSI_RE, '');
}

export interface MultiLinePathJoinResult {
    target: string;
    startRow: number;
    endRow: number;
    targetSegmentStart: number;
    targetSegmentEnd: number;
}

const COMPLETE_PATH_EXT_RE = new RegExp(
    `\\.(?:${KNOWN_FILE_EXT_PATTERN})(?:#L\\d+(?:C\\d+)?(?:-L?\\d+(?:C\\d+)?)?|:\\d+(?::\\d+)?)?$`,
    'i'
);
const SPLIT_PREFIX_END_RE = /(?:^|[\s(\[<'"`|│┃=,:])((?:file:\/\/\/[^\s"'<>|*?`()\[\]]+|[A-Za-z]:[\\/][^\r\n<>|*?`"'()\[\];:]{1,}))$/i;
const SPLIT_CONT_EXT_RE = new RegExp(
    `^([│┃║\\s]*)([^\\r\\n<>|*?\`"'()\\[\\];:]+?\\.(?:${KNOWN_FILE_EXT_PATTERN})(?:#L\\d+(?:C\\d+)?(?:-L?\\d+(?:C\\d+)?)?|:\\d+(?::\\d+)?)?)(?=$|[\\s)\\]>"'\`,;|│┃])`,
    'i'
);
const SPLIT_CONT_TOKEN_RE = /^([│┃║\s]*)([^\s"'<>|*?`()\[\];:]+)/;

function isCompleteJoinedTarget(raw: string): boolean {
    const parsed = parseRawLinkInput(raw);
    const candidate = parsed.localCandidate || parsed.cleanTarget;
    return COMPLETE_PATH_EXT_RE.test(candidate) || COMPLETE_PATH_EXT_RE.test(parsed.cleanTarget);
}

/**
 * Joins a path or file:/// URI split across 2..6 hard-wrapped terminal/TUI box rows covering targetRowIndex.
 */
export function joinMultiLinePathSegments(
    rows: string[],
    targetRowIndex: number,
    maxSpan = 6
): MultiLinePathJoinResult | null {
    if (!Array.isArray(rows) || targetRowIndex < 0 || targetRowIndex >= rows.length) {
        return null;
    }

    const minStart = Math.max(0, targetRowIndex - (maxSpan - 1));
    for (let startRow = minStart; startRow <= targetRowIndex; startRow++) {
        const trimmedStart = String(rows[startRow] || '').replace(/[│┃║\s]+$/g, '');
        const prefixMatch = SPLIT_PREFIX_END_RE.exec(trimmedStart);
        if (!prefixMatch) {
            continue;
        }
        const prefix = prefixMatch[1];
        if (isCompleteJoinedTarget(prefix)) {
            continue;
        }

        const prefixOffset = trimmedStart.length - prefix.length;
        const segmentMap = new Map<number, { start: number; end: number }>();
        segmentMap.set(startRow, { start: prefixOffset, end: trimmedStart.length });

        let combined = prefix;
        const maxEnd = Math.min(rows.length - 1, startRow + maxSpan - 1);
        for (let r = startRow + 1; r <= maxEnd; r++) {
            const rawRow = String(rows[r] || '');
            const trimmedRight = rawRow.replace(/[│┃║\s]+$/g, '');
            const extMatch = SPLIT_CONT_EXT_RE.exec(trimmedRight);
            if (extMatch) {
                const segStart = extMatch[1].length;
                const segText = extMatch[2];
                combined += segText;
                segmentMap.set(r, { start: segStart, end: segStart + segText.length });
                const finalized = trimTrailingMatchedDelimiter(combined);
                const seg = segmentMap.get(targetRowIndex);
                if (r >= targetRowIndex && seg && (isCompleteJoinedTarget(finalized) || /^file:\/\/\//i.test(finalized))) {
                    return {
                        target: finalized,
                        startRow,
                        endRow: r,
                        targetSegmentStart: seg.start,
                        targetSegmentEnd: seg.end,
                    };
                }
                break;
            }

            const tokMatch = SPLIT_CONT_TOKEN_RE.exec(trimmedRight);
            if (!tokMatch) {
                break;
            }
            const segStart = tokMatch[1].length;
            const segText = tokMatch[2];
            const segEnd = segStart + segText.length;
            const reachesRowEnd = segEnd === trimmedRight.length;
            combined += segText;
            segmentMap.set(r, { start: segStart, end: segEnd });

            if (!reachesRowEnd) {
                const finalized = trimTrailingMatchedDelimiter(combined);
                const seg = segmentMap.get(targetRowIndex);
                if (r >= targetRowIndex && seg && (isCompleteJoinedTarget(finalized) || /^file:\/\/\//i.test(finalized))) {
                    return {
                        target: finalized,
                        startRow,
                        endRow: r,
                        targetSegmentStart: seg.start,
                        targetSegmentEnd: seg.end,
                    };
                }
                break;
            }
        }
    }

    return null;
}

/**
 * Checks whether two adjacent TUI lines look like a wrapped path or file:/// URI broken across rows.
 */
export function joinSplitPathSegments(prevSegment: string, nextSegment: string): string | null {
    const joined = joinMultiLinePathSegments([prevSegment, nextSegment], 1, 2);
    return joined ? joined.target : null;
}

/**
 * Tracks OSC 8 hyperlinks and extracted file/URL targets per terminal session from raw PTY stream chunks.
 */
export class PtySessionLinkCollector {
    private readonly _maxItems: number;
    private readonly _recent: RecentTerminalLink[] = [];
    private readonly _basenameMap = new Map<string, string>();
    private readonly _labelMap = new Map<string, string>();
    private _oscBuffer = '';
    private _plainLineTail = '';
    private _recentCleanLines: string[] = [];

    constructor(maxItems = 40) {
        this._maxItems = Math.max(10, maxItems);
    }

    public pushChunk(rawChunk: string): boolean {
        if (!rawChunk) {
            return false;
        }
        let changed = false;

        // 1. Capture OSC 8 hyperlinks across potential chunk splits
        const oscSource = this._oscBuffer + rawChunk;
        if (oscSource.includes('\x1b]8;')) {
            OSC8_LINK_RE.lastIndex = 0;
            let oscMatch: RegExpExecArray | null;
            let lastMatchedEnd = 0;
            while ((oscMatch = OSC8_LINK_RE.exec(oscSource)) !== null) {
                const uri = String(oscMatch[1] || '').trim();
                const label = stripTerminalEscapes(oscMatch[2] || '').trim();
                if (uri) {
                    if (this._recordLink(uri, label || undefined)) {
                        changed = true;
                    }
                    if (label) {
                        this._labelMap.set(label, uri);
                    }
                }
                lastMatchedEnd = oscMatch.index + oscMatch[0].length;
            }
            const remainingIdx = oscSource.lastIndexOf('\x1b]8;');
            if (remainingIdx >= lastMatchedEnd && oscSource.length - remainingIdx < 2048) {
                this._oscBuffer = oscSource.slice(remainingIdx);
            } else {
                this._oscBuffer = '';
            }
        } else {
            this._oscBuffer = rawChunk.endsWith('\x1b') || rawChunk.endsWith('\x1b]') ? rawChunk.slice(-4) : '';
        }

        // 2. Capture file paths & URLs from ANSI-stripped output lines
        const cleanText = stripTerminalEscapes(rawChunk).replace(/\r\n?/g, '\n');
        const combined = this._plainLineTail + cleanText;
        const lines = combined.split('\n');
        this._plainLineTail = lines.pop() ?? '';
        if (this._plainLineTail.length > 4096) {
            this._plainLineTail = this._plainLineTail.slice(-1024);
        }

        for (const line of lines) {
            if (this._scanLine(line)) {
                changed = true;
            }
        }
        if (this._plainLineTail && this._scanLine(this._plainLineTail, true)) {
            changed = true;
        }

        return changed;
    }

    public getRecentLinks(): RecentTerminalLink[] {
        return this._recent.slice();
    }

    public getKnownBasenames(): ReadonlyMap<string, string> {
        return this._basenameMap;
    }

    public resolveLabel(label: string): string | undefined {
        const key = String(label || '').trim();
        return this._labelMap.get(key) || this._basenameMap.get(key.toLowerCase());
    }

    public clear(): void {
        this._recent.length = 0;
        this._basenameMap.clear();
        this._labelMap.clear();
        this._oscBuffer = '';
        this._plainLineTail = '';
        this._recentCleanLines.length = 0;
    }

    private _scanLine(line: string, partial = false): boolean {
        let changed = false;
        const found = extractLinksFromText(line, { includeHttp: true });
        for (const item of found) {
            if (this._recordLink(item.target)) {
                changed = true;
            }
        }
        const windowRows = this._recentCleanLines.concat(line);
        const joined = joinMultiLinePathSegments(windowRows, windowRows.length - 1, 6);
        if (joined && this._recordLink(joined.target)) {
            changed = true;
        }
        if (!partial) {
            this._recentCleanLines.push(line);
            if (this._recentCleanLines.length > 5) {
                this._recentCleanLines.shift();
            }
        }
        return changed;
    }

    private _recordLink(target: string, rawLabel?: string): boolean {
        const parsed = parseRawLinkInput(target);
        const normalizedTarget = parsed.cleanTarget;
        if (!normalizedTarget) {
            return false;
        }
        // Skip noisy single-segment paths like `C:\`
        if (/^[A-Za-z]:[\\/]?$/.test(normalizedTarget)) {
            return false;
        }

        const kind = classifyLinkKind(target);
        const displayName = extractDisplayName(target);
        const storedTarget = parsed.line
            ? parsed.isFileUrl || parsed.isHttpUrl
                ? `${normalizedTarget}#L${parsed.line}`
                : `${parsed.localCandidate || normalizedTarget}:${parsed.line}`
            : parsed.localCandidate && parsed.isFileUrl
              ? parsed.localCandidate
              : normalizedTarget;

        const baseKey = displayName.replace(/:\d+$/, '').toLowerCase();
        if (kind !== 'url' && baseKey.includes('.')) {
            this._basenameMap.set(baseKey, storedTarget);
        }

        const existingIdx = this._recent.findIndex((x) => x.target.toLowerCase() === storedTarget.toLowerCase());
        const nextEntry: RecentTerminalLink = {
            target: storedTarget,
            displayName,
            kind,
            rawLabel: rawLabel || (existingIdx >= 0 ? this._recent[existingIdx].rawLabel : undefined),
            timestamp: Date.now(),
        };

        if (existingIdx >= 0) {
            this._recent.splice(existingIdx, 1);
        }
        this._recent.unshift(nextEntry);
        if (this._recent.length > this._maxItems) {
            this._recent.length = this._maxItems;
        }
        return true;
    }
}
