// ─── Auto-mapping Word (.docx) form spots to spreadsheet columns ───
// Works equally well for `{placeholder}` templates (e.g. from Word, Documents, or
// "Make a Word template") and plain blank Word forms (tables, blanks, checkboxes, SDTs).

import { newId } from './autoMap';
import { bestOption } from './choice';
import { humanizeTag, type DocxCheckboxSpot, type DocxLayout, type DocxTextSpot } from './docxInspect';
import { parseLooseDate, placeholderFor, sourceColumns } from './source';
import { bigramSimilarity, containment, normalizeText, similarity, splitAnswers } from './text';
import {
    DEFAULT_FONT_SIZE,
    ZERO_RECT,
    type ChoiceField,
    type ChoiceOption,
    type DocxCheckboxTarget,
    type DocxTextTarget,
    type FormField,
    type SheetData,
    type TextField,
} from './types';

const SKIP_HEADERS = /^(id|start time|completion time|last modified time|timestamp|submitted|response id)$/i;
const PERSON_NAME = /^(name|full name|your name)$|\b(contact|person|participant|client|applicant)\b.*\bname\b|\bfull name\b/i;
const FIRST_NAME_RE = /\bfirst\s*name\b|\bforename\b|\bgiven\s*name\b/i;
const LAST_NAME_RE = /\b(last|family)\s*name\b|\bsurname\b/i;
const FULL_NAME_RE = /^(full\s*)?name$|\b(participant|learner|student|client|applicant|contact|person)('?s)?\s+name\b|\bfull\s*name\b/i;
const PHONE_RE = /\b(phone|mobile|tel|telephone|contact\s*number)\b/i;
const EIRCODE_RE = /\beir ?code\b|\bpost ?code\b/i;
const STAFF_RE = /\bstaff\s*(member|name)\b|\bsupport\s*worker\b|^user$|^staffname$/i;
const TODAY_RE = /^today$|^todays?\s*date$|^current\s*date$|\bdate\s*of\s*registration\b|\bregistration\s*date\b/i;
const GENERIC_LABELS = new Set(['yes', 'no', 'other', 'not applicable', 'prefer not to say', 'none', 'dont know']);

/** Standard Documents / CRM `{placeholder}` keys and the spreadsheet headers they naturally match. */
const TAG_SYNONYMS: Record<string, string[]> = {
    firstname: ['First Name', 'Forename', 'Given Name'],
    lastname: ['Last Name', 'Surname', 'Family Name'],
    fullname: ['Full Name', 'Name', 'Participant Name', 'Student Name'],
    email: ['Email', 'Email Address', 'E-mail'],
    phone: ['Phone', 'Phone Number', 'Mobile', 'Mobile Number', 'Telephone'],
    mobilenumber: ['Phone', 'Mobile', 'Mobile Number', 'Phone Number'],
    address: ['Address', 'Postal Address', 'Home Address'],
    eircode: ['Eircode', 'Postcode', 'Post Code'],
    dateofbirth: ['Date of Birth', 'DOB', 'Birth Date'],
    dob: ['Date of Birth', 'DOB', 'Birth Date'],
    coursetitle: ['Course', 'Course Name', 'Course Title'],
    coursedate: ['Course Date', 'Start Date'],
    coursevariant: ['Language', 'Course Variant', 'Variant'],
    registeredat: ['Registered Date', 'Registration Date'],
    courseregistrationdate: ['Registered Date', 'Registration Date'],
    completedat: ['Completion Date', 'Completed Date'],
    startdate: ['Start Date', 'Course Date'],
    enddate: ['End Date'],
    venue: ['Venue', 'Location'],
};

function defaultAliasesForTag(tag: string): string[] {
    const out = new Set<string>();
    const human = humanizeTag(tag);
    if (normalizeText(human) !== normalizeText(tag)) out.add(human);
    const key = tag.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
    for (const syn of TAG_SYNONYMS[key] ?? []) {
        if (normalizeText(syn) !== normalizeText(tag)) out.add(syn);
    }
    return [...out];
}

export function fieldFromTextSpot(spot: DocxTextSpot, sourceOverride?: string): TextField {
    const tag = spot.target.kind === 'tag' ? spot.target.tag : null;
    const rawKey = tag ?? spot.label;
    let source = sourceOverride ?? '';
    if (sourceOverride === undefined) {
        if (STAFF_RE.test(rawKey) || STAFF_RE.test(spot.label)) {
            source = '{user}';
        } else if (TODAY_RE.test(rawKey) || (spot.origin !== 'tag' && /\bregistration\b/i.test(spot.label) && spot.isDate)) {
            source = '{today|date}';
        } else if (tag !== null) {
            source = placeholderFor(tag, PHONE_RE.test(spot.label) ? ['phone'] : []);
        }
    }
    return {
        id: newId('f'),
        kind: 'text',
        name: spot.label,
        source,
        rect: { ...ZERO_RECT },
        fontSize: DEFAULT_FONT_SIZE,
        multiline: Boolean(spot.multiline),
        align: 'left',
        docxTarget: spot.target,
    };
}

export function optionFromCheckboxSpot(spot: DocxCheckboxSpot): ChoiceOption {
    return {
        id: newId('o'),
        label: spot.label,
        rect: { ...ZERO_RECT },
        aliases: [],
        docxTarget: spot.target,
    };
}

/** Group detected Word checkboxes into ChoiceFields. */
function buildCheckboxFields(spots: DocxCheckboxSpot[]): ChoiceField[] {
    const groups = new Map<string, DocxCheckboxSpot[]>();
    for (const spot of spots) {
        const list = groups.get(spot.groupKey);
        if (list) list.push(spot);
        else groups.set(spot.groupKey, [spot]);
    }
    const out: ChoiceField[] = [];
    for (const [, list] of groups) {
        if (list.length === 0) continue;
        const first = list[0];
        const name = first.groupLabel && first.groupLabel !== 'Checkboxes'
            ? first.groupLabel
            : list.slice(0, 3).map(s => s.label).join(' / ');
        out.push({
            id: newId('f'),
            kind: 'choice',
            name: name.slice(0, 56),
            source: '',
            single: list.some(s => s.groupSingle),
            options: list.map(optionFromCheckboxSpot),
        });
    }
    return out;
}

/**
 * Initial field set created immediately when a `.docx` is uploaded (before any spreadsheet is added).
 * - If the `.docx` has `{placeholders}`, those placeholders (plus any native checkboxes) are used
 *   so unrelated empty spacer cells in the document do not clutter the field list.
 * - If the `.docx` has NO `{placeholders}`, all detected blanks, table cells, controls, and
 *   checkboxes are turned into ready-to-map fields.
 */
export function initialDocxFields(layout: DocxLayout): { fields: FormField[]; aliases: Record<string, string[]> } {
    const aliases: Record<string, string[]> = {};
    const primaryTextSpots = layout.hasTags
        ? layout.textSpots.filter(s => s.origin === 'tag')
        : layout.textSpots;

    const textFields: FormField[] = primaryTextSpots.map(spot => {
        const f = fieldFromTextSpot(spot);
        if (spot.target.kind === 'tag') {
            const syns = defaultAliasesForTag(spot.target.tag);
            if (syns.length > 0) aliases[spot.target.tag] = syns;
        }
        return f;
    });

    const choiceFields = buildCheckboxFields(layout.checkboxSpots);
    return { fields: [...textFields, ...choiceFields], aliases };
}

function columnValues(sheet: SheetData, col: number): string[] {
    return sheet.rows.map(r => r[col] ?? '').filter(v => v.trim());
}

function looksLikeDates(values: string[]): boolean {
    const sample = values.slice(0, 200);
    return sample.length > 0 && sample.filter(v => parseLooseDate(v)).length >= sample.length * 0.6;
}

/** Score how well a spreadsheet header fits a Word field (considering tag name, friendly label & synonyms). */
function headerMatchScore(field: TextField, header: string): number {
    const candidates = [field.name];
    if (field.docxTarget?.kind === 'tag') {
        candidates.push(field.docxTarget.tag);
        const key = field.docxTarget.tag.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
        for (const syn of TAG_SYNONYMS[key] ?? []) candidates.push(syn);
    }
    const normH = normalizeText(header);
    let best = 0;
    for (const cand of candidates) {
        if (normalizeText(cand) === normH) return 1.0;
        const sim = similarity(cand, header);
        const inside = containment(cand, header);
        const bi = bigramSimilarity(cand, header);
        let score = sim;
        if (sim >= 0.5 && inside >= 0.75) score = Math.max(score, 0.78 + sim * 0.15);
        if (bi >= 0.85) score = Math.max(score, bi * 0.92);
        if (score > best) best = score;
    }
    return best;
}

export interface DocxAutoMapResult {
    fields: FormField[];
    aliases: Record<string, string[]>;
    summary: { text: number; choice: number; dates: number; unused: string[] };
}

/**
 * Map a Word template's fields to columns of an example spreadsheet.
 * Keeps already-matched fields intact and fills in unmapped / raw-default fields.
 */
export function autoMapDocxFields(
    layout: DocxLayout,
    existingFields: FormField[],
    sheet: SheetData,
    existingAliases: Record<string, string[]> = {},
): DocxAutoMapResult {
    const fields: FormField[] = existingFields.map(f =>
        f.kind === 'choice' ? { ...f, options: f.options.map(o => ({ ...o, aliases: [...o.aliases] })) } : { ...f },
    );
    const aliases: Record<string, string[]> = { ...existingAliases };
    const headerNorms = sheet.headers.map(normalizeText);
    const usedCols = new Set<number>();

    // Mark columns already explicitly bound to a field that matches a real header in this sheet
    const isBoundToSheet = (field: FormField): boolean => {
        const cols = sourceColumns(field.source);
        if (cols.length === 0) return field.source.trim().length > 0; // fixed text or {today}/{user}
        return cols.every(c => {
            const idx = headerNorms.indexOf(normalizeText(c));
            if (idx >= 0) {
                usedCols.add(idx);
                return true;
            }
            return false;
        });
    };

    const alreadyBound = new Set<string>();
    for (const f of fields) {
        if (isBoundToSheet(f)) alreadyBound.add(f.id);
    }

    let mappedText = 0;
    let mappedChoice = 0;
    let mappedDates = 0;

    // 1. Match ChoiceFields (checkbox groups) against spreadsheet columns
    for (const field of fields) {
        if (field.kind !== 'choice' || alreadyBound.has(field.id) || field.options.length === 0) continue;
        const genericGroup = field.options.every(o => GENERIC_LABELS.has(normalizeText(o.label)));

        let bestCol = -1;
        let bestScore = 0;
        sheet.headers.forEach((header, col) => {
            if (usedCols.has(col) || SKIP_HEADERS.test(header.trim())) return;
            const values = columnValues(sheet, col);
            const answers = values.flatMap(splitAnswers);
            if (answers.length === 0) return;

            let matched = 0;
            for (const answer of answers) {
                if (bestOption(answer, field.options)) matched++;
            }
            const ratio = matched / answers.length;
            if (ratio < 0.5) return;

            const headerSim = similarity(field.name, header);
            // Generic Yes/No groups require the question heading to resemble the column header
            if (genericGroup && headerSim < 0.45 && containment(field.name, header) < 0.6) return;

            const score = ratio * 0.7 + headerSim * 0.3;
            if (score > bestScore) {
                bestScore = score;
                bestCol = col;
            }
        });

        if (bestCol >= 0) {
            field.source = placeholderFor(sheet.headers[bestCol]);
            usedCols.add(bestCol);
            alreadyBound.add(field.id);
            mappedChoice++;
        }
    }

    // 2. Special name handling:
    //    a) One "Full Name" column feeding separate First Name & Last Name fields
    const unmappedTexts = () => fields.filter((f): f is TextField => f.kind === 'text' && !alreadyBound.has(f.id));
    const firstField = unmappedTexts().find(f => FIRST_NAME_RE.test(f.name) || (f.docxTarget?.kind === 'tag' && /^first\s*name$/i.test(humanizeTag(f.docxTarget.tag))));
    const lastField = unmappedTexts().find(f => LAST_NAME_RE.test(f.name) || (f.docxTarget?.kind === 'tag' && /^last\s*name$/i.test(humanizeTag(f.docxTarget.tag))));
    const firstHeaderIdx = sheet.headers.findIndex((h, c) => !usedCols.has(c) && FIRST_NAME_RE.test(h));
    const lastHeaderIdx = sheet.headers.findIndex((h, c) => !usedCols.has(c) && LAST_NAME_RE.test(h));

    if (firstField && lastField && (firstHeaderIdx < 0 || lastHeaderIdx < 0)) {
        const fullCol = sheet.headers.findIndex((h, c) => !usedCols.has(c) && PERSON_NAME.test(h.trim()) && columnValues(sheet, c).length > 0);
        if (fullCol >= 0) {
            firstField.source = placeholderFor(sheet.headers[fullCol], ['first']);
            lastField.source = placeholderFor(sheet.headers[fullCol], ['last']);
            alreadyBound.add(firstField.id);
            alreadyBound.add(lastField.id);
            usedCols.add(fullCol);
            mappedText += 2;
        }
    }

    //    b) Separate First Name + Last Name columns feeding a single Full Name field
    const fullField = unmappedTexts().find(f => FULL_NAME_RE.test(f.name) || (f.docxTarget?.kind === 'tag' && /^full\s*name$/i.test(humanizeTag(f.docxTarget.tag))));
    const fullHeaderIdx = sheet.headers.findIndex((h, c) => !usedCols.has(c) && FULL_NAME_RE.test(h.trim()));
    if (fullField && fullHeaderIdx < 0 && firstHeaderIdx >= 0 && lastHeaderIdx >= 0) {
        fullField.source = `${placeholderFor(sheet.headers[firstHeaderIdx])} ${placeholderFor(sheet.headers[lastHeaderIdx])}`;
        alreadyBound.add(fullField.id);
        usedCols.add(firstHeaderIdx);
        usedCols.add(lastHeaderIdx);
        mappedText++;
    }

    // 3. Score all remaining (text field, column) pairs and pick highest-scoring pairs first
    const spotByTargetKey = new Map(layout.textSpots.map(s => [docxTargetKey(s.target), s]));
    const pairs: { field: TextField; col: number; score: number }[] = [];

    for (const field of unmappedTexts()) {
        // Office defaults: Staff / Today
        const rawTag = field.docxTarget?.kind === 'tag' ? field.docxTarget.tag : '';
        if (STAFF_RE.test(field.name) || STAFF_RE.test(rawTag)) {
            field.source = '{user}';
            alreadyBound.add(field.id);
            mappedText++;
            continue;
        }
        if (TODAY_RE.test(field.name) || TODAY_RE.test(rawTag)) {
            field.source = '{today|date}';
            alreadyBound.add(field.id);
            mappedDates++;
            continue;
        }

        sheet.headers.forEach((header, col) => {
            if (usedCols.has(col) || SKIP_HEADERS.test(header.trim())) return;
            if (columnValues(sheet, col).length === 0) return;
            const score = headerMatchScore(field, header);
            if (score >= 0.62) pairs.push({ field, col, score });
        });
    }

    pairs.sort((a, b) => b.score - a.score);
    for (const { field, col } of pairs) {
        if (alreadyBound.has(field.id) || usedCols.has(col)) continue;
        const header = sheet.headers[col];
        const values = columnValues(sheet, col);
        const spot = field.docxTarget ? spotByTargetKey.get(docxTargetKey(field.docxTarget)) : undefined;
        const isDate = Boolean(spot?.isDate) && looksLikeDates(values);
        const isPhone = PHONE_RE.test(header) || PHONE_RE.test(field.name);
        const filters = isPhone ? ['phone'] : isDate ? ['date'] : [];
        field.source = placeholderFor(header, filters);
        alreadyBound.add(field.id);
        usedCols.add(col);
        if (isDate) mappedDates++;
        else mappedText++;
    }

    // 4. Append Eircode to Address if the form has no Eircode field of its own
    const hasEircodeField = fields.some(f => EIRCODE_RE.test(f.name) || (f.kind === 'text' && f.docxTarget?.kind === 'tag' && EIRCODE_RE.test(f.docxTarget.tag)));
    const addressField = fields.find((f): f is TextField => f.kind === 'text' && /\baddress\b/i.test(f.name) && alreadyBound.has(f.id));
    if (!hasEircodeField && addressField) {
        const eircodeCol = sheet.headers.findIndex((h, col) => !usedCols.has(col) && EIRCODE_RE.test(h) && columnValues(sheet, col).length > 0);
        if (eircodeCol >= 0) {
            addressField.source = `${addressField.source}, ${placeholderFor(sheet.headers[eircodeCol], ['new'])}`;
            usedCols.add(eircodeCol);
        }
    }

    const usedNow = new Set(fields.flatMap(f => sourceColumns(f.source)).map(normalizeText));
    const unused = sheet.headers.filter((h, col) => !usedNow.has(normalizeText(h)) && !SKIP_HEADERS.test(h.trim()) && columnValues(sheet, col).length > 0);

    return {
        fields,
        aliases,
        summary: { text: mappedText, choice: mappedChoice, dates: mappedDates, unused },
    };
}

/** Stable identity key for any DocxTextTarget or DocxCheckboxTarget. */
export function docxTargetKey(target: DocxTextTarget | DocxCheckboxTarget): string {
    switch (target.kind) {
        case 'tag':
            return `tag:${target.tag}`;
        case 'tagCheckbox':
            return `tagcb:${target.tag}`;
        case 'sdt':
            return `sdt:${target.part}:${target.sdtId ?? target.index}`;
        case 'sdtCheckbox':
            return `sdtcb:${target.part}:${target.sdtId ?? target.index}`;
        case 'formText':
            return `ft:${target.part}:${target.fieldName ?? target.index}`;
        case 'legacyCheckbox':
            return `lcb:${target.part}:${target.fieldName ?? target.index}`;
        case 'cell':
            return `cell:${target.part}:${target.table}:${target.row}:${target.cell}:${target.paragraph ?? -1}`;
        case 'blank':
            return `blank:${target.part}:${target.paragraph}:${target.occurrence}`;
        case 'symbolCheckbox':
            return `sym:${target.part}:${target.paragraph}:${target.occurrence}:${target.isWingdings ? 'w' : 'u'}`;
    }
}

/** Short plain-English description of where a Word field writes in the `.docx`. */
export function describeDocxTarget(target: DocxTextTarget | DocxCheckboxTarget | undefined): string {
    if (!target) return 'Word field';
    switch (target.kind) {
        case 'tag':
            return `Replaces {${target.tag}} in the Word document`;
        case 'tagCheckbox':
            return `Ticks {${target.tag}} in the Word document`;
        case 'sdt':
            return 'Fills Word content control — keeps your Word font and style';
        case 'formText':
            return 'Fills Word text form field — keeps your Word font and style';
        case 'cell':
            return `Fills table ${target.table + 1}, row ${target.row + 1} — keeps your Word font and style`;
        case 'blank':
            return `Replaces “${target.pattern.slice(0, 18)}” — stays blank for handwriting if empty`;
        case 'sdtCheckbox':
            return 'Word checkbox control';
        case 'legacyCheckbox':
            return 'Word legacy checkbox';
        case 'symbolCheckbox':
            return target.isWingdings ? 'Word box symbol' : `Checkbox “${target.symbol}”`;
    }
}

export interface DocxRevisionResult {
    fields: FormField[];
    kept: number;
    missing: number;
    added: number;
}

/** Carry field mappings forward when uploading a new revision of a `.docx` form. */
export function remapDocxRevision(oldFields: FormField[], newLayout: DocxLayout): DocxRevisionResult {
    const usedTextSpotIds = new Set<string>();
    const usedCbSpotIds = new Set<string>();
    let kept = 0;
    let missing = 0;

    const matchTextSpot = (field: TextField): DocxTextSpot | null => {
        const free = newLayout.textSpots.filter(s => !usedTextSpotIds.has(s.id));
        const target = field.docxTarget;
        if (target?.kind === 'tag') {
            const exact = free.find(s => s.target.kind === 'tag' && s.target.tag === target.tag);
            if (exact) return exact;
            const ci = free.find(s => s.target.kind === 'tag' && normalizeText(s.target.tag) === normalizeText(target.tag));
            if (ci) return ci;
        }
        if (target) {
            const sameKey = free.find(s => docxTargetKey(s.target) === docxTargetKey(target));
            if (sameKey) return sameKey;
        }
        // Fallback by label similarity
        const byLabel = free
            .map(s => ({ s, score: similarity(field.name, s.label) }))
            .filter(x => x.score >= 0.75)
            .sort((a, b) => b.score - a.score)[0];
        return byLabel?.s ?? null;
    };

    const matchCbSpot = (opt: ChoiceOption): DocxCheckboxSpot | null => {
        const free = newLayout.checkboxSpots.filter(s => !usedCbSpotIds.has(s.id));
        if (opt.docxTarget) {
            const sameKey = free.find(s => docxTargetKey(s.target) === docxTargetKey(opt.docxTarget!));
            if (sameKey) return sameKey;
        }
        const byLabel = free
            .map(s => ({ s, score: similarity(opt.label, s.label) }))
            .filter(x => x.score >= 0.8)
            .sort((a, b) => b.score - a.score)[0];
        return byLabel?.s ?? null;
    };

    const nextFields: FormField[] = [];
    for (const f of oldFields) {
        if (f.kind === 'text') {
            const hit = matchTextSpot(f);
            if (hit) {
                usedTextSpotIds.add(hit.id);
                nextFields.push({ ...f, docxTarget: hit.target });
                kept++;
            } else {
                missing++;
            }
        } else {
            const nextOpts: ChoiceOption[] = [];
            for (const o of f.options) {
                if (o.docxTarget?.kind === 'tagCheckbox') {
                    const tagExists = newLayout.tags.includes(o.docxTarget.tag);
                    if (tagExists) nextOpts.push(o);
                    continue;
                }
                const hit = matchCbSpot(o);
                if (hit) {
                    usedCbSpotIds.add(hit.id);
                    nextOpts.push({ ...o, docxTarget: hit.target });
                }
            }
            if (nextOpts.length > 0) {
                nextFields.push({ ...f, options: nextOpts });
                kept++;
            } else {
                missing++;
            }
        }
    }

    // Add newly introduced `{tags}` (if template uses tags) so new placeholders aren't silently dropped
    let added = 0;
    if (newLayout.hasTags) {
        for (const spot of newLayout.textSpots) {
            if (spot.origin === 'tag' && !usedTextSpotIds.has(spot.id)) {
                nextFields.push(fieldFromTextSpot(spot));
                added++;
            }
        }
    }

    return { fields: nextFields, kept, missing, added };
}
