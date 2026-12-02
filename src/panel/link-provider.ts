import {
    extractDisplayName,
    extractLinksFromText,
    joinMultiLinePathSegments,
    PtySessionLinkCollector,
} from '../core/link-detector';

const WELL_KNOWN_DOC_BASENAMES: ReadonlyArray<[string, string]> = [
    ['gemini.md', 'GEMINI.md'],
    ['install.md', 'Install.md'],
    ['agents.md', 'AGENTS.md'],
    ['cocos.md', 'COCOS.md'],
    ['claude.md', 'CLAUDE.md'],
    ['readme.md', 'README.md'],
];

export interface TerminalPathLinkCallbacks {
    collector: PtySessionLinkCollector;
    onActivate: (ev: MouseEvent, target: string, displayName: string) => void;
    onHover?: (ev: MouseEvent, target: string, displayName: string) => void;
    onLeave?: (ev: MouseEvent) => void;
}

interface LineCellData {
    text: string;
    positions: Array<{ x: number; y: number }>;
}

function readRowWithPositions(buffer: any, rowIdx: number, maxCols: number, nullCell: any): LineCellData | null {
    const line = buffer.getLine(rowIdx);
    if (!line) {
        return null;
    }
    const rawLen = typeof line.getTrimmedLength === 'function'
        ? line.getTrimmedLength()
        : Math.min(Number(line.length || 0), maxCols || Number(line.length || 0));

    let effectiveLen = rawLen;
    if (typeof line.getTrimmedLength !== 'function') {
        while (effectiveLen > 0) {
            const c = line.getCell(effectiveLen - 1, nullCell);
            if (!c) {
                effectiveLen--;
                continue;
            }
            const code = typeof c.getCode === 'function' ? c.getCode() : c.getChars() ? 1 : 0;
            if (code !== 0 || c.getWidth() === 0) {
                break;
            }
            effectiveLen--;
        }
    }

    const chars: string[] = [];
    const positions: Array<{ x: number; y: number }> = [];
    for (let col = 0; col < effectiveLen; col++) {
        const c = line.getCell(col, nullCell);
        if (!c || c.getWidth() === 0) {
            continue;
        }
        const ch = c.getChars() || ' ';
        for (let k = 0; k < ch.length; k++) {
            chars.push(ch[k]);
            positions.push({ x: col + 1, y: rowIdx + 1 });
        }
    }
    return { text: chars.join(''), positions };
}

function overlapsExisting(links: any[], candidateRange: { start: { x: number; y: number }; end: { x: number; y: number } }): boolean {
    for (const item of links) {
        const r = item.range;
        if (r.end.y < candidateRange.start.y || r.start.y > candidateRange.end.y) {
            continue;
        }
        const sameRowStart = r.start.y === candidateRange.start.y ? Math.max(r.start.x, candidateRange.start.x) : 1;
        const sameRowEnd = r.end.y === candidateRange.end.y ? Math.min(r.end.x, candidateRange.end.x) : Number.MAX_SAFE_INTEGER;
        if (sameRowStart <= sameRowEnd) {
            return true;
        }
    }
    return false;
}

/**
 * Creates an xterm ILinkProvider that resolves file:/// URIs, local Windows/POSIX paths
 * (including paths with spaces), wrapped paths across terminal rows, Markdown links, and
 * TUI box-wrapped paths or bare artifact filenames.
 */
