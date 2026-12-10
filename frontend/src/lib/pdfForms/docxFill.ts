// ─── Filling Word (.docx) forms from spreadsheet rows ───
// Applies XML-level edits (table cells, underscore blanks, Content Controls, legacy form fields,
// Unicode/Wingdings checkboxes) and `{tag}` placeholders (via docxtemplater), then packages
// separate `.docx` files (or a `.zip`) and/or one combined printable `.docx` with page breaks.

import { describeDocxError, loadDocxLibs, mergeStudentDocs } from '../documentRender';
import { yieldToMain } from '../yieldToMain';
import { BLANK_PATTERN_RE, flatTagParser, SYMBOL_CHECKBOX_RE } from './docxInspect';
import type { RowValues } from './fill';
import type { GenerateOptions, GenerateResult } from './generate';
import { pdfAbortError } from './generateCore';
import {
    cloneNode,
    descendants,
    findChild,
    findChildren,
    getAttr,
    isEl,
    isWingdingsBoxSym,
    localName,
    makeEl,
    makeWordRun,
    paragraphTextSegments,
    parseXml,
    replaceParagraphRange,
    serializeXml,
    setAttr,
    setWordTText,
    wordTextOf,
    type XmlElement,
} from './ooxml';
import type { RowPlan } from './plan';
import type { DocxCheckboxTarget, DocxTextTarget, FormField, TemplateSettings } from './types';

export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

interface PartEdits {
    textEdits: { target: Exclude<DocxTextTarget, { kind: 'tag' }>; text: string }[];
    checkboxEdits: { target: Exclude<DocxCheckboxTarget, { kind: 'tagCheckbox' }>; ticked: boolean }[];
}

function getOrInitPart(map: Map<string, PartEdits>, part: string): PartEdits {
    let entry = map.get(part);
    if (!entry) {
        entry = { textEdits: [], checkboxEdits: [] };
        map.set(part, entry);
    }
    return entry;
}

function isSdtCheckbox(sdt: XmlElement): boolean {
    const pr = findChild(sdt, 'sdtPr');
    return !!pr && descendants(pr, 'checkbox').length > 0;
}

function isTextInputSdt(sdt: XmlElement): boolean {
    if (isSdtCheckbox(sdt)) return false;
    const content = findChild(sdt, 'sdtContent');
    if (!content) return false;
    if (descendants(content, 'tbl', { skipFallback: true }).length > 0 || descendants(content, 'sdt', { skipFallback: true }).length > 0) {
        return false;
    }
    const inner = wordTextOf(content).trim();
    if (/\{[^{}]{1,120}\}/.test(inner)) return false;
    const pr = findChild(sdt, 'sdtPr');
    if (!pr) return false;
    return !!(
        findChild(pr, 'text') ||
        findChild(pr, 'date') ||
        findChild(pr, 'dropDownList') ||
        findChild(pr, 'comboBox') ||
        findChild(pr, 'showingPlcHdr') ||
        findChild(pr, 'alias') ||
        findChild(pr, 'tag')
    );
}

/** Clone `<w:rPr>` while stripping `PlaceholderText` style so filled values don't look greyed out in Word. */
function cleanTemplateRPr(rPr: XmlElement | undefined): XmlElement | undefined {
    if (!rPr) return undefined;
    const copy = cloneNode(rPr);
    copy.children = copy.children.filter(c => {
        if (!isEl(c)) return true;
        if (localName(c.tag) === 'rStyle' && (getAttr(c, 'val') ?? '').toLowerCase() === 'placeholdertext') {
            return false;
        }
        return true;
    });
    return copy.children.length > 0 ? copy : undefined;
}

function firstRPrIn(el: XmlElement): XmlElement | undefined {
    const run = descendants(el, 'r', { skipFallback: true })[0];
    const fromRun = findChild(run, 'rPr');
    if (fromRun) return cleanTemplateRPr(fromRun);
    const pPr = findChild(el, 'pPr') ?? findChild(descendants(el, 'p', { skipFallback: true })[0], 'pPr');
    const fromPPr = findChild(pPr, 'rPr');
    return cleanTemplateRPr(fromPPr);
}

