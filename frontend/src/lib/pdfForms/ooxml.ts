// ─── Namespace-preserving OOXML parser, walker and serializer ───
// Pure TypeScript (no DOMParser dependency, so it works identically in browsers,
// Web Workers and Node/Vitest) and preserves exact Microsoft Word namespace prefixes,
// attribute order and declarations byte-for-byte on untouched nodes.

export interface XmlElement {
    kind: 'el';
    tag: string;
    attrs: [string, string][];
    children: XmlNode[];
    selfClosing?: boolean;
}

export interface XmlText {
    kind: 'text';
    text: string;
}

export interface XmlRaw {
    kind: 'raw';
    raw: string;
}

export type XmlNode = XmlElement | XmlText | XmlRaw;

export interface XmlDoc {
    nodes: XmlNode[];
    root: XmlElement | null;
}

export function isEl(node: XmlNode | undefined): node is XmlElement {
    return !!node && node.kind === 'el';
}

export function isText(node: XmlNode | undefined): node is XmlText {
    return !!node && node.kind === 'text';
}

/** Local tag name without namespace prefix: "w:tbl" → "tbl", "w14:checkbox" → "checkbox". */
export function localName(tag: string): string {
    const colon = tag.indexOf(':');
    return colon >= 0 ? tag.slice(colon + 1) : tag;
}

export function decodeXmlEntities(raw: string): string {
    if (!raw.includes('&')) return raw;
    return raw.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (full, body: string) => {
        switch (body) {
            case 'amp':
                return '&';
            case 'lt':
                return '<';
            case 'gt':
                return '>';
            case 'quot':
                return '"';
            case 'apos':
                return "'";
            default: {
                const code = body.startsWith('#x') || body.startsWith('#X')
                    ? parseInt(body.slice(2), 16)
                    : parseInt(body.slice(1), 10);
                if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return full;
                return String.fromCodePoint(code);
            }
        }
    });
}

