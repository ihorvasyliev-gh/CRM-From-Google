// ─── PDF Forms: data model ─────────────────────────────────────
// A template is a flat PDF (no fillable fields, e.g. a Word export) plus a list of
// fields that say what to print where. Coordinates are PDF points with the origin
// at the bottom-left of the page, exactly as pdf-lib draws them; pages are 0-based.

export interface Rect {
    page: number;
    x: number;
    y: number;
    w: number;
    h: number;
}

export type FormFormat = 'pdf' | 'docx';

/** Where a text value is placed inside a Word (.docx) template */
export type DocxTextTarget =
    /** A `{tag}` placeholder anywhere in body, tables, textboxes, headers or footers */
    | { kind: 'tag'; tag: string }
    /** A Word Content Control (`<w:sdt>`) identified by its `<w:id>` or document-order index */
    | { kind: 'sdt'; part: string; sdtId?: string; index: number }
    /** A legacy Word text form field (`FORMTEXT`) identified by its `<w:name>` or document-order index */
    | { kind: 'formText'; part: string; fieldName?: string; index: number }
    /** An empty table cell (or an empty paragraph inside a label cell) in `part` */
    | { kind: 'cell'; part: string; table: number; row: number; cell: number; paragraph?: number }
    /** A blank underscore/dot/date run (e.g. `______` or `__/__/20__`) inside paragraph `paragraph` of `part` */
    | { kind: 'blank'; part: string; paragraph: number; occurrence: number; pattern: string };

/** Where a single checkbox option lives inside a Word (.docx) template */
export type DocxCheckboxTarget =
    /** A Word Content Control checkbox (`<w:sdt>` with `<w14:checkbox>`) */
    | { kind: 'sdtCheckbox'; part: string; sdtId?: string; index: number }
    /** A legacy Word checkbox form field (`<w:ffData><w:checkBox>`) */
    | { kind: 'legacyCheckbox'; part: string; fieldName?: string; index: number }
    /** A Unicode checkbox glyph (`☐`, `□`, `▢`, `[ ]`) or Wingdings box `<w:sym>` in paragraph `paragraph` */
    | { kind: 'symbolCheckbox'; part: string; paragraph: number; occurrence: number; symbol: string; isWingdings?: boolean }
    /** A `{tag}` placeholder that prints the tick/cross mark when ticked, or blank when unticked */
    | { kind: 'tagCheckbox'; tag: string };

export const ZERO_RECT: Rect = { page: 0, x: 0, y: 0, w: 0, h: 0 };

/**
 * Where a field's value comes from: text with `{Column header}` placeholders,
 * optionally with filters: `{Contact Name|first}`, `{Date|dd}`, `{today}`.
 * Plain text without braces is a fixed value.
 */
export type ValueSource = string;

export interface TextField {
    id: string;
    kind: 'text';
    /** Name shown in the editor and the report */
    name: string;
    source: ValueSource;
    rect: Rect;
    /** Largest font size; long values shrink down to MIN_FONT_SIZE to fit */
    fontSize: number;
    multiline: boolean;
    align: 'left' | 'center';
    /** The box is ruled into this many writing lines: text goes between the rules */
    lines?: number;
    /** Where the rules are, as fractions of the box height from the bottom (else evenly spaced) */
    rules?: number[];
    /** For Word (.docx) form templates: where this text value is written */
    docxTarget?: DocxTextTarget;
}

export interface ChoiceOption {
    id: string;
    /** The checkbox's own label as printed on the form */
    label: string;
    rect: Rect;
    /** Spreadsheet answers that tick this box, besides ones that resemble the label */
    aliases: string[];
    /** For Word (.docx) form templates: which checkbox to tick */
    docxTarget?: DocxCheckboxTarget;
}

export interface ChoiceField {
    id: string;
    kind: 'choice';
    name: string;
    /** Usually one column; answers may hold several choices separated by ";" or new lines */
    source: ValueSource;
    /** "Select one option": only the first matching answer is ticked (with a warning) */
    single: boolean;
    options: ChoiceOption[];
}

export type FormField = TextField | ChoiceField;

export interface TemplateSettings {
    mark: 'tick' | 'cross';
    /** Pattern for output file names, same placeholders as field sources */
    fileName: ValueSource;
    /** Underlying blank form file format; omitted on older rows (always PDF) */
    format?: FormFormat;
}

export interface PdfFormTemplate {
    id: string;
    name: string;
    description: string | null;
    pdf_path: string;
    pdf_name: string;
    /** Bumped each time a new revision of the form file replaces the old one */
    revision: number;
    fields: FormField[];
    /** Saved column matches: header in the template → headers seen in other spreadsheets */
    column_aliases: Record<string, string[]>;
    settings: TemplateSettings;
    created_at: string;
    updated_at: string;
}

export type PdfFormTemplateDraft = Pick<PdfFormTemplate, 'name' | 'description' | 'fields' | 'column_aliases' | 'settings'>;

export function templateFormat(template: Pick<PdfFormTemplate, 'pdf_name' | 'settings'>): FormFormat {
    return template.settings.format === 'docx' || /\.docx$/i.test(template.pdf_name) ? 'docx' : 'pdf';
}

export const DEFAULT_SETTINGS: TemplateSettings = { mark: 'tick', fileName: '' };
export const DEFAULT_FONT_SIZE = 10;
export const MIN_FONT_SIZE = 6;

// ─── Layout read from the PDF (not stored; extracted when needed) ────

/** A run of text on one line (words closer together than a column gap) */
export interface Phrase {
    page: number;
    /** Left edge and baseline */
    x: number;
    y: number;
    w: number;
    /** Font size */
    h: number;
    text: string;
}

export interface Checkbox {
    /** "p<page>-<index>", stable only within one extraction */
    id: string;
    rect: Rect;
    label: string;
}

/** A horizontal or vertical table border / cell edge */
export interface Edge {
    page: number;
    /** Horizontal: y is the line, [a, b] the x range. Vertical: x is the line, [a, b] the y range. */
    dir: 'h' | 'v';
    at: number;
    a: number;
    b: number;
}

export interface PdfLayout {
    pages: { w: number; h: number }[];
    phrases: Phrase[];
    checkboxes: Checkbox[];
    edges: Edge[];
}

// ─── Spreadsheet ────────────────────────────────────────────────

/** How a sheet's column names were found (shown to the person so they can correct it) */
export type NamesFrom =
    | { kind: 'row'; row: number; auto: boolean }
    | { kind: 'sheet'; sheet: string; auto: boolean }
    | { kind: 'none' };

export interface SheetData {
    headers: string[];
    rows: string[][];
    /** Spreadsheet row number of each row (for people to find it) */
    rowNumbers?: number[];
    fileName: string;
    /** The sheet (tab) of the workbook these rows come from */
    sheetName?: string;
    /** Indexes into `rows` of rows hidden in Excel (e.g. by a filter) */
    hiddenRows?: number[];
    /** Rows left out: the column names repeated, a lone note or total */
    skippedRows?: number;
    /** Where the column names came from */
    namesFrom?: NamesFrom;
}
