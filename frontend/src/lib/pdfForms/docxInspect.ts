// ─── Inspecting a Word (.docx) form to discover every fillable place ───
// Handles both:
//   1. Templates with `{placeholders}` (e.g. `{First Name}`, `{firstName}`, `{Date}`),
//      including ones exported from "Make a Word template" or Documents.
//   2. Plain blank Word forms without placeholders: Word Content Controls (`<w:sdt>`),
//      legacy Form Fields (`FORMTEXT` / `FORMCHECKBOX`), Unicode & Wingdings checkboxes
//      (`☐`, `□`, `[ ]`), empty table cells beside/under labels, and underscore blanks (`____`).

import { describeDocxError, loadDocxLibs } from '../documentRender';
import {
    descendants,
    findChild,
    findChildren,
    getAttr,
    isEl,
    isWingdingsBoxSym,
    localName,
    paragraphTextSegments,
    parseXml,
    wordTextOf,
    type XmlElement,
} from './ooxml';
import type { DocxCheckboxTarget, DocxTextTarget } from './types';

export interface DocxTextSpot {
    id: string;
    kind: 'text';
    label: string;
    target: DocxTextTarget;
    origin: 'tag' | 'sdt' | 'formField' | 'cell' | 'blank';
    isDate?: boolean;
    multiline?: boolean;
    location: string;
}

export interface DocxCheckboxSpot {
    id: string;
    kind: 'checkbox';
    label: string;
    target: DocxCheckboxTarget;
    origin: 'sdt' | 'formField' | 'symbol';
    groupKey: string;
    groupLabel: string;
    groupSingle: boolean;
    location: string;
}

export interface DocxLayout {
    title: string;
    hasTags: boolean;
    tags: string[];
    textSpots: DocxTextSpot[];
    checkboxSpots: DocxCheckboxSpot[];
    /** Non-fatal syntax warning when a template with `{...}` has an unclosed brace */
    tagSyntaxError?: string;
    tableCount: number;
}

const SINGLE_NOTE = /select one|tick one|one option only|tick one only|choose one/i;
const MULTI_NOTE = /one or more|all that apply/i;
const DATE_LABEL = /\b(date|dob|d\.?o\.?b|birth|established|founded|signed|registered)\b/i;
const RESERVED_TAGS = new Set(['__people', '__last']);

/** Blank patterns inside a paragraph: date patterns (`__/__/20__`) first, then 4+ underscores or 6+ dots */
export const BLANK_PATTERN_RE = /_{2,}\s*[/.-]\s*_{2,}\s*[/.-]\s*(?:20)?_{2,}|_{4,}|\.{6,}/g;
const DATE_BLANK_RE = /^_{2,}\s*[/.-]\s*_{2,}\s*[/.-]\s*(?:20)?_{2,}$/;

/** Unicode unchecked checkbox glyphs or `[ ]` / `[]` */
export const SYMBOL_CHECKBOX_RE = /[☐□▢❏⬜]|\[\s{0,2}\]/g;
const HAS_SYMBOL_CHECKBOX_RE = /[☐□▢❏⬜]|\[\s{0,2}\]/;

/**
 * Flat key lookup parser for docxtemplater so tags containing spaces, dots, slashes or
 * parentheses (`{First Name}`, `{No. 1}`, `{D.O.B.}`) resolve verbatim without expression errors.
 */
export function flatTagParser(tag: string) {
    const trimmed = tag.trim();
    return {
        get(scope: Record<string, unknown>) {
            if (trimmed === '.') return scope;
            if (tag in scope) return scope[tag];
            if (trimmed in scope) return scope[trimmed];
            return undefined;
        },
    };
}

