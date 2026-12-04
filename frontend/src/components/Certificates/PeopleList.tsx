import { useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { CaseSensitive, ClipboardPaste, FileSpreadsheet, Table2, Trash2, Users } from 'lucide-react';
import Card from '../ui/Card';
import { Button } from '../ui/Button';
import { inputCls } from '../ui/styles';
import { fieldLabel, isBlankRow, newRow, parsePeople, type PersonRow } from '../../lib/certificates/fields';
import { readClipboard } from '../../lib/certificates/clipboard';
import { bestSheet, readWorkbook, sheetFrom, SHEET_ACCEPT } from '../../lib/pdfForms/excel';
import { showToast } from '../../lib/toast';

interface Props {
    step: number;
    columns: string[];
    rows: PersonRow[];
    onRowsChange: (rows: PersonRow[]) => void;
    /** Edit the people in a table instead (to fix how a name was split) */
    onTable: () => void;
}

/** The people as lines of the box: a first name with a space in it keeps a tab before the surname */
function rowsToText(rows: PersonRow[], columns: string[]): string {
    return rows
        .filter(r => !isBlankRow(r, columns))
        .map(r => {
            const cells = columns.map(c => (r.values[c] ?? '').trim());
            return cells.join(cells[0]?.includes(' ') ? '\t' : ' ').trim();
        })
        .join('\n');
}

function titleCaseToken(word: string): string {
    if (!word) return word;
    // Handle hyphenated names (e.g. MARY-JANE -> Mary-Jane)
    if (word.includes('-')) {
        return word.split('-').map(titleCaseToken).join('-');
    }
    // Handle apostrophe prefixes (e.g. O'BRIEN -> O'Brien, D'ARCY -> D'Arcy)
    if (word.includes("'")) {
        return word.split("'").map(part => {
            if (!part) return part;
            return part[0].toLocaleUpperCase() + part.slice(1).toLocaleLowerCase();
        }).join("'");
    }
    const lower = word.toLocaleLowerCase();
    // Handle Irish/Scottish Mc prefixes (e.g. MCDONALD -> McDonald)
    if (lower.startsWith('mc') && lower.length > 2) {
        return 'Mc' + lower[2].toLocaleUpperCase() + lower.slice(3);
    }
    return lower[0].toLocaleUpperCase() + lower.slice(1);
}

function titleCaseLine(line: string): string {
    // Preserve tabs between columns while title-casing words
    return line
        .split('\t')
        .map(cell => cell.replace(/\S+/g, titleCaseToken))
        .join('\t');
}

function extractNamesFromSheet(headers: string[], rows: string[][]): string[] {
    const norm = headers.map(h => h.trim().toLowerCase());
    const firstIdx = norm.findIndex(h => /^(first\s*name|forename|given\s*name|first)$/.test(h));
    const lastIdx = norm.findIndex(h => /^(last\s*name|surname|family\s*name|last)$/.test(h));
    if (firstIdx >= 0 && lastIdx >= 0) {
        return rows
            .map(r => {
                const f = (r[firstIdx] ?? '').trim();
                const l = (r[lastIdx] ?? '').trim();
                if (!f && !l) return '';
                return f.includes(' ') ? `${f}\t${l}` : `${f} ${l}`.trim();
            })
            .filter(Boolean);
    }
    const fullIdx = norm.findIndex(h => /^(full\s*name|name|student|participant|learner|trainee|attendee|person)$/.test(h) || /\bname\b/.test(h));
    const colIdx = fullIdx >= 0 ? fullIdx : 0;
    return rows.map(r => (r[colIdx] ?? '').trim()).filter(Boolean);
}

/**
 * The people as a plain box, one per line: typed, pasted with Ctrl+V or the right mouse button,
 * or with the button. Underneath, how each line is read (first name, surname).
 */
export default function PeopleList({ step, columns, rows, onRowsChange, onTable }: Props) {
    const [text, setText] = useState(() => rowsToText(rows, columns));
    const [dragging, setDragging] = useState(false);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const split = columns.length > 1;

    const change = (value: string) => {
        setText(value);
        const people = parsePeople(value, columns).map(v => newRow(v));
        onRowsChange(people.length ? people : [newRow()]);
    };

    const paste = async () => {
        const pasted = await readClipboard();
        if (pasted === null) return;
        change(text.trim() ? `${text.replace(/\s+$/, '')}\n${pasted}` : pasted);
    };

    const fixCasing = () => {
        if (!text.trim()) return;
        const formatted = text
            .split(/\r?\n/)
            .map(titleCaseLine)
            .join('\n');
        change(formatted);
        showToast('Updated names to Title Case', 'info');
    };

    const clearList = () => {
        change('');
    };

    const importSpreadsheet = async (file: File) => {
        try {
            const book = await readWorkbook(file);
            const idx = bestSheet(book, ['First Name', 'Last Name', 'Full Name', 'Name']);
            const sheet = sheetFrom(book, idx, ['First Name', 'Last Name', 'Full Name', 'Name']);
            const names = extractNamesFromSheet(sheet.headers, sheet.rows);
            if (names.length === 0) {
                showToast('No names were found in that spreadsheet.', 'error');
                return;
            }
            const joined = names.join('\n');
            change(text.trim() ? `${text.replace(/\s+$/, '')}\n${joined}` : joined);
            showToast(`Imported ${names.length} ${names.length === 1 ? 'name' : 'names'} from ${file.name}`, 'success');
        } catch (err) {
            showToast(err instanceof Error ? err.message : 'Could not read that spreadsheet', 'error');
        }
    };

    const onFilePicked = (e: ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (file) void importSpreadsheet(file);
    };

    const onDrop = (e: DragEvent<HTMLDivElement>) => {
        e.preventDefault();
        setDragging(false);
        const file = e.dataTransfer.files?.[0];
        if (!file) return;
        if (!/\.(xlsx|xls|csv)$/i.test(file.name)) {
            showToast('Drop an Excel (.xlsx) or CSV file to import names.', 'error');
            return;
        }
        void importSpreadsheet(file);
    };

    const people = rows.filter(r => !isBlankRow(r, columns));

    return (
        <Card
            title={`${step}. Who gets a certificate`}
            icon={Users}
            subtitle={people.length === 1 ? '1 person' : `${people.length} people`}
            divided
            action={
                <div className="flex flex-wrap items-center gap-1.5">
                    <input
                        ref={fileInputRef}
                        type="file"
                        accept={SHEET_ACCEPT}
                        onChange={onFilePicked}
                        className="hidden"
                        aria-label="Import names from Excel or CSV"
                    />
                    <Button size="sm" variant="ghost" onClick={() => fileInputRef.current?.click()} title="Import names from an Excel (.xlsx) or CSV file">
                        <FileSpreadsheet size={14} /> <span className="hidden sm:inline">Import</span>
                    </Button>
                    <Button size="sm" variant="ghost" onClick={fixCasing} disabled={!text.trim()} title="Convert ALL CAPS or lowercase names to Title Case">
                        <CaseSensitive size={14} /> <span className="hidden sm:inline">Title Case</span>
                    </Button>
                    {text.trim() && (
                        <Button size="sm" variant="ghost" onClick={clearList} title="Clear all names">
                            <Trash2 size={14} /> <span className="hidden sm:inline">Clear</span>
                        </Button>
                    )}
                    <Button size="sm" onClick={paste}>
                        <ClipboardPaste size={14} /> Paste
                    </Button>
                </div>
            }
        >
            <div
                onDragOver={e => {
                    if (e.dataTransfer.types.includes('Files')) {
                        e.preventDefault();
                        setDragging(true);
                    }
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={onDrop}
                className={`rounded-xl transition-colors ${dragging ? 'ring-2 ring-brand-500 bg-brand-500/5 p-1 -m-1' : ''}`}
            >
                <label htmlFor="cert-people" className="block text-sm text-primary mb-2">
                    One name per line. Copy the names from Excel, an email or a list — or drop an <span className="font-medium">.xlsx / .csv</span> file here.
                </label>
                <textarea
                    id="cert-people"
                    value={text}
                    onChange={e => change(e.target.value)}
                    rows={7}
                    placeholder={'Mary O\'Brien\nJohn Murphy\nOlena Kovalenko'}
                    className={`${inputCls} py-2.5 text-[16px] sm:text-sm leading-relaxed`}
                    spellCheck={false}
                />
            </div>

            {split && people.length > 0 && (
                <div className="mt-3">
                    <p className="text-xs text-muted mb-1.5">How the names are read:</p>
                    <div className="max-h-48 overflow-y-auto rounded-xl border border-border-subtle">
                        <table className="w-full text-sm">
                            <thead className="bg-surface-elevated/60 text-xs text-muted">
                                <tr>
                                    {columns.map(c => <th key={c} scope="col" className="text-left font-semibold px-3 py-1.5">{fieldLabel(c)}</th>)}
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-border-subtle">
                                {people.map(r => (
                                    <tr key={r.id}>
                                        {columns.map(c => <td key={c} className="px-3 py-1.5 text-primary">{r.values[c] || <span className="text-muted">—</span>}</td>)}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                        <span>A surname of two words read wrong?</span>
                        <Button size="xs" variant="ghost" onClick={onTable}>
                            <Table2 size={13} /> Fix it in a table
                        </Button>
                    </div>
                </div>
            )}
        </Card>
    );
}