function applySdtText(sdt: XmlElement, text: string): void {
    const pr = findChild(sdt, 'sdtPr');
    if (pr) {
        pr.children = pr.children.filter(c => !(isEl(c) && localName(c.tag) === 'showingPlcHdr'));
    }
    const content = findChild(sdt, 'sdtContent');
    if (!content) return;

    const rPr = firstRPrIn(content);
    const paras = findChildren(content, 'p');
    if (paras.length > 0) {
        const firstP = paras[0];
        const pPr = findChild(firstP, 'pPr');
        firstP.children = [...(pPr ? [pPr] : []), ...(text ? [makeWordRun(text, rPr)] : [])];
        content.children = [firstP];
    } else {
        content.children = text ? [makeWordRun(text, rPr)] : [];
    }
}

function applySdtCheckbox(sdt: XmlElement, ticked: boolean, mark: 'tick' | 'cross'): void {
    const pr = findChild(sdt, 'sdtPr');
    const cb = pr ? descendants(pr, 'checkbox')[0] : undefined;
    const prefix = cb && cb.tag.includes(':') ? cb.tag.slice(0, cb.tag.indexOf(':') + 1) : 'w14:';
    if (cb) {
        let checkedEl = findChild(cb, 'checked');
        if (!checkedEl) {
            checkedEl = makeEl(`${prefix}checked`, [[`${prefix}val`, ticked ? '1' : '0']], [], true);
            cb.children.unshift(checkedEl);
        } else {
            const valKey = checkedEl.attrs.find(([k]) => localName(k) === 'val')?.[0] ?? `${prefix}val`;
            setAttr(checkedEl, valKey, ticked ? '1' : '0');
        }
    }

    const content = findChild(sdt, 'sdtContent');
    if (!content) return;
    const glyph = ticked ? (mark === 'cross' ? '☒' : '☑') : '☐';
    const tEls = descendants(content, 't', { skipFallback: true });
    if (tEls.length > 0) {
        setWordTText(tEls[0], glyph);
        for (let i = 1; i < tEls.length; i++) setWordTText(tEls[i], '');
    } else {
        const rPr = firstRPrIn(content);
        const paras = findChildren(content, 'p');
        if (paras.length > 0) {
            const pPr = findChild(paras[0], 'pPr');
            paras[0].children = [...(pPr ? [pPr] : []), makeWordRun(glyph, rPr)];
        } else {
            content.children = [makeWordRun(glyph, rPr)];
        }
    }
}

function applyLegacyCheckbox(checkBoxEl: XmlElement, ticked: boolean): void {
    const val = ticked ? '1' : '0';
    let checkedEl = findChild(checkBoxEl, 'checked');
    if (!checkedEl) {
        checkedEl = makeEl('w:checked', [['w:val', val]], [], true);
        checkBoxEl.children.push(checkedEl);
    } else {
        const key = checkedEl.attrs.find(([k]) => localName(k) === 'val')?.[0] ?? 'w:val';
        setAttr(checkedEl, key, val);
    }
    const defEl = findChild(checkBoxEl, 'default');
    if (defEl) {
        const key = defEl.attrs.find(([k]) => localName(k) === 'val')?.[0] ?? 'w:val';
        setAttr(defEl, key, val);
    }
}