export function createTerminalPathLinkProvider(term: any, callbacks: TerminalPathLinkCallbacks) {
    return {
        provideLinks(bufferLineNumber: number, callback: (links: any[] | undefined) => void): void {
            const buffer = term?.buffer?.active;
            if (!buffer) {
                callback(undefined);
                return;
            }

            const targetRow = bufferLineNumber - 1;
            if (targetRow < 0 || targetRow >= buffer.length) {
                callback(undefined);
                return;
            }

            let firstRow = targetRow;
            let lastRow = targetRow;
            let guard = 0;
            while (firstRow > 0 && guard++ < 12) {
                const cur = buffer.getLine(firstRow);
                if (!cur || !cur.isWrapped) {
                    break;
                }
                firstRow--;
            }

            guard = 0;
            while (lastRow + 1 < buffer.length && guard++ < 12) {
                const next = buffer.getLine(lastRow + 1);
                if (!next || !next.isWrapped) {
                    break;
                }
                lastRow++;
            }

            const nullCell = buffer.getNullCell();
            const chars: string[] = [];
            const positions: Array<{ x: number; y: number }> = [];
            let currentRowData: LineCellData | null = null;

            const maxCols = Number(term?.cols || 0);
            for (let rowIdx = firstRow; rowIdx <= lastRow; rowIdx++) {
                const rowData = readRowWithPositions(buffer, rowIdx, maxCols, nullCell);
                if (!rowData) {
                    continue;
                }
                if (rowIdx === targetRow) {
                    currentRowData = rowData;
                }
                for (let i = 0; i < rowData.text.length; i++) {
                    chars.push(rowData.text[i]);
                    positions.push(rowData.positions[i]);
                }
            }

            if (chars.length === 0) {
                callback(undefined);
                return;
            }

            const combinedText = chars.join('');
            const links: any[] = [];

            // Detect hard-wrapped path segments across 2..6 TUI box rows FIRST (`│ prefix │` + `│ mid │` + `│ suffix │`)
            // so partial single-line tokens on any row do not shadow the complete joined path.
            if (currentRowData && currentRowData.text.trim() && !buffer.getLine(targetRow)?.isWrapped) {
                const winFirst = Math.max(0, targetRow - 5);
                const winLast = Math.min(buffer.length - 1, targetRow + 5);
                const windowTexts: string[] = [];
                let targetWinIdx = -1;
                for (let r = winFirst; r <= winLast; r++) {
                    const rowInfo = r === targetRow ? currentRowData : readRowWithPositions(buffer, r, maxCols, nullCell);
                    if (r === targetRow) {
                        targetWinIdx = windowTexts.length;
                    }
                    windowTexts.push(rowInfo ? rowInfo.text : '');
                }
                const multiJoined = targetWinIdx >= 0 ? joinMultiLinePathSegments(windowTexts, targetWinIdx, 6) : null;
                if (multiJoined) {
                    const startIdx = Math.max(0, multiJoined.targetSegmentStart);
                    const endIdx = Math.min(currentRowData.positions.length - 1, multiJoined.targetSegmentEnd - 1);
                    if (endIdx >= startIdx) {
                        const range = {
                            start: currentRowData.positions[startIdx],
                            end: currentRowData.positions[endIdx],
                        };
                        if (!overlapsExisting(links, range)) {
                            const disp = extractDisplayName(multiJoined.target);
                            links.push({
                                range,
                                text: multiJoined.target,
                                decorations: { pointerCursor: true, underline: true },
                                activate: (ev: MouseEvent) => callbacks.onActivate(ev, multiJoined.target, disp),
                                hover: (ev: MouseEvent) => callbacks.onHover?.(ev, multiJoined.target, disp),
                                leave: (ev: MouseEvent) => callbacks.onLeave?.(ev),
                            });
                        }
                    }
                }
            }

            const mergedBasenames = new Map<string, string>(WELL_KNOWN_DOC_BASENAMES);
            for (const [k, v] of callbacks.collector.getKnownBasenames()) {
                mergedBasenames.set(k, v);
            }

            const matches = extractLinksFromText(combinedText, {
                includeHttp: false,
                knownBasenames: mergedBasenames,
            });

            for (const m of matches) {
                const startPos = positions[m.startIndex];
                const endPos = positions[m.endIndex - 1];
                if (!startPos || !endPos) {
                    continue;
                }
                const range = {
                    start: { x: startPos.x, y: startPos.y },
                    end: { x: endPos.x, y: endPos.y },
                };
                if (overlapsExisting(links, range)) {
                    continue;
                }
                links.push({
                    range,
                    text: m.target,
                    decorations: { pointerCursor: true, underline: true },
                    activate: (ev: MouseEvent) => callbacks.onActivate(ev, m.target, m.displayName),
                    hover: (ev: MouseEvent) => callbacks.onHover?.(ev, m.target, m.displayName),
                    leave: (ev: MouseEvent) => callbacks.onLeave?.(ev),
                });
            }

            callback(links.length > 0 ? links : undefined);
        },
    };
}