/** Turn a tag name like `firstName` or `date_of_birth` into a readable label (`First Name`, `Date Of Birth`). */
export function humanizeTag(tag: string): string {
    const trimmed = tag.trim();
    if (!trimmed) return 'Field';
    if (trimmed.includes(' ')) return trimmed;
    const spaced = trimmed
        .replace(/[_-]+/g, ' ')
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
        .replace(/\s+/g, ' ')
        .trim();
    return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** Clean an extracted form label (collapse whitespace, strip trailing colons/punctuation, cap length). */
function cleanLabel(raw: string, max = 72): string {
    const collapsed = raw.replace(/\s+/g, ' ').replace(/^[\s•·\-–—*]+|[\s:;,.\-–—]+$/g, '').trim();
    if (!collapsed) return '';
    return collapsed.length > max ? `${collapsed.slice(0, max - 1).trim()}…` : collapsed;
}

/** Parts of a `.docx` archive that can hold visible text and fields, in document order. */
export function docxXmlParts(zip: { file: (arg: RegExp) => { name: string }[] }): string[] {
    const matched = zip.file(/^word\/(document|header\d*|footer\d*)\.xml$/);
    const names = matched.map(f => f.name);
    return names.sort((a, b) => {
        if (a === 'word/document.xml') return -1;
        if (b === 'word/document.xml') return 1;
        return a.localeCompare(b, 'en', { numeric: true });
    });
}

function partLabel(part: string): string {
    if (part === 'word/document.xml') return 'Body';
    const m = /^word\/(header|footer)(\d*)\.xml$/.exec(part);
    if (m) return `${m[1] === 'header' ? 'Header' : 'Footer'}${m[2] ? ` ${m[2]}` : ''}`;
    return part;
}

function hasTagBraces(text: string): boolean {
    return /\{[^{}]{1,120}\}/.test(text);
}

function hasDrawingOrPicture(el: XmlElement): boolean {
    return descendants(el, 'drawing', { skipFallback: true }).length > 0 || descendants(el, 'pict', { skipFallback: true }).length > 0;
}

function isSdtCheckbox(sdt: XmlElement): boolean {
    const pr = findChild(sdt, 'sdtPr');
    if (!pr) return false;
    return descendants(pr, 'checkbox').length > 0;
}

function sdtMeta(sdt: XmlElement): { id?: string; alias?: string; tag?: string; isDate: boolean; isInput: boolean } {
    const pr = findChild(sdt, 'sdtPr');
    if (!pr) return { isDate: false, isInput: false };
    const id = getAttr(findChild(pr, 'id'), 'w:val') ?? getAttr(findChild(pr, 'id'), 'val');
    const alias = getAttr(findChild(pr, 'alias'), 'w:val') ?? getAttr(findChild(pr, 'alias'), 'val');
    const tag = getAttr(findChild(pr, 'tag'), 'w:val') ?? getAttr(findChild(pr, 'tag'), 'val');
    const isDate = !!findChild(pr, 'date');
    const isInput = !!(
        findChild(pr, 'text') ||
        isDate ||
        findChild(pr, 'dropDownList') ||
        findChild(pr, 'comboBox') ||
        findChild(pr, 'showingPlcHdr')
    );
    return { id, alias, tag, isDate, isInput };
}

interface CellContext {
    tableIdx: number;
    rowIdx: number;
    cellIdx: number;
    colStart: number;
    colSpan: number;
    tc: XmlElement;
    tr: XmlElement;
    tbl: XmlElement;
    grid: GridCell[][];
}

interface GridCell {
    rowIdx: number;
    cellIdx: number;
    colStart: number;
    colSpan: number;
    tc: XmlElement;
    vMergeContinue: boolean;
    vMergeRestart: boolean;
    text: string;
}

/** Build a logical grid for a `<w:tbl>` handling `<w:gridSpan>` and `<w:vMerge>`. */
function buildTableGrid(tbl: XmlElement): GridCell[][] {
    const rows = findChildren(tbl, 'tr');
    const grid: GridCell[][] = [];
    rows.forEach((tr, rowIdx) => {
        const tcs = findChildren(tr, 'tc');
        const rowCells: GridCell[] = [];
        let col = 0;
        tcs.forEach((tc, cellIdx) => {
            const tcPr = findChild(tc, 'tcPr');
            const spanRaw = Number(getAttr(findChild(tcPr, 'gridSpan'), 'val') ?? 1);
            const colSpan = Number.isFinite(spanRaw) && spanRaw >= 1 ? Math.round(spanRaw) : 1;
            const vMerge = findChild(tcPr, 'vMerge');
            const vVal = vMerge ? (getAttr(vMerge, 'val') ?? '') : null;
            const vMergeRestart = vVal === 'restart';
            const vMergeContinue = vMerge !== undefined && !vMergeRestart;
            rowCells.push({
                rowIdx,
                cellIdx,
                colStart: col,
                colSpan,
                tc,
                vMergeContinue,
                vMergeRestart,
                text: wordTextOf(tc, { includeWingdingsBox: true }).trim(),
            });
            col += colSpan;
        });
        grid.push(rowCells);
    });
    return grid;
}

/** Find the cell covering logical column `col` in row `r`, climbing past vMerge continuations. */
function cellAtCol(grid: GridCell[][], rowIdx: number, col: number): GridCell | null {
    for (let r = rowIdx; r >= 0; r--) {
        const found = grid[r]?.find(c => col >= c.colStart && col < c.colStart + c.colSpan);
        if (!found) return null;
        if (!found.vMergeContinue) return found;
    }
    return null;
}

function isUsefulLabelText(text: string): boolean {
    const cleaned = cleanLabel(text, 120);
    if (!cleaned || cleaned.length > 110) return false;
    // Skip purely numeric/symbol cells or cells that are just checkboxes
    if (/^[\d\s.,:/+()\-–—_☐□▢❏⬜[\]]+$/.test(cleaned)) return false;
    return true;
}

/** Find the best printed label for a table cell: left cell, else cell directly above. */
function labelForCell(ctx: CellContext): string {
    const row = ctx.grid[ctx.rowIdx];
    const current = row?.[ctx.cellIdx];
    if (!current) return '';

    // 1. Cell immediately to the left in the same row (climbs vMerge if left cell spans multiple rows)
    if (current.colStart > 0) {
        const left = cellAtCol(ctx.grid, ctx.rowIdx, current.colStart - 1);
        if (left && isUsefulLabelText(left.text)) {
            const stripped = left.text.replace(/[☐□▢❏⬜]|\[\s{0,2}\]/g, '').trim();
            if (isUsefulLabelText(stripped)) return cleanLabel(stripped);
        }
    }

    // 2. Cell directly above in the same logical column (only if the row above is not also empty)
    if (ctx.rowIdx > 0) {
        const above = cellAtCol(ctx.grid, ctx.rowIdx - 1, current.colStart);
        if (above && above.rowIdx === ctx.rowIdx - 1 && isUsefulLabelText(above.text)) {
            const stripped = above.text.replace(/[☐□▢❏⬜]|\[\s{0,2}\]/g, '').trim();
            if (isUsefulLabelText(stripped)) return cleanLabel(stripped);
        }
    }
    return '';
}

/** Look at adjacent sibling cells in a table row when a checkbox sits alone in its own cell. */
function labelForCheckboxCell(ctx: CellContext): string {
    const row = ctx.grid[ctx.rowIdx];
    const current = row?.[ctx.cellIdx];
    if (!current) return '';
    // Check cell to the right first (`| ☐ | Male |`)
    const right = row[ctx.cellIdx + 1];
    if (right && isUsefulLabelText(right.text) && !HAS_SYMBOL_CHECKBOX_RE.test(right.text)) {
        return cleanLabel(right.text);
    }
    // Else cell to the left (`| Male | ☐ |`)
    if (ctx.cellIdx > 0) {
        const left = row[ctx.cellIdx - 1];
        if (left && isUsefulLabelText(left.text) && !HAS_SYMBOL_CHECKBOX_RE.test(left.text)) {
            return cleanLabel(left.text);
        }
    }
    return '';
}

/** Group key & heading for a checkbox inside a table cell (handles row-by-row option lists). */
function checkboxTableGroup(part: string, ctx: CellContext): { groupKey: string; groupLabel: string; groupSingle: boolean } {
    const row = ctx.grid[ctx.rowIdx];
    const current = row?.[ctx.cellIdx];
    // If there is a row-merged question cell on the left (e.g. "Gender" spanning Male/Female rows), share its group!
    if (current && current.colStart > 0) {
        const leftTop = cellAtCol(ctx.grid, ctx.rowIdx, 0);
        if (leftTop && leftTop.tc !== ctx.tc && isUsefulLabelText(leftTop.text)) {
            const mergedOrQuestion = leftTop.vMergeRestart || (leftTop.rowIdx !== ctx.rowIdx);
            if (mergedOrQuestion) {
                const text = leftTop.text;
                return {
                    groupKey: `${part}:tbl:${ctx.tableIdx}:q:${leftTop.rowIdx}:${leftTop.cellIdx}`,
                    groupLabel: cleanLabel(text),
                    groupSingle: SINGLE_NOTE.test(text) && !MULTI_NOTE.test(text),
                };
            }
        }
    }
    // Same table cell groups all checkboxes inside it
    const leftLabel = labelForCell(ctx);
    const cellText = ctx.grid[ctx.rowIdx]?.[ctx.cellIdx]?.text ?? '';
    const contextText = `${leftLabel} ${cellText}`;
    return {
        groupKey: `${part}:tc:${ctx.tableIdx}:${ctx.rowIdx}:${ctx.cellIdx}`,
        groupLabel: leftLabel || 'Checkboxes',
        groupSingle: SINGLE_NOTE.test(contextText) && !MULTI_NOTE.test(contextText),
    };
}

/** Guess a friendly form title from core.xml or the first heading/title paragraph. */
function guessDocxTitle(zip: { file: (name: string) => { asText: () => string } | null }, bodyRoot: XmlElement | null, fallbackName?: string): string {
    const coreXml = zip.file('docProps/core.xml')?.asText();
    if (coreXml) {
        const core = parseXml(coreXml);
        const titleEl = descendants(core.root ?? undefined, 'title')[0];
        const raw = titleEl?.children.map(c => (c.kind === 'text' ? c.text : '')).join('').trim() ?? '';
        if (raw && !/^document\d*$/i.test(raw) && !raw.includes('{')) {
            return raw.slice(0, 90);
        }
    }
    if (bodyRoot) {
        const paras = descendants(bodyRoot, 'w:p', { skipFallback: true });
        for (const p of paras.slice(0, 12)) {
            const text = wordTextOf(p).replace(/\s+/g, ' ').trim();
            if (text.length >= 4 && text.length <= 90 && !text.includes('{') && !/^[_.\s—–-]+$/.test(text)) {
                return text;
            }
        }
    }
    return (fallbackName ?? '').replace(/\.docx$/i, '').replace(/[_-]+/g, ' ').trim();
}

/** Inspect any `.docx` file and discover all `{placeholders}`, form controls, checkboxes, blank table cells, and underscore blanks. */
export async function inspectDocx(bytes: Uint8Array | ArrayBuffer, fileName?: string): Promise<DocxLayout> {
    const libs = await loadDocxLibs();
    const buf = bytes instanceof Uint8Array
        ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
        : bytes;

    let zip: InstanceType<typeof libs.PizZip>;
    try {
        zip = new libs.PizZip(buf);
    } catch {
        throw new Error('This file is not a valid Word (.docx) document.');
    }
    if (!zip.file('word/document.xml')) {
        throw new Error('This file is not a valid Word (.docx) document.');
    }

    // 1. Discover `{tag}` placeholders via docxtemplater (handles split XML runs, tables, textboxes, headers & footers)
    const tagSet = new Set<string>();
    let tagSyntaxError: string | undefined;
    try {
        const tagZip = new libs.PizZip(buf);
        const doc = new libs.Docxtemplater(tagZip, {
            paragraphLoop: true,
            linebreaks: true,
            delimiters: { start: '{', end: '}' },
            parser: flatTagParser,
            errorLogging: false,
            nullGetter(part) {
                if (!part.module && part.value && !RESERVED_TAGS.has(part.value)) {
                    tagSet.add(part.value);
                }
                return '';
            },
        });
        doc.render({});
    } catch (err) {
        // Only warn if the document actually appears to contain `{tag}` placeholders rather than a stray brace in prose
        const rawDocXml = zip.file('word/document.xml')?.asText() ?? '';
        const plain = wordTextOf(parseXml(rawDocXml).root ?? undefined);
        if (/\{[^{}\r\n]{1,60}/.test(plain) && hasTagBraces(plain)) {
            tagSyntaxError = describeDocxError(err);
        }
    }

    const tags = [...tagSet];
    const textSpots: DocxTextSpot[] = [];
    const checkboxSpots: DocxCheckboxSpot[] = [];
    let spotSeq = 0;
    const nextSpotId = (prefix: string) => `${prefix}_${++spotSeq}`;

    // Register `{tag}` spots first
    for (const tag of tags) {
        const label = humanizeTag(tag);
        textSpots.push({
            id: nextSpotId('tag'),
            kind: 'text',
            label,
            target: { kind: 'tag', tag },
            origin: 'tag',
            isDate: DATE_LABEL.test(label) || DATE_LABEL.test(tag),
            location: `{${tag}}`,
        });
    }

    // 2. Walk every XML part to discover Content Controls, legacy form fields, checkboxes, blank cells & underscore blanks
    const parts = docxXmlParts(zip);
    let bodyRoot: XmlElement | null = null;
    let totalTables = 0;

    for (const part of parts) {
        const xml = zip.file(part)?.asText();
        if (!xml) continue;
        const parsed = parseXml(xml);
        if (!parsed.root) continue;
        if (part === 'word/document.xml') bodyRoot = parsed.root;

        const pLabel = partLabel(part);
        const tables = descendants(parsed.root, 'w:tbl', { skipFallback: true });
        totalTables += tables.length;

        // Map every paragraph & SDT inside a table cell to its CellContext for rich label inference
        const cellContextByNode = new Map<XmlElement, CellContext>();
        const tableGrids = tables.map((tbl, tableIdx) => {
            const grid = buildTableGrid(tbl);
            grid.forEach((row, rowIdx) => {
                row.forEach((gc, cellIdx) => {
                    const ctx: CellContext = {
                        tableIdx,
                        rowIdx,
                        cellIdx,
                        colStart: gc.colStart,
                        colSpan: gc.colSpan,
                        tc: gc.tc,
                        tr: findChildren(tbl, 'tr')[rowIdx],
                        tbl,
                        grid,
                    };
                    // Associate direct paragraphs & direct/inline SDTs (not nested sub-tables)
                    const attach = (node: XmlElement) => {
                        for (const child of node.children) {
                            if (!isEl(child)) continue;
                            const ln = localName(child.tag);
                            if (ln === 'tbl') continue;
                            if (ln === 'p' || ln === 'sdt' || ln === 'fldChar') {
                                cellContextByNode.set(child, ctx);
                            }
                            attach(child);
                        }
                    };
                    attach(gc.tc);
                });
            });
            return { tbl, grid };
        });

        // 2a. Word Content Controls (`<w:sdt>`)
        const allSdts = descendants(parsed.root, 'w:sdt', { skipFallback: true });
        const sdtCheckboxNodes = new Set<XmlElement>();
        let sdtCbIdx = 0;
        let sdtTextIdx = 0;

        for (const sdt of allSdts) {
            const content = findChild(sdt, 'sdtContent');
            if (!content) continue;
            if (isSdtCheckbox(sdt)) {
                sdtCheckboxNodes.add(sdt);
                const meta = sdtMeta(sdt);
                const idx = sdtCbIdx++;
                const cellCtx = cellContextByNode.get(sdt);
                let label = cleanLabel(meta.alias || meta.tag || '');
                if (!label || /^check ?box ?\d*$/i.test(label)) {
                    // Find parent paragraph to inspect surrounding text
                    label = '';
                    const parentP = findParentParagraph(parsed.root, sdt);
                    if (parentP) {
                        label = labelAroundSdt(parentP, sdt);
                    }
                    if (!label && cellCtx) {
                        label = labelForCheckboxCell(cellCtx);
                    }
                }
                const group = cellCtx
                    ? checkboxTableGroup(part, cellCtx)
                    : { groupKey: `${part}:sdtcb`, groupLabel: 'Checkboxes', groupSingle: false };
                checkboxSpots.push({
                    id: nextSpotId('sdtcb'),
                    kind: 'checkbox',
                    label: label || `Checkbox ${idx + 1}`,
                    target: { kind: 'sdtCheckbox', part, ...(meta.id ? { sdtId: meta.id } : {}), index: idx },
                    origin: 'sdt',
                    groupKey: group.groupKey,
                    groupLabel: group.groupLabel,
                    groupSingle: group.groupSingle,
                    location: cellCtx ? `${pLabel} · Table ${cellCtx.tableIdx + 1}, row ${cellCtx.rowIdx + 1}` : `${pLabel} · Checkbox`,
                });
                continue;
            }

            // Skip container SDTs that wrap tables or other SDTs
            if (descendants(content, 'tbl', { skipFallback: true }).length > 0 || descendants(content, 'sdt', { skipFallback: true }).length > 0) {
                continue;
            }

            const innerText = wordTextOf(content).trim();
            if (hasTagBraces(innerText)) continue;

            const meta = sdtMeta(sdt);
            if (!meta.isInput && !meta.alias && !meta.tag) continue;
            const idx = sdtTextIdx++;
            const cellCtx = cellContextByNode.get(sdt);
            const rawLabel = meta.alias || meta.tag || (cellCtx ? labelForCell(cellCtx) : '') || '';
            const label = cleanLabel(rawLabel) || `Field ${idx + 1}`;
            textSpots.push({
                id: nextSpotId('sdt'),
                kind: 'text',
                label,
                target: { kind: 'sdt', part, ...(meta.id ? { sdtId: meta.id } : {}), index: idx },
                origin: 'sdt',
                isDate: meta.isDate || DATE_LABEL.test(label),
                location: cellCtx ? `${pLabel} · Table ${cellCtx.tableIdx + 1}, row ${cellCtx.rowIdx + 1}` : `${pLabel} · Form control`,
            });
        }

        // 2b. Paragraphs: legacy form fields (`<w:ffData>`) & Unicode/Wingdings checkboxes
        const paragraphs = descendants(parsed.root, 'w:p', { skipFallback: true });
        let legacyCbIdx = 0;
        let legacyTextIdx = 0;

        // Track cells that already have structured inputs/checkboxes so we don't also mark them as empty cells
        const claimedCells = new Set<XmlElement>();
        for (const sdt of allSdts) {
            const ctx = cellContextByNode.get(sdt);
            if (ctx) claimedCells.add(ctx.tc);
        }

        paragraphs.forEach((p, pIdx) => {
            const cellCtx = cellContextByNode.get(p);

            // Legacy form fields inside this paragraph
            const fldChars = descendants(p, 'fldChar', { skipFallback: true });
            for (const fc of fldChars) {
                if (getAttr(fc, 'fldCharType') !== 'begin') continue;
                const ffData = findChild(fc, 'ffData');
                if (!ffData) continue;
                const ffName = getAttr(findChild(ffData, 'name'), 'val');
                if (findChild(ffData, 'checkBox')) {
                    const idx = legacyCbIdx++;
                    if (cellCtx) claimedCells.add(cellCtx.tc);
                    const pText = wordTextOf(p).trim();
                    let label = cleanLabel(pText);
                    if (!label && cellCtx) label = labelForCheckboxCell(cellCtx);
                    if (!label && ffName && !/^check\d*$/i.test(ffName)) label = humanizeTag(ffName);
                    const group = cellCtx
                        ? checkboxTableGroup(part, cellCtx)
                        : { groupKey: `${part}:p:${pIdx}`, groupLabel: 'Checkboxes', groupSingle: SINGLE_NOTE.test(pText) && !MULTI_NOTE.test(pText) };
                    checkboxSpots.push({
                        id: nextSpotId('ffcb'),
                        kind: 'checkbox',
                        label: label || `Checkbox ${idx + 1}`,
                        target: { kind: 'legacyCheckbox', part, ...(ffName ? { fieldName: ffName } : {}), index: idx },
                        origin: 'formField',
                        groupKey: group.groupKey,
                        groupLabel: group.groupLabel,
                        groupSingle: group.groupSingle,
                        location: cellCtx ? `${pLabel} · Table ${cellCtx.tableIdx + 1}, row ${cellCtx.rowIdx + 1}` : `${pLabel} · Paragraph ${pIdx + 1}`,
                    });
                } else if (findChild(ffData, 'textInput')) {
                    const idx = legacyTextIdx++;
                    if (cellCtx) claimedCells.add(cellCtx.tc);
                    const pText = wordTextOf(p).trim();
                    let label = cleanLabel(pText);
                    if (!label && cellCtx) label = labelForCell(cellCtx);
                    if (!label && ffName && !/^text\d*$/i.test(ffName)) label = humanizeTag(ffName);
                    textSpots.push({
                        id: nextSpotId('fftxt'),
                        kind: 'text',
                        label: label || `Text field ${idx + 1}`,
                        target: { kind: 'formText', part, ...(ffName ? { fieldName: ffName } : {}), index: idx },
                        origin: 'formField',
                        isDate: DATE_LABEL.test(label),
                        location: cellCtx ? `${pLabel} · Table ${cellCtx.tableIdx + 1}, row ${cellCtx.rowIdx + 1}` : `${pLabel} · Paragraph ${pIdx + 1}`,
                    });
                }
            }

            // Skip symbol checkbox scan if paragraph is inside an SDT checkbox
            if (isInsideAny(parsed.root!, p, sdtCheckboxNodes)) return;

            // Wingdings `<w:sym>` checkboxes in this paragraph
            const wingdingsSyms = descendants(p, 'sym', { skipFallback: true }).filter(isWingdingsBoxSym);
            if (wingdingsSyms.length > 0) {
                if (cellCtx) claimedCells.add(cellCtx.tc);
                const fullText = wordTextOf(p, { includeWingdingsBox: true });
                const group = cellCtx
                    ? checkboxTableGroup(part, cellCtx)
                    : { groupKey: `${part}:p:${pIdx}`, groupLabel: cleanLabel(fullText.split('☐')[0]) || 'Checkboxes', groupSingle: SINGLE_NOTE.test(fullText) && !MULTI_NOTE.test(fullText) };
                const partsAfter = fullText.split('☐');
                wingdingsSyms.forEach((sym, occ) => {
                    const rawChar = (getAttr(sym, 'w:char') ?? getAttr(sym, 'char') ?? 'F0A8').toUpperCase();
                    let label = cleanLabel(partsAfter[occ + 1] ?? '');
                    if (!label && cellCtx) label = labelForCheckboxCell(cellCtx);
                    if (!label && occ === 0) label = cleanLabel(partsAfter[0] ?? '');
                    checkboxSpots.push({
                        id: nextSpotId('symcb'),
                        kind: 'checkbox',
                        label: label || `Option ${occ + 1}`,
                        target: { kind: 'symbolCheckbox', part, paragraph: pIdx, occurrence: occ, symbol: rawChar, isWingdings: true },
                        origin: 'symbol',
                        groupKey: group.groupKey,
                        groupLabel: group.groupLabel,
                        groupSingle: group.groupSingle,
                        location: cellCtx ? `${pLabel} · Table ${cellCtx.tableIdx + 1}, row ${cellCtx.rowIdx + 1}` : `${pLabel} · Paragraph ${pIdx + 1}`,
                    });
                });
            }

            // Unicode checkbox symbols (`☐`, `□`, `▢`, `❏`, `⬜`, `[ ]`) in paragraph text (outside SDTs)
            const { text: pText } = paragraphTextSegments(p, { skipSdt: true });
            const matches = [...pText.matchAll(SYMBOL_CHECKBOX_RE)];
            if (matches.length > 0) {
                // Require at least one letter near `[ ]` (or alone in a table cell) to avoid false matches on empty brackets in code/notes
                const validMatches = matches
                    .map((match, rawOcc) => ({ match, rawOcc }))
                    .filter(({ match }) => {
                        if (!match[0].startsWith('[')) return true;
                        const rest = pText.replace(SYMBOL_CHECKBOX_RE, '').trim();
                        return /[a-zA-Z\p{L}]/u.test(rest) || !!cellCtx;
                    });
                if (validMatches.length > 0) {
                    if (cellCtx) claimedCells.add(cellCtx.tc);
                    const prefix = cleanLabel(pText.slice(0, validMatches[0].match.index));
                    const group = cellCtx
                        ? checkboxTableGroup(part, cellCtx)
                        : {
                              groupKey: `${part}:p:${pIdx}`,
                              groupLabel: prefix || 'Checkboxes',
                              groupSingle: SINGLE_NOTE.test(pText) && !MULTI_NOTE.test(pText),
                          };
                    // If multiple checkboxes sit in a paragraph with a prefix question ("Gender: ☐ Male ☐ Female"), prefer that question as groupLabel
                    const finalGroupLabel = prefix && validMatches.length > 1 ? prefix : group.groupLabel;
                    const finalGroupKey = validMatches.length > 1 ? `${part}:p:${pIdx}` : group.groupKey;

                    validMatches.forEach(({ match: m, rawOcc }, idx) => {
                        const start = m.index ?? 0;
                        const end = start + m[0].length;
                        const nextStart = validMatches[idx + 1]?.match.index ?? pText.length;
                        let label = cleanLabel(pText.slice(end, nextStart));
                        if (!label && cellCtx && validMatches.length === 1) {
                            label = labelForCheckboxCell(cellCtx);
                        }
                        if (!label) {
                            const prevEnd = idx > 0 ? (validMatches[idx - 1].match.index ?? 0) + validMatches[idx - 1].match[0].length : 0;
                            label = cleanLabel(pText.slice(prevEnd, start));
                        }
                        checkboxSpots.push({
                            id: nextSpotId('symcb'),
                            kind: 'checkbox',
                            label: label || `Option ${idx + 1}`,
                            target: { kind: 'symbolCheckbox', part, paragraph: pIdx, occurrence: rawOcc, symbol: m[0] },
                            origin: 'symbol',
                            groupKey: finalGroupKey,
                            groupLabel: finalGroupLabel,
                            groupSingle: group.groupSingle || (SINGLE_NOTE.test(pText) && !MULTI_NOTE.test(pText)),
                            location: cellCtx ? `${pLabel} · Table ${cellCtx.tableIdx + 1}, row ${cellCtx.rowIdx + 1}` : `${pLabel} · Paragraph ${pIdx + 1}`,
                        });
                    });
                }
            }
        });

        // 2c. Empty table cells (beside or beneath label cells) & label-plus-blank-paragraph cells
        const claimedBlankParagraphs = new Set<XmlElement>();
        tableGrids.forEach(({ tbl, grid }, tableIdx) => {
            const trs = findChildren(tbl, 'tr');
            grid.forEach((row, rowIdx) => {
                row.forEach((gc, cellIdx) => {
                    if (gc.vMergeContinue) return;
                    if (claimedCells.has(gc.tc)) return;
                    if (descendants(gc.tc, 'tbl', { skipFallback: true }).length > 0) return;
                    if (hasTagBraces(gc.text)) return;
                    if (hasDrawingOrPicture(gc.tc)) return;

                    const ctx: CellContext = {
                        tableIdx,
                        rowIdx,
                        cellIdx,
                        colStart: gc.colStart,
                        colSpan: gc.colSpan,
                        tc: gc.tc,
                        tr: trs[rowIdx],
                        tbl,
                        grid,
                    };

                    const onlyBlankChars = !gc.text || /^[_.\s—–]+$/.test(gc.text);
                    if (onlyBlankChars) {
                        const label = labelForCell(ctx);
                        if (!label) return;
                        const cellParas = findChildren(gc.tc, 'p');
                        cellParas.forEach(cp => claimedBlankParagraphs.add(cp));
                        textSpots.push({
                            id: nextSpotId('cell'),
                            kind: 'text',
                            label,
                            target: { kind: 'cell', part, table: tableIdx, row: rowIdx, cell: cellIdx },
                            origin: 'cell',
                            isDate: DATE_LABEL.test(label),
                            multiline: cellParas.length >= 2 || /\b(address|describe|description|details|notes|comments|reason|summary)\b/i.test(label),
                            location: `${pLabel} · Table ${tableIdx + 1}, row ${rowIdx + 1}`,
                        });
                        return;
                    }

                    // Case B: Label on first paragraph inside the cell, followed by empty paragraph(s) inside the same cell
                    const cellParas = findChildren(gc.tc, 'p');
                    if (cellParas.length >= 2) {
                        const texts = cellParas.map(cp => wordTextOf(cp).trim());
                        const firstNonEmpty = texts.findIndex(t => t.length > 0);
                        if (firstNonEmpty >= 0 && firstNonEmpty < texts.length - 1) {
                            const labelRaw = texts[firstNonEmpty];
                            const restEmpty = texts.slice(firstNonEmpty + 1).every(t => !t || /^[_.\s—–]+$/.test(t));
                            const looksLikePrompt = labelRaw.length <= 85 && (/[?:]$/.test(labelRaw) || /\b(name|address|email|phone|date|describe|details|notes|comments|eircode|organisation|organization|group)\b/i.test(labelRaw));
                            if (restEmpty && looksLikePrompt && isUsefulLabelText(labelRaw)) {
                                const label = cleanLabel(labelRaw);
                                const targetPara = firstNonEmpty + 1;
                                cellParas.slice(targetPara).forEach(cp => claimedBlankParagraphs.add(cp));
                                textSpots.push({
                                    id: nextSpotId('cell'),
                                    kind: 'text',
                                    label,
                                    target: { kind: 'cell', part, table: tableIdx, row: rowIdx, cell: cellIdx, paragraph: targetPara },
                                    origin: 'cell',
                                    isDate: DATE_LABEL.test(label),
                                    multiline: texts.length - targetPara >= 2 || /\b(address|describe|description|details|notes|comments)\b/i.test(label),
                                    location: `${pLabel} · Table ${tableIdx + 1}, row ${rowIdx + 1}`,
                                });
                            }
                        }
                    }
                });
            });
        });

        // 2d. Inline underscore / dotted / date blanks in paragraphs
        paragraphs.forEach((p, pIdx) => {
            if (claimedBlankParagraphs.has(p)) return;
            const { text } = paragraphTextSegments(p, { skipSdt: true });
            if (!text || hasTagBraces(text)) return;
            const matches = [...text.matchAll(BLANK_PATTERN_RE)];
            if (matches.length === 0) return;

            const cellCtx = cellContextByNode.get(p);
            // Ignore standalone horizontal divider lines with no label text anywhere in the paragraph or left cell
            const withoutBlanks = text.replace(BLANK_PATTERN_RE, '').trim();
            if (!withoutBlanks && !cellCtx) return;

            matches.forEach((m, occ) => {
                const start = m.index ?? 0;
                const prevEnd = occ > 0 ? (matches[occ - 1].index ?? 0) + matches[occ - 1][0].length : 0;
                let label = cleanLabel(text.slice(prevEnd, start));
                if (!label && cellCtx) label = labelForCell(cellCtx);
                if (!label) return;
                const isDate = DATE_BLANK_RE.test(m[0]) || DATE_LABEL.test(label);
                textSpots.push({
                    id: nextSpotId('blank'),
                    kind: 'text',
                    label,
                    target: { kind: 'blank', part, paragraph: pIdx, occurrence: occ, pattern: m[0] },
                    origin: 'blank',
                    isDate,
                    location: cellCtx ? `${pLabel} · Table ${cellCtx.tableIdx + 1}, row ${cellCtx.rowIdx + 1}` : `${pLabel} · Paragraph ${pIdx + 1}`,
                });
            });
        });
    }

    // Merge consecutive table rows that each contain a single checkbox in the same column under the same section
    const mergedCheckboxes = mergeRowCheckboxGroups(checkboxSpots);

    return {
        title: guessDocxTitle(zip, bodyRoot, fileName),
        hasTags: tags.length > 0,
        tags,
        textSpots,
        checkboxSpots: mergedCheckboxes,
        tagSyntaxError,
        tableCount: totalTables,
    };
}

/** Find the direct or enclosing `<w:p>` of `target` inside `root`. */
function findParentParagraph(root: XmlElement, target: XmlElement): XmlElement | null {
    let found: XmlElement | null = null;
    const visit = (el: XmlElement, curP: XmlElement | null) => {
        if (found) return;
        const nextP = localName(el.tag) === 'p' ? el : curP;
        for (const c of el.children) {
            if (!isEl(c)) continue;
            if (c === target) {
                found = nextP;
                return;
            }
            visit(c, nextP);
        }
    };
    visit(root, null);
    return found;
}

/** Whether `node` is inside any element of `ancestors`. */
function isInsideAny(root: XmlElement, target: XmlElement, ancestors: Set<XmlElement>): boolean {
    if (ancestors.size === 0) return false;
    let inside = false;
    const visit = (el: XmlElement, flagged: boolean) => {
        if (inside) return;
        const nowFlagged = flagged || ancestors.has(el);
        for (const c of el.children) {
            if (!isEl(c)) continue;
            if (c === target) {
                inside = nowFlagged;
                return;
            }
            visit(c, nowFlagged);
        }
    };
    visit(root, false);
    return inside;
}

/** Extract the text label right after (or before) an inline `<w:sdt>` checkbox inside paragraph `p`. */
function labelAroundSdt(p: XmlElement, sdt: XmlElement): string {
    const idx = p.children.indexOf(sdt);
    if (idx < 0) return '';
    // Collect text in siblings after `sdt` up to the next `<w:sdt>`
    let after = '';
    for (let i = idx + 1; i < p.children.length; i++) {
        const sib = p.children[i];
        if (!isEl(sib)) continue;
        if (localName(sib.tag) === 'sdt') break;
        after += wordTextOf(sib);
    }
    const cleanAfter = cleanLabel(after);
    if (cleanAfter) return cleanAfter;

    // Fallback: text right before `sdt` up to the previous `<w:sdt>`
    let before = '';
    for (let i = idx - 1; i >= 0; i--) {
        const sib = p.children[i];
        if (!isEl(sib)) continue;
        if (localName(sib.tag) === 'sdt') break;
        before = wordTextOf(sib) + before;
    }
    return cleanLabel(before);
}

/**
 * When a table lists one checkbox option per row (`| ☐ | Male |` / `| ☐ | Female |`) with no
 * row-merged question cell, consecutive single-checkbox cells in the same table & column are
 * part of one question — give them a shared groupKey.
 */
function mergeRowCheckboxGroups(spots: DocxCheckboxSpot[]): DocxCheckboxSpot[] {
    const tcKeyRe = /^(.+):tc:(\d+):(\d+):(\d+)$/;
    const counts = new Map<string, number>();
    for (const s of spots) counts.set(s.groupKey, (counts.get(s.groupKey) ?? 0) + 1);

    let prevInfo: { part: string; table: number; row: number; col: number; groupKey: string } | null = null;
    return spots.map(s => {
        const m = tcKeyRe.exec(s.groupKey);
        if (!m || (counts.get(s.groupKey) ?? 0) > 1) {
            prevInfo = null;
            return s;
        }
        const info = { part: m[1], table: Number(m[2]), row: Number(m[3]), col: Number(m[4]), groupKey: s.groupKey };
        if (prevInfo && prevInfo.part === info.part && prevInfo.table === info.table && prevInfo.col === info.col && info.row === prevInfo.row + 1) {
            prevInfo = { ...info, groupKey: prevInfo.groupKey };
            return { ...s, groupKey: prevInfo.groupKey };
        }
        prevInfo = info;
        return s;
    });
}