function applyLegacyFormText(p: XmlElement, beginFldChar: XmlElement, text: string): void {
    // Locate the `<w:r>` containing `beginFldChar`, then walk sibling runs to `separate` and `end`
    const beginRunIdx = p.children.findIndex(c => isEl(c) && descendants(c, 'fldChar').includes(beginFldChar));
    if (beginRunIdx < 0) return;

    let sepIdx = -1;
    let endIdx = -1;
    let depth = 0;
    for (let i = beginRunIdx; i < p.children.length; i++) {
        const node = p.children[i];
        if (!isEl(node)) continue;
        for (const fc of descendants(node, 'fldChar')) {
            const kind = getAttr(fc, 'fldCharType');
            if (kind === 'begin') depth++;
            else if (kind === 'separate' && depth === 1 && sepIdx < 0) sepIdx = i;
            else if (kind === 'end') {
                depth--;
                if (depth === 0) {
                    endIdx = i;
                    break;
                }
            }
        }
        if (endIdx >= 0) break;
    }
    if (endIdx < 0) return;

    let rPr: XmlElement | undefined;
    if (sepIdx >= 0) {
        for (let i = sepIdx + 1; i < endIdx; i++) {
            const node = p.children[i];
            if (isEl(node) && localName(node.tag) === 'r') {
                rPr = cleanTemplateRPr(findChild(node, 'rPr'));
                if (rPr) break;
            }
        }
    }
    if (!rPr) {
        const beginNode = p.children[beginRunIdx];
        if (isEl(beginNode)) rPr = cleanTemplateRPr(findChild(beginNode, 'rPr'));
    }

    const valueRuns = text ? [makeWordRun(text, rPr)] : [];
    if (sepIdx >= 0) {
        p.children.splice(sepIdx + 1, endIdx - sepIdx - 1, ...valueRuns);
    } else {
        const sepRun = makeEl('w:r', [], [makeEl('w:fldChar', [['w:fldCharType', 'separate']], [], true)]);
        p.children.splice(endIdx, 0, sepRun, ...valueRuns);
    }
}

function applyCellText(tc: XmlElement, paragraphIdx: number | undefined, text: string): void {
    const paras = findChildren(tc, 'p');
    const targetIdx = paragraphIdx ?? 0;
    let targetP = paras[targetIdx];
    if (!targetP) {
        targetP = makeEl('w:p', [], []);
        tc.children.push(targetP);
    }

    const rPr = firstRPrIn(targetP) ?? firstRPrIn(tc);
    const pPr = findChild(targetP, 'pPr');
    const existingText = wordTextOf(targetP).trim();
    const onlyBlanks = !existingText || /^[_.\s—–]+$/.test(existingText);

    if (!text) {
        // Leave cell empty (or keep original blank lines untouched when nothing was supplied)
        if (!onlyBlanks) targetP.children = pPr ? [pPr] : [];
        return;
    }

    targetP.children = [...(pPr ? [pPr] : []), makeWordRun(text, rPr)];
    // When replacing a multi-paragraph empty cell (e.g. blank lines inside an address box), drop trailing empty placeholder paragraphs
    if (paragraphIdx === undefined && paras.length > 1) {
        const trailingEmpty = paras.slice(1).every(p => {
            const t = wordTextOf(p).trim();
            return !t || /^[_.\s—–]+$/.test(t);
        });
        if (trailingEmpty) {
            const drop = new Set(paras.slice(1));
            tc.children = tc.children.filter(c => !(isEl(c) && drop.has(c)));
        }
    }
}

