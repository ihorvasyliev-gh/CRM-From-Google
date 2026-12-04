import { useMemo, useState, type ChangeEvent } from 'react';
import { X, Upload, FileSpreadsheet, AlertCircle, Loader2, ClipboardPaste } from 'lucide-react';
import { supabase } from '../lib/supabase';
import {
    parseDelimitedText,
    readXlsxSheets,
    tableToContacts,
    type ParsedContacts,
    type XlsxSheetTable,
} from '../lib/contactImport';
import DialogLayer from './ui/DialogLayer';
import FileDropzone from './ui/FileDropzone';
import { fieldCls } from './ui/styles';
import { errorMessage } from '../lib/errors';

interface OutreachImportModalProps {
    open: boolean;
    listId: string;
    listName: string;
    /** Lower-cased emails already on the list, to preview what is new */
    existingEmails: Set<string>;
    onClose: () => void;
    onImported: (result: { inserted: number; updated: number }) => void;
}

export default function OutreachImportModal({ open, listId, listName, existingEmails, onClose, onImported }: OutreachImportModalProps) {
    const [parsed, setParsed] = useState<ParsedContacts | null>(null);
    const [sheets, setSheets] = useState<XlsxSheetTable[]>([]);
    const [sheetIndex, setSheetIndex] = useState(0);
    const [sourceLabel, setSourceLabel] = useState('');
    const [pasteText, setPasteText] = useState('');
    const [error, setError] = useState('');
    const [reading, setReading] = useState(false);
    const [importing, setImporting] = useState(false);

    const newCount = useMemo(
        () => parsed ? parsed.rows.filter(r => !r.email || !existingEmails.has(r.email)).length : 0,
        [parsed, existingEmails],
    );

    const parseSheetAt = (allSheets: XlsxSheetTable[], idx: number, fileName: string) => {
        const chosen = allSheets[idx];
        if (!chosen) {
            setParsed(null);
            setError('The chosen worksheet is empty.');
            return;
        }
        try {
            setParsed(tableToContacts(chosen.table));
            setSourceLabel(allSheets.length > 1 ? `${fileName} · ${chosen.name}` : fileName);
            setError('');
        } catch (err) {
            setParsed(null);
            setError(errorMessage(err, 'Could not read this worksheet.'));
        }
    };

    async function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        setError('');
        setParsed(null);
        setSheets([]);
        setSheetIndex(0);
        setReading(true);
        try {
            const name = file.name.toLowerCase();
            if (name.endsWith('.xlsx')) {
                const allSheets = await readXlsxSheets(await file.arrayBuffer());
                if (allSheets.length === 0) {
                    throw new Error('The Excel file appears to be empty.');
                }
                setSheets(allSheets);
                // Prefer the first sheet that parses cleanly
                let bestIdx = 0;
                for (let i = 0; i < allSheets.length; i++) {
                    try {
                        tableToContacts(allSheets[i].table);
                        bestIdx = i;
                        break;
                    } catch {
                        // try next sheet
                    }
                }
                setSheetIndex(bestIdx);
                parseSheetAt(allSheets, bestIdx, file.name);
            } else if (name.endsWith('.csv') || name.endsWith('.tsv') || name.endsWith('.txt')) {
                setParsed(tableToContacts(parseDelimitedText(await file.text())));
                setSourceLabel(file.name);
            } else if (name.endsWith('.xls')) {
                throw new Error('Old .xls files are not supported. Open the file in Excel and save it as .xlsx or .csv.');
            } else {
                throw new Error('Please choose an .xlsx or .csv file.');
            }
        } catch (err) {
            setError(errorMessage(err, 'Could not read the file.'));
        } finally {
            setReading(false);
        }
    }

    function handlePastePreview() {
        setError('');
        setParsed(null);
        setSheets([]);
        try {
            setParsed(tableToContacts(parseDelimitedText(pasteText)));
            setSourceLabel('Pasted rows');
        } catch (err) {
            setError(errorMessage(err, 'Could not read the pasted rows.'));
        }
    }

    async function handleImport() {
        if (!parsed || parsed.rows.length === 0) return;
        setImporting(true);
        setError('');
        try {
            const { data, error: rpcError } = await supabase.rpc('import_outreach_contacts', {
                p_list_id: listId,
                p_rows: parsed.rows,
            });
            if (rpcError) throw rpcError;
            onImported({ inserted: data?.inserted ?? 0, updated: data?.updated ?? 0 });
            onClose();
        } catch (err) {
            console.error('Import error:', err);
            setError(errorMessage(err, 'Import failed.'));
        } finally {
            setImporting(false);
        }
    }

    const previewRows = parsed?.rows.slice(0, 5) ?? [];

    return (
        <DialogLayer
            open={open}
            onClose={onClose}
            dismissible={!importing}
            label="Import contacts"
            className="z-100 flex items-center justify-center p-4"
            backdropClassName="bg-background/80 backdrop-blur-xs"
            panelClassName="bg-surface rounded-2xl shadow-float border border-border-subtle w-full max-w-xl overflow-hidden flex flex-col max-h-[90vh]"
        >
            {/* Header */}
            <div className="flex items-center justify-between p-5 border-b border-border-subtle shrink-0">
                <div>
                    <h2 className="text-lg font-bold text-primary">Import contacts</h2>
                    <p className="text-xs text-muted mt-1">
                        Into <span className="font-semibold text-brand-400">{listName}</span> — existing contacts are not duplicated and keep their status and answers
                    </p>
                </div>
                <button
                    type="button"
                    onClick={onClose}
                    disabled={importing}
                    aria-label="Close"
                    className="text-muted hover:text-primary transition-colors p-2 rounded-xl hover:bg-surface disabled:opacity-50"
                >
                    <X size={20} />
                </button>
            </div>

            {/* Body */}
            <div className="p-5 overflow-y-auto custom-scrollbar space-y-4">
                <FileDropzone
                    accept=".xlsx,.csv,.tsv,.txt"
                    onChange={handleFileChange}
                    uploading={reading}
                    disabled={importing}
                    compact={!!parsed}
                    icon={<Upload size={20} />}
                    title={reading ? 'Reading file…' : 'Drop Excel (.xlsx) or CSV here, or click to browse'}
                    hint="Export from IRIS. Needs an Email or Phone column; name, phone and IRIS ID are picked up automatically."
                />

                {sheets.length > 1 && (
                    <div className="flex items-center gap-2">
                        <label htmlFor="outreach-sheet-picker" className="text-xs font-semibold text-muted shrink-0">
                            Worksheet:
                        </label>
                        <select
                            id="outreach-sheet-picker"
                            value={sheetIndex}
                            onChange={e => {
                                const nextIdx = Number(e.target.value);
                                setSheetIndex(nextIdx);
                                parseSheetAt(sheets, nextIdx, sourceLabel.split(' · ')[0] || 'Workbook');
                            }}
                            className={`${fieldCls} text-xs h-8`}
                        >
                            {sheets.map((s, idx) => (
                                <option key={`${s.name}-${idx}`} value={idx}>
                                    {s.name} ({Math.max(0, s.table.length - 1)} rows)
                                </option>
                            ))}
                        </select>
                    </div>
                )}

                <div className="space-y-2">
                    <label htmlFor="outreach-paste" className="block text-xs font-semibold text-muted uppercase tracking-wider">
                        …or paste rows from a spreadsheet (with the header row)
                    </label>
                    <textarea
                        id="outreach-paste"
                        value={pasteText}
                        onChange={e => {
                            setPasteText(e.target.value);
                            if (sourceLabel === 'Pasted rows') setParsed(null);
                        }}
                        rows={4}
                        placeholder={'First Name\tLast Name\tEmail\tPhone\nAnna\tSmith\tanna@example.com\t087 123 4567'}
                        className="w-full bg-surface text-primary text-xs font-mono rounded-xl border border-border-subtle px-3 py-2 focus:outline-hidden focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20 placeholder:text-muted/40"
                    />
                    <button
                        type="button"
                        onClick={handlePastePreview}
                        disabled={!pasteText.trim() || importing}
                        className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-muted hover:text-primary bg-surface-elevated hover:bg-background border border-border-subtle rounded-lg transition-all disabled:opacity-50"
                    >
                        <ClipboardPaste size={12} /> Check pasted rows
                    </button>
                </div>

                {parsed && (
                    <div className="p-4 rounded-xl bg-background border border-border-subtle space-y-3 animate-fadeIn">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="flex items-center gap-2 text-sm font-semibold text-primary">
                                <FileSpreadsheet size={15} className="text-brand-500" /> {sourceLabel}
                            </p>
                            {parsed.detectedColumns && parsed.detectedColumns.length > 0 && (
                                <div className="flex flex-wrap items-center gap-1">
                                    {parsed.detectedColumns.map(col => (
                                        <span key={col} className="text-[10px] font-semibold px-1.5 py-0.5 rounded-md bg-brand-500/10 text-brand-700 dark:text-brand-300">
                                            {col}
                                        </span>
                                    ))}
                                </div>
                            )}
                        </div>
                        <ul className="text-xs text-muted space-y-1">
                            <li><strong className="text-emerald-500">{newCount}</strong> new {newCount === 1 ? 'person' : 'people'} will be added</li>
                            <li><strong className="text-primary">{parsed.rows.length - newCount}</strong> already on the list (only name / phone / IRIS ID refreshed)</li>
                            {(parsed.phoneOnlyCount ?? 0) > 0 && (
                                <li><strong className="text-brand-500">{parsed.phoneOnlyCount}</strong> phone-only {parsed.phoneOnlyCount === 1 ? 'contact' : 'contacts'} (call mode only, no email)</li>
                            )}
                            {parsed.duplicatesInFile > 0 && <li><strong className="text-primary">{parsed.duplicatesInFile}</strong> duplicate rows in the file skipped</li>}
                            {parsed.missingEmail > 0 && <li><strong className="text-orange-400">{parsed.missingEmail}</strong> rows without a valid email or phone skipped</li>}
                        </ul>

                        {previewRows.length > 0 && (
                            <div className="overflow-x-auto rounded-lg border border-border-subtle">
                                <table className="w-full text-[11px]">
                                    <thead className="bg-surface-elevated/60 text-muted">
                                        <tr>
                                            <th className="text-left font-semibold px-2.5 py-1.5">Name</th>
                                            <th className="text-left font-semibold px-2.5 py-1.5">Email</th>
                                            <th className="text-left font-semibold px-2.5 py-1.5">Phone</th>
                                            <th className="text-left font-semibold px-2.5 py-1.5">IRIS ID</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-border-subtle">
                                        {previewRows.map((r, i) => (
                                            <tr key={i} className="bg-surface">
                                                <td className="px-2.5 py-1.5 text-primary font-medium truncate max-w-[130px]">
                                                    {`${r.first_name} ${r.last_name}`.trim() || '—'}
                                                </td>
                                                <td className="px-2.5 py-1.5 text-muted truncate max-w-[150px]">
                                                    {r.email || <span className="italic text-status-requested">Phone only</span>}
                                                </td>
                                                <td className="px-2.5 py-1.5 text-muted tabular-nums whitespace-nowrap">{r.phone || '—'}</td>
                                                <td className="px-2.5 py-1.5 text-muted font-mono">{r.external_ref || '—'}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                                {parsed.rows.length > 5 && (
                                    <p className="px-2.5 py-1 text-[10px] text-muted bg-surface-elevated/40 border-t border-border-subtle">
                                        Showing first 5 of {parsed.rows.length} contacts
                                    </p>
                                )}
                            </div>
                        )}
                    </div>
                )}

                {error && (
                    <div role="alert" className="bg-danger/10 border border-danger/25 text-status-rejected text-sm px-4 py-3 rounded-xl flex items-center gap-3 animate-fadeIn">
                        <AlertCircle size={16} className="shrink-0" />
                        <p>{error}</p>
                    </div>
                )}
            </div>

            {/* Footer */}
            <div className="px-5 py-3.5 border-t border-border-subtle bg-surface-elevated/40 flex justify-end gap-2 shrink-0">
                <button
                    type="button"
                    onClick={onClose}
                    disabled={importing}
                    className="px-5 py-2.5 rounded-xl text-sm font-semibold text-muted hover:text-primary hover:bg-surface border border-transparent transition-all disabled:opacity-50"
                >
                    Cancel
                </button>
                <button
                    type="button"
                    onClick={handleImport}
                    disabled={importing || !parsed || parsed.rows.length === 0}
                    className="px-5 py-2.5 rounded-xl text-sm font-semibold text-white bg-brand-600 hover:bg-brand-500 active:bg-brand-700 shadow-xs shadow-brand-500/20 flex items-center gap-2 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                >
                    {importing ? <><Loader2 size={16} className="animate-spin" /> Importing...</> : <><Upload size={16} /> Import {parsed ? `(${parsed.rows.length})` : ''}</>}
                </button>
            </div>
        </DialogLayer>
    );
}