export function escapeXmlText(text: string): string {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function escapeXmlAttr(value: string): string {
    return escapeXmlText(value).replace(/"/g, '&quot;');
}

function parseAttributes(raw: string): [string, string][] {
    const attrs: [string, string][] = [];
    const re = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    for (const m of raw.matchAll(re)) {
        attrs.push([m[1], decodeXmlEntities(m[2] ?? m[3] ?? '')]);
    }
    return attrs;
}

/** Parse an OOXML XML string into a mutable tree. */
export function parseXml(xml: string): XmlDoc {
    const rootNodes: XmlNode[] = [];
    const stack: XmlElement[] = [];
    let i = 0;
    const len = xml.length;

    const pushNode = (node: XmlNode) => {
        const top = stack[stack.length - 1];
        if (top) top.children.push(node);
        else rootNodes.push(node);
    };

    while (i < len) {
        const lt = xml.indexOf('<', i);
        if (lt < 0) {
            if (i < len) pushNode({ kind: 'text', text: decodeXmlEntities(xml.slice(i)) });
            break;
        }
        if (lt > i) {
            pushNode({ kind: 'text', text: decodeXmlEntities(xml.slice(i, lt)) });
        }

        // Comment: <!-- ... -->
        if (xml.startsWith('<!--', lt)) {
            const end = xml.indexOf('-->', lt + 4);
            const stop = end >= 0 ? end + 3 : len;
            pushNode({ kind: 'raw', raw: xml.slice(lt, stop) });
            i = stop;
            continue;
        }

        // CDATA: <![CDATA[ ... ]]>
        if (xml.startsWith('<![CDATA[', lt)) {
            const end = xml.indexOf(']]>', lt + 9);
            const stop = end >= 0 ? end + 3 : len;
            pushNode({ kind: 'raw', raw: xml.slice(lt, stop) });
            i = stop;
            continue;
        }

        // Processing instruction: <? ... ?>
        if (xml.startsWith('<?', lt)) {
            const end = xml.indexOf('?>', lt + 2);
            const stop = end >= 0 ? end + 2 : len;
            pushNode({ kind: 'raw', raw: xml.slice(lt, stop) });
            i = stop;
            continue;
        }

        // DOCTYPE / declaration: <! ... >
        if (xml.startsWith('<!', lt)) {
            const end = xml.indexOf('>', lt + 2);
            const stop = end >= 0 ? end + 1 : len;
            pushNode({ kind: 'raw', raw: xml.slice(lt, stop) });
            i = stop;
            continue;
        }

        // Find end of tag respecting quoted attribute values
        let gt = -1;
        let quote: string | null = null;
        for (let k = lt + 1; k < len; k++) {
            const ch = xml[k];
            if (quote) {
                if (ch === quote) quote = null;
            } else if (ch === '"' || ch === "'") {
                quote = ch;
            } else if (ch === '>') {
                gt = k;
                break;
            }
        }
        if (gt < 0) {
            pushNode({ kind: 'text', text: decodeXmlEntities(xml.slice(lt)) });
            break;
        }

        const inner = xml.slice(lt + 1, gt);
        i = gt + 1;

        // Closing tag: </tag>
        if (inner.startsWith('/')) {
            const closeTag = inner.slice(1).trim();
            // Pop back to matching tag (resilient against rare malformed XML)
            for (let s = stack.length - 1; s >= 0; s--) {
                if (stack[s].tag === closeTag) {
                    stack.length = s;
                    break;
                }
            }
            continue;
        }

        const selfClosing = inner.endsWith('/');
        const body = selfClosing ? inner.slice(0, -1).trimEnd() : inner;
        const spaceIdx = body.search(/[\s\r\n\t]/);
        const tag = spaceIdx < 0 ? body : body.slice(0, spaceIdx);
        const attrRaw = spaceIdx < 0 ? '' : body.slice(spaceIdx + 1);
        const el: XmlElement = {
            kind: 'el',
            tag,
            attrs: attrRaw ? parseAttributes(attrRaw) : [],
            children: [],
            ...(selfClosing ? { selfClosing: true } : {}),
        };
        pushNode(el);
        if (!selfClosing) stack.push(el);
    }

    const root = rootNodes.find(isEl) ?? null;
    return { nodes: rootNodes, root };
}

function serializeNode(node: XmlNode): string {
    if (node.kind === 'raw') return node.raw;
    if (node.kind === 'text') return escapeXmlText(node.text);
    const attrs = node.attrs.length
        ? ' ' + node.attrs.map(([k, v]) => `${k}="${escapeXmlAttr(v)}"`).join(' ')
        : '';
    if (node.children.length === 0 && node.selfClosing) {
        return `<${node.tag}${attrs}/>`;
    }
    return `<${node.tag}${attrs}>${node.children.map(serializeNode).join('')}</${node.tag}>`;
}

export function serializeXml(doc: XmlDoc): string {
    return doc.nodes.map(serializeNode).join('');
}

export function makeEl(tag: string, attrs: [string, string][] = [], children: XmlNode[] = [], selfClosing = false): XmlElement {
    return {
        kind: 'el',
        tag,
        attrs,
        children,
        ...(selfClosing && children.length === 0 ? { selfClosing: true } : {}),
    };
}

export function makeText(text: string): XmlText {
    return { kind: 'text', text };
}

export function cloneNode<T extends XmlNode>(node: T): T {
    if (node.kind === 'text') return { kind: 'text', text: node.text } as T;
    if (node.kind === 'raw') return { kind: 'raw', raw: node.raw } as T;
    return {
        kind: 'el',
        tag: node.tag,
        attrs: node.attrs.map(([k, v]) => [k, v] as [string, string]),
        children: node.children.map(c => cloneNode(c)),
        ...(node.selfClosing ? { selfClosing: true } : {}),
    } as T;
}

export function getAttr(el: XmlElement | undefined, name: string): string | undefined {
    if (!el) return undefined;
    const exact = el.attrs.find(([k]) => k === name);
    if (exact) return exact[1];
    // Fallback by local name when caller passes e.g. "val" for "w:val" or "w14:val"
    if (!name.includes(':')) {
        return el.attrs.find(([k]) => localName(k) === name)?.[1];
    }
    return undefined;
}

export function setAttr(el: XmlElement, name: string, value: string): void {
    const idx = el.attrs.findIndex(([k]) => k === name);
    if (idx >= 0) el.attrs[idx] = [name, value];
    else el.attrs.push([name, value]);
}

export function removeAttr(el: XmlElement, name: string): void {
    el.attrs = el.attrs.filter(([k]) => k !== name);
}

function matchesTag(el: XmlElement, target: string): boolean {
    return target.includes(':') ? el.tag === target : localName(el.tag) === target;
}

export function findChild(el: XmlElement | undefined, tag: string): XmlElement | undefined {
    if (!el) return undefined;
    return el.children.find((c): c is XmlElement => isEl(c) && matchesTag(c, tag));
}

export function findChildren(el: XmlElement | undefined, tag: string): XmlElement[] {
    if (!el) return [];
    return el.children.filter((c): c is XmlElement => isEl(c) && matchesTag(c, tag));
}

export interface WalkOptions {
    /** Skip `<mc:Fallback>` when its parent `<mc:AlternateContent>` also has `<mc:Choice>`. */
    skipFallback?: boolean;
}

/** Whether an `<mc:AlternateContent>` sibling `<mc:Choice>` exists, making `<mc:Fallback>` a duplicate copy. */
function isDuplicateFallback(parent: XmlElement, child: XmlElement): boolean {
    if (localName(child.tag) !== 'Fallback' || localName(parent.tag) !== 'AlternateContent') return false;
    return parent.children.some(c => isEl(c) && localName(c.tag) === 'Choice');
}

/** Depth-first descendants matching `tag` (exact `w:p` or local name `p`). */
export function descendants(root: XmlElement | undefined, tag: string, opts: WalkOptions = {}): XmlElement[] {
    if (!root) return [];
    const out: XmlElement[] = [];
    const visit = (el: XmlElement) => {
        for (const child of el.children) {
            if (!isEl(child)) continue;
            if (opts.skipFallback && isDuplicateFallback(el, child)) continue;
            if (matchesTag(child, tag)) out.push(child);
            visit(child);
        }
    };
    visit(root);
    return out;
}

/** Wingdings / Symbol font hex codes commonly used for an unchecked checkbox square in Word. */
export const WINGDINGS_UNCHECKED_CHARS = new Set(['F0A8', 'F06F', 'F071', '00A8', '006F', '2610', '25A1']);

export function isWingdingsBoxSym(el: XmlElement): boolean {
    if (localName(el.tag) !== 'sym') return false;
    const font = (getAttr(el, 'w:font') ?? getAttr(el, 'font') ?? '').toLowerCase();
    const char = (getAttr(el, 'w:char') ?? getAttr(el, 'char') ?? '').toUpperCase();
    return (font.includes('wingding') || font.includes('symbol') || font.includes('gothic') || font === '') && WINGDINGS_UNCHECKED_CHARS.has(char);
}

const SKIP_TEXT_TAGS = new Set([
    'pPr', 'rPr', 'sdtPr', 'tblPr', 'tblGrid', 'trPr', 'tcPr', 'sectPr',
    'del', 'delText', 'instrText', 'fldChar', 'commentRangeStart', 'commentRangeEnd', 'commentReference',
]);

/** Extract human-readable text from a Word XML subtree (paragraphs separated by `\n`). */
export function wordTextOf(root: XmlElement | undefined, opts: { includeWingdingsBox?: boolean } = {}): string {
    if (!root) return '';
    const chunks: string[] = [];
    const visit = (el: XmlElement) => {
        const ln = localName(el.tag);
        if (SKIP_TEXT_TAGS.has(ln)) return;
        if (ln === 't') {
            for (const c of el.children) if (isText(c)) chunks.push(c.text);
            return;
        }
        if (ln === 'tab') {
            chunks.push(' ');
            return;
        }
        if (ln === 'br' || ln === 'cr') {
            chunks.push('\n');
            return;
        }
        if (opts.includeWingdingsBox && isWingdingsBoxSym(el)) {
            chunks.push('☐');
            return;
        }
        const beforeP = ln === 'p' && chunks.length > 0 && !chunks[chunks.length - 1].endsWith('\n');
        if (beforeP) chunks.push('\n');
        for (const child of el.children) {
            if (!isEl(child)) continue;
            if (isDuplicateFallback(el, child)) continue;
            visit(child);
        }
    };
    visit(root);
    return chunks.join('');
}

/** Create a `<w:r>` run carrying `text` (splitting `\n` into `<w:br/>`) with optional cloned `<w:rPr>`. */
export function makeWordRun(text: string, templateRPr?: XmlElement): XmlElement {
    const children: XmlNode[] = [];
    if (templateRPr) children.push(cloneNode(templateRPr));
    const lines = text.split(/\r?\n/);
    lines.forEach((line, idx) => {
        if (idx > 0) children.push(makeEl('w:br', [], [], true));
        const needsPreserve = line.length > 0 && (/^\s|\s$/.test(line) || line.includes('  '));
        const tAttrs: [string, string][] = needsPreserve ? [['xml:space', 'preserve']] : [];
        children.push(makeEl('w:t', tAttrs, line ? [makeText(line)] : []));
    });
    return makeEl('w:r', [], children);
}

/** Ensure `<w:t>` carries `xml:space="preserve"` whenever its text starts/ends with whitespace. */
export function setWordTText(tEl: XmlElement, text: string): void {
    tEl.children = text ? [makeText(text)] : [];
    tEl.selfClosing = false;
    if (text.length > 0 && (/^\s|\s$/.test(text) || text.includes('  '))) {
        setAttr(tEl, 'xml:space', 'preserve');
    } else {
        removeAttr(tEl, 'xml:space');
    }
}

export interface TextRunSegment {
    run: XmlElement;
    tEl: XmlElement;
    start: number;
    end: number;
    text: string;
}

/**
 * Flatten a paragraph's direct & inline `<w:t>` runs (skipping `<w:sdt>` checkbox content,
 * `<w:del>`, `<w:instrText>`, `<mc:Fallback>`) into character-offset segments.
 */
export function paragraphTextSegments(p: XmlElement, opts: { skipSdt?: boolean } = {}): { text: string; segments: TextRunSegment[] } {
    const segments: TextRunSegment[] = [];
    let offset = 0;
    const visit = (el: XmlElement, currentRun: XmlElement | null) => {
        for (const child of el.children) {
            if (!isEl(child)) continue;
            if (isDuplicateFallback(el, child)) continue;
            const ln = localName(child.tag);
            if (SKIP_TEXT_TAGS.has(ln)) continue;
            if (opts.skipSdt && ln === 'sdt') continue;
            if (ln === 'r') {
                visit(child, child);
            } else if (ln === 't' && currentRun) {
                const str = child.children.filter(isText).map(t => t.text).join('');
                segments.push({ run: currentRun, tEl: child, start: offset, end: offset + str.length, text: str });
                offset += str.length;
            } else if (ln === 'tab' && currentRun) {
                offset += 1;
            } else if ((ln === 'br' || ln === 'cr') && currentRun) {
                offset += 1;
            } else if (ln !== 'p' && ln !== 'tbl') {
                // Recurse into hyperlinks, bookmarks, smartTag, ins, etc.
                visit(child, currentRun);
            }
        }
    };
    visit(p, null);

    // Reconstruct full text keeping tabs/breaks aligned with segment offsets
    let full = '';
    let cursor = 0;
    for (const seg of segments) {
        if (seg.start > cursor) full += ' '.repeat(seg.start - cursor);
        full += seg.text;
        cursor = seg.end;
    }
    return { text: full, segments };
}

/**
 * Replace character range `[start, end)` across a paragraph's `<w:t>` segments with `replacement`.
 * Works cleanly even when Word splits a blank (`______`) or checkbox (`[ ]`) across multiple runs.
 */
export function replaceParagraphRange(segments: TextRunSegment[], start: number, end: number, replacement: string): boolean {
    let applied = false;
    for (const seg of segments) {
        if (seg.end <= start || seg.start >= end) continue;
        const localStart = Math.max(0, start - seg.start);
        const localEnd = Math.min(seg.text.length, end - seg.start);
        const before = seg.text.slice(0, localStart);
        const after = seg.text.slice(localEnd);
        const nextText = applied ? before + after : before + replacement + after;
        applied = true;
        setWordTText(seg.tEl, nextText);
        seg.text = nextText;
    }
    return applied;
}