function applyXmlEditsToPart(xml: string, edits: PartEdits, mark: 'tick' | 'cross'): string {
    const parsed = parseXml(xml);
    if (!parsed.root) return xml;

    const allSdts = descendants(parsed.root, 'w:sdt', { skipFallback: true });
    const textSdts = allSdts.filter(isTextInputSdt);
    const cbSdts = allSdts.filter(isSdtCheckbox);
    const tables = descendants(parsed.root, 'w:tbl', { skipFallback: true });
    const paragraphs = descendants(parsed.root, 'w:p', { skipFallback: true });

    // Collect legacy form fields in document order
    const legacyTexts: { p: XmlElement; fc: XmlElement; name?: string }[] = [];
    const legacyChecks: { cb: XmlElement; name?: string }[] = [];
    for (const p of paragraphs) {
        for (const fc of descendants(p, 'fldChar', { skipFallback: true })) {
            if (getAttr(fc, 'fldCharType') !== 'begin') continue;
            const ffData = findChild(fc, 'ffData');
            if (!ffData) continue;
            const name = getAttr(findChild(ffData, 'name'), 'val');
            const cb = findChild(ffData, 'checkBox');
            if (cb) legacyChecks.push({ cb, name });
            else if (findChild(ffData, 'textInput')) legacyTexts.push({ p, fc, name });
        }
    }

    // Group inline text/symbol replacements per paragraph so multiple edits in one paragraph apply right-to-left
    const paraBlankEdits = new Map<number, { occ: number; text: string }[]>();
    const paraSymbolEdits = new Map<number, { occ: number; ticked: boolean; symbol: string; isWingdings: boolean }[]>();

    for (const { target, text } of edits.textEdits) {
        if (target.kind === 'sdt') {
            const sdt = (target.sdtId ? allSdts.find(s => (getAttr(findChild(findChild(s, 'sdtPr'), 'id'), 'val') ?? '') === target.sdtId) : undefined)
                ?? textSdts[target.index];
            if (sdt) applySdtText(sdt, text);
        } else if (target.kind === 'formText') {
            const item = (target.fieldName ? legacyTexts.find(x => x.name === target.fieldName) : undefined)
                ?? legacyTexts[target.index];
            if (item) applyLegacyFormText(item.p, item.fc, text);
        } else if (target.kind === 'cell') {
            const tbl = tables[target.table];
            const tr = tbl ? findChildren(tbl, 'tr')[target.row] : undefined;
            const tc = tr ? findChildren(tr, 'tc')[target.cell] : undefined;
            if (tc) applyCellText(tc, target.paragraph, text);
        } else if (target.kind === 'blank') {
            // Empty value keeps the printed blank (`______` / `__/__/20__`) intact for handwriting
            if (!text) continue;
            const list = paraBlankEdits.get(target.paragraph) ?? [];
            list.push({ occ: target.occurrence, text });
            paraBlankEdits.set(target.paragraph, list);
        }
    }

    for (const { target, ticked } of edits.checkboxEdits) {
        if (target.kind === 'sdtCheckbox') {
            const sdt = (target.sdtId ? cbSdts.find(s => (getAttr(findChild(findChild(s, 'sdtPr'), 'id'), 'val') ?? '') === target.sdtId) : undefined)
                ?? cbSdts[target.index];
            if (sdt) applySdtCheckbox(sdt, ticked, mark);
        } else if (target.kind === 'legacyCheckbox') {
            const item = (target.fieldName ? legacyChecks.find(x => x.name === target.fieldName) : undefined)
                ?? legacyChecks[target.index];
            if (item) applyLegacyCheckbox(item.cb, ticked);
        } else if (target.kind === 'symbolCheckbox') {
            const list = paraSymbolEdits.get(target.paragraph) ?? [];
            list.push({ occ: target.occurrence, ticked, symbol: target.symbol, isWingdings: Boolean(target.isWingdings) });
            paraSymbolEdits.set(target.paragraph, list);
        }
    }

    // Apply inline blank replacements right-to-left within each paragraph
    for (const [pIdx, list] of paraBlankEdits) {
        const p = paragraphs[pIdx];
        if (!p) continue;
        const { text: pText, segments } = paragraphTextSegments(p, { skipSdt: true });
        const matches = [...pText.matchAll(BLANK_PATTERN_RE)];
        const ops = list
            .map(({ occ, text }) => {
                const m = matches[occ];
                if (!m || m.index === undefined) return null;
                return { start: m.index, end: m.index + m[0].length, replacement: text.replace(/\r?\n+/g, ', ') };
            })
            .filter((x): x is { start: number; end: number; replacement: string } => x !== null)
            .sort((a, b) => b.start - a.start);
        for (const op of ops) {
            replaceParagraphRange(segments, op.start, op.end, op.replacement);
        }
    }

    // Apply symbol / Wingdings checkbox ticks within each paragraph
    for (const [pIdx, list] of paraSymbolEdits) {
        const p = paragraphs[pIdx];
        if (!p) continue;

        // Wingdings `<w:sym>` checkboxes
        const wingdingOps = list.filter(x => x.isWingdings);
        if (wingdingOps.length > 0) {
            const syms = descendants(p, 'sym', { skipFallback: true }).filter(isWingdingsBoxSym);
            for (const op of wingdingOps) {
                const sym = syms[op.occ];
                if (!sym || !op.ticked) continue;
                const charAttr = sym.attrs.find(([k]) => localName(k) === 'char')?.[0] ?? 'w:char';
                setAttr(sym, charAttr, mark === 'cross' ? 'F0FD' : 'F0FE');
            }
        }

        // Unicode / `[ ]` checkboxes
        const unicodeOps = list.filter(x => !x.isWingdings && x.ticked);
        if (unicodeOps.length > 0) {
            const { text: pText, segments } = paragraphTextSegments(p, { skipSdt: true });
            const matches = [...pText.matchAll(SYMBOL_CHECKBOX_RE)];
            const ops = unicodeOps
                .map(({ occ, symbol }) => {
                    const m = matches[occ];
                    if (!m || m.index === undefined) return null;
                    const replacement = symbol.startsWith('[')
                        ? (mark === 'cross' ? '[✗]' : '[✓]')
                        : (mark === 'cross' ? '☒' : '☑');
                    return { start: m.index, end: m.index + m[0].length, replacement };
                })
                .filter((x): x is { start: number; end: number; replacement: string } => x !== null)
                .sort((a, b) => b.start - a.start);
            for (const op of ops) {
                replaceParagraphRange(segments, op.start, op.end, op.replacement);
            }
        }
    }

    return serializeXml(parsed);
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
    if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength && bytes.buffer instanceof ArrayBuffer) {
        return bytes.buffer;
    }
    return bytes.slice().buffer;
}

/** Fill one copy of a Word (.docx) template for a single row's computed values. */
export async function fillDocxRow(
    template: Uint8Array,
    fields: FormField[],
    values: RowValues,
    settings: TemplateSettings,
): Promise<{ bytes: Uint8Array; warnings: string[] }> {
    const libs = await loadDocxLibs();
    const zip = new libs.PizZip(toArrayBuffer(template));
    const warnings: string[] = [];

    const tagData: Record<string, string> = {};
    let hasTagTarget = false;
    const partEdits = new Map<string, PartEdits>();

    for (const field of fields) {
        const val = values[field.id];
        if (!val) continue;
        if (field.kind === 'text' && val.kind === 'text') {
            const target = field.docxTarget;
            if (!target) continue;
            if (target.kind === 'tag') {
                hasTagTarget = true;
                tagData[target.tag] = val.text;
            } else {
                getOrInitPart(partEdits, target.part).textEdits.push({ target, text: val.text });
            }
        } else if (field.kind === 'choice' && val.kind === 'choice') {
            const tickedSet = new Set(val.ticked);
            for (const opt of field.options) {
                const target = opt.docxTarget;
                if (!target) continue;
                const ticked = tickedSet.has(opt.id);
                if (target.kind === 'tagCheckbox') {
                    hasTagTarget = true;
                    tagData[target.tag] = ticked ? (settings.mark === 'cross' ? '✗' : '✓') : '';
                } else {
                    getOrInitPart(partEdits, target.part).checkboxEdits.push({ target, ticked });
                }
            }
        }
    }

    // 1. Apply XML-level edits (cells, blanks, content controls, legacy fields, checkboxes)
    for (const [part, edits] of partEdits) {
        const file = zip.file(part);
        if (!file) continue;
        const updated = applyXmlEditsToPart(file.asText(), edits, settings.mark);
        zip.file(part, updated);
    }

    // 2. Render `{tag}` placeholders via docxtemplater (only when the template has tag targets)
    if (hasTagTarget) {
        try {
            const doc = new libs.Docxtemplater(zip, {
                paragraphLoop: true,
                linebreaks: true,
                delimiters: { start: '{', end: '}' },
                parser: flatTagParser,
                errorLogging: false,
                nullGetter: () => '',
            });
            doc.render(tagData);
        } catch (err) {
            const failure = new Error(`Could not fill Word placeholders: ${describeDocxError(err)}`);
            Object.assign(failure, { cause: err });
            throw failure;
        }
    }

    const bytes = zip.generate({ type: 'uint8array', compression: 'DEFLATE' }) as Uint8Array;
    return { bytes, warnings };
}

/**
 * Combine multiple rendered copies of the SAME Word template into one printable `.docx` file
 * with page breaks between copies. Reuses shared media/styles/headers once (zero image bloat!),
 * falling back to `mergeStudentDocs` when any row has different header/footer content.
 */
async function combineSameTemplateDocx(buffers: ArrayBuffer[]): Promise<ArrayBuffer> {
    if (buffers.length === 0) throw new Error('No forms to combine');
    if (buffers.length === 1) return buffers[0];

    const libs = await loadDocxLibs();
    const baseZip = new libs.PizZip(buffers[0]);
    const headerFooterParts = baseZip
        .file(/^word\/(header|footer)\d*\.xml$/)
        .map(f => ({ name: f.name, xml: f.asText() }));

    // If any copy's header/footer differs (e.g. a per-person `{fullName}` in a header), isolate per-section headers
    if (headerFooterParts.length > 0) {
        for (let i = 1; i < buffers.length; i++) {
            const other = new libs.PizZip(buffers[i]);
            for (const hf of headerFooterParts) {
                if ((other.file(hf.name)?.asText() ?? '') !== hf.xml) {
                    return mergeStudentDocs(libs, buffers);
                }
            }
        }
    }

    const splitBody = (xml: string) => {
        const open = xml.match(/<w:body(?:\s[^>]*)?>/);
        const bodyEnd = xml.lastIndexOf('</w:body>');
        if (!open || open.index === undefined || bodyEnd < 0) throw new Error('word/document.xml has no body');
        const bodyStart = open.index + open[0].length;
        let insertAt = bodyEnd;
        const lastSect = xml.lastIndexOf('<w:sectPr', bodyEnd);
        if (lastSect >= bodyStart && /^<w:sectPr\b(?:[^>]*\/>|[\s\S]*<\/w:sectPr>)\s*$/.test(xml.slice(lastSect, bodyEnd))) {
            insertAt = lastSect;
        }
        return {
            before: xml.slice(0, bodyStart),
            content: xml.slice(bodyStart, insertAt),
            sectPr: insertAt < bodyEnd ? xml.slice(insertAt, bodyEnd) : '',
            after: xml.slice(bodyEnd),
        };
    };

    const baseDocXml = baseZip.file('word/document.xml')?.asText();
    if (!baseDocXml) throw new Error('word/document.xml has no body');
    const first = splitBody(baseDocXml);

    // If the template itself contains internal section breaks (e.g. portrait + landscape pages), delegate to mergeStudentDocs
    if (first.content.includes('<w:sectPr')) {
        return mergeStudentDocs(libs, buffers);
    }

    const contents: string[] = [first.content];
    for (let i = 1; i < buffers.length; i++) {
        const otherZip = new libs.PizZip(buffers[i]);
        const otherXml = otherZip.file('word/document.xml')?.asText();
        if (!otherXml) throw new Error('word/document.xml has no body');
        contents.push(splitBody(otherXml).content);
    }

    const pageBreakPara = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';

    // Keep bookmarkStart/bookmarkEnd pairs unique per copy
    let nextBookmarkId = 1;
    const bmMap = new Map<string, string>();
    let copyIndex = 0;
    let mergedBody = contents
        .map(chunk => {
            bmMap.clear();
            copyIndex++;
            return chunk.replace(
                /<(w:bookmarkStart|w:bookmarkEnd)\b([^>]*?)\bw:id="(\d+)"([^>]*?)(\/?)>/g,
                (_m, tag: string, before: string, oldId: string, after: string, slash: string) => {
                    let mapped = bmMap.get(oldId);
                    if (!mapped) {
                        mapped = String(nextBookmarkId++);
                        bmMap.set(oldId, mapped);
                    }
                    const nextAfter = tag === 'w:bookmarkStart' && copyIndex > 1
                        ? after.replace(/\bw:name="([^"]+)"/, (_nm, name: string) => `w:name="${name}_${copyIndex}"`)
                        : after;
                    return `<${tag}${before}w:id="${mapped}"${nextAfter}${slash}>`;
                },
            );
        })
        .join(pageBreakPara) + first.sectPr;

    // Deduplicate drawing and content-control IDs across repeated copies so Word never warns
    let nextDocPrId = 1;
    mergedBody = mergedBody.replace(
        /<(wp:docPr|pic:cNvPr)\b([^>]*?)\bid="\d+"/g,
        (_m, tag: string, before: string) => `<${tag}${before}id="${nextDocPrId++}"`,
    );
    let nextSdtId = 1000;
    mergedBody = mergedBody.replace(
        /<w:sdtPr>([\s\S]*?)<\/w:sdtPr>/g,
        (_m, inner: string) => `<w:sdtPr>${inner.replace(/<w:id\b[^>]*\bw:val="\d+"/g, () => `<w:id w:val="${nextSdtId++}"`)}</w:sdtPr>`,
    );

    baseZip.file('word/document.xml', `${first.before}${mergedBody}${first.after}`);
    return baseZip.generate({ type: 'arraybuffer', compression: 'DEFLATE' }) as ArrayBuffer;
}

/** Generate filled Word (.docx) forms for all selected rows: separate (`.docx` / `.zip`) and/or combined `.docx`. */
export async function generateDocxForms(
    template: Uint8Array,
    fields: FormField[],
    settings: TemplateSettings,
    rows: RowPlan[],
    opts: GenerateOptions,
): Promise<GenerateResult> {
    if (opts.signal?.aborted) throw pdfAbortError();
    if (rows.length === 0) return { files: [], warnings: [] };

    const combine = opts.combined && !(opts.separate && rows.length === 1);
    const totalSteps = rows.length + (combine ? 1 : 0);
    let done = 0;
    const step = async () => {
        done++;
        opts.onProgress?.(done, totalSteps);
        if (opts.signal?.aborted) throw pdfAbortError();
        await yieldToMain();
    };

    const files: GenerateResult['files'] = [];
    const warnings: GenerateResult['warnings'] = [];
    const rendered: { name: string; bytes: Uint8Array }[] = [];

    for (const row of rows) {
        const filled = await fillDocxRow(template, fields, row.values, settings);
        rendered.push({ name: row.fileName, bytes: filled.bytes });
        if (filled.warnings.length > 0) {
            warnings.push({ fileName: row.fileName, messages: filled.warnings });
        }
        await step();
    }

    if (opts.separate) {
        if (rendered.length === 1) {
            files.push({
                name: rendered[0].name,
                blob: new Blob([toArrayBuffer(rendered[0].bytes)], { type: DOCX_MIME }),
            });
        } else {
            const { PizZip } = await loadDocxLibs();
            const zip = new PizZip();
            // `.docx` files are already ZIP-compressed; STORE keeps assembly fast
            for (const part of rendered) zip.file(part.name, part.bytes);
            const buffer = zip.generate({ type: 'arraybuffer', compression: 'STORE' }) as ArrayBuffer;
            files.push({
                name: `${opts.baseName}.zip`,
                blob: new Blob([buffer], { type: 'application/zip' }),
            });
        }
    }

    if (combine) {
        const combinedBuffer = await combineSameTemplateDocx(rendered.map(r => toArrayBuffer(r.bytes)));
        await step();
        files.push({
            name: `${opts.baseName} (all ${rows.length}).docx`,
            blob: new Blob([combinedBuffer], { type: DOCX_MIME }),
        });
    }

    return { files, warnings };
}
