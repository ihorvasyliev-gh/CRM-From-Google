import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import {
    AlertTriangle,
    ArrowLeft,
    Braces,
    CheckCircle2,
    CheckSquare,
    Eye,
    FileSpreadsheet,
    FileText,
    FileUp,
    Loader2,
    Plus,
    Redo2,
    Save,
    Search,
    Sparkles,
    Square,
    Type,
    Undo2,
    X,
    ZoomIn,
} from 'lucide-react';
import Card from '../ui/Card';
import { Button } from '../ui/Button';
import Badge from '../ui/Badge';
import Modal from '../ui/Modal';
import FileDropzone from '../ui/FileDropzone';
import { Segmented } from '../ui/Tabs';
import ConfirmDialog from '../ConfirmDialog';
import { calloutCls, fieldCls, labelCls } from '../ui/styles';
import { toast } from '../../lib/toast';
import {
    checkDocxFile,
    DOCX_ACCEPT,
    downloadTemplatePdf,
    useFormUserName,
    useSavePdfFormTemplate,
} from '../../hooks/usePdfForms';
import { newId } from '../../lib/pdfForms/autoMap';
import {
    autoMapDocxFields,
    docxTargetKey,
    fieldFromTextSpot,
    initialDocxFields,
    optionFromCheckboxSpot,
    remapDocxRevision,
} from '../../lib/pdfForms/docxAutoMap';
import { fillDocxRow } from '../../lib/pdfForms/docxFill';
import { inspectDocx, type DocxCheckboxSpot, type DocxLayout, type DocxTextSpot } from '../../lib/pdfForms/docxInspect';
import { AUTO_NAMES, bestSheet, readWorkbook, sheetFrom, SHEET_ACCEPT, type NameSource, type Workbook } from '../../lib/pdfForms/excel';
import type { RowValues } from '../../lib/pdfForms/fill';
import { computeValue, defaultNamePattern, safeFileName, templateColumns } from '../../lib/pdfForms/plan';
import { evaluateSource, matchColumns, sourceColumns, summarizeSource } from '../../lib/pdfForms/source';
import {
    DEFAULT_SETTINGS,
    type ChoiceField,
    type FormField,
    type PdfFormTemplate,
    type SheetData,
    type TemplateSettings,
} from '../../lib/pdfForms/types';
import DocxPreviewCanvas from './DocxPreviewCanvas';
import DocxPreviewModal from './DocxPreviewModal';
import FieldInspector from './FieldInspector';
import NameSetting from './NameSetting';
import SheetPicker from './SheetPicker';
import { useTemplateHistory } from './useTemplateHistory';

interface WordTemplateEditorProps {
    template: PdfFormTemplate | null;
    initialFile?: File | null;
    onBack: () => void;
    onChooseAnother?: () => void;
    onSaved: (template: PdfFormTemplate) => void;
}

type Panel = 'fields' | 'sheet' | 'about';

export default function WordTemplateEditor({
    template,
    initialFile = null,
    onBack,
    onChooseAnother,
    onSaved,
}: WordTemplateEditorProps) {
    const [name, setName] = useState(template?.name ?? '');
    const [description, setDescription] = useState(template?.description ?? '');
    const [settings, setSettings] = useState<TemplateSettings>(() => ({
        ...(template?.settings ?? DEFAULT_SETTINGS),
        format: 'docx',
    }));
    const [aliases, setAliases] = useState<Record<string, string[]>>(template?.column_aliases ?? {});
    const [docxBytes, setDocxBytes] = useState<Uint8Array | null>(null);
    const [pendingFile, setPendingFile] = useState<File | null>(initialFile);
    const [layout, setLayout] = useState<DocxLayout | null>(null);
    const [loadingDoc, setLoadingDoc] = useState(true);
    const [docError, setDocError] = useState<string | null>(null);
    const [pageCount, setPageCount] = useState<number>(0);

    // Example spreadsheet state
    const [sampleBook, setSampleBook] = useState<Workbook | null>(null);
    const [sampleSheet, setSampleSheet] = useState(0);
    const [sampleNames, setSampleNames] = useState<NameSource>(AUTO_NAMES);
    const sample = useMemo<SheetData | null>(
        () => (sampleBook ? sheetFrom(sampleBook, sampleSheet, [], sampleNames) : null),
        [sampleBook, sampleSheet, sampleNames],
    );
    const [sampleRow, setSampleRow] = useState(0);

    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [panel, setPanel] = useState<Panel>('fields');
    const [fieldSearch, setFieldSearch] = useState('');
    const [zoom, setZoom] = useState<'fit' | number>('fit');
    const [showValues, setShowValues] = useState(true);
    const [dirty, setDirty] = useState(Boolean(initialFile));
    const [confirmLeave, setConfirmLeave] = useState(false);
    const [addSpotOpen, setAddSpotOpen] = useState(false);
    const [revisionBusy, setRevisionBusy] = useState(false);
    const [report, setReport] = useState<{ text: number; choice: number; dates: number; unused: string[] } | null>(null);
    const [previewModal, setPreviewModal] = useState<{ bytes: Uint8Array | null; warnings: string[]; error: string | null } | null>(null);
    const [liveBytes, setLiveBytes] = useState<Uint8Array | null>(null);
    const [step, setStep] = useState<'sample' | 'edit'>(template ? 'edit' : 'sample');
    const nameTouched = useRef(!!template);

    const save = useSavePdfFormTemplate();
    const userName = useFormUserName();

    const {
        present: fields,
        canUndo,
        canRedo,
        commit: change,
        reset: resetFields,
        undo,
        redo,
    } = useTemplateHistory<FormField[]>(template?.fields ?? [], {
        onChange: () => setDirty(true),
        bindShortcuts: true,
    });

    // Load & inspect initial `.docx` (either newly uploaded file or existing saved template)
    useEffect(() => {
        let cancelled = false;
        setLoadingDoc(true);
        setDocError(null);

        (async () => {
            let bytes: Uint8Array;
            let fileName: string;
            if (initialFile) {
                bytes = new Uint8Array(await initialFile.arrayBuffer());
                fileName = initialFile.name;
            } else if (template) {
                bytes = await downloadTemplatePdf(template.pdf_path);
                fileName = template.pdf_name;
            } else {
                setLoadingDoc(false);
                return;
            }
            const inspected = await inspectDocx(bytes, fileName);
            if (cancelled) return;
            setDocxBytes(bytes);
            setLayout(inspected);
            if (!template) {
                const init = initialDocxFields(inspected);
                resetFields(init.fields);
                setAliases(init.aliases);
                if (!nameTouched.current) {
                    setName(inspected.title || fileName.replace(/\.docx$/i, '').replace(/[_-]+/g, ' ').trim());
                }
            }
            setLoadingDoc(false);
        })().catch((err: unknown) => {
            if (cancelled) return;
            setDocError(err instanceof Error ? err.message : 'Could not read this Word file.');
            setLoadingDoc(false);
        });

        return () => {
            cancelled = true;
        };
    }, [initialFile, template, resetFields]);

    // Warn before closing tab with unsaved changes
    useEffect(() => {
        if (!dirty) return;
        const warn = (e: BeforeUnloadEvent) => {
            e.preventDefault();
            e.returnValue = '';
        };
        window.addEventListener('beforeunload', warn);
        return () => window.removeEventListener('beforeunload', warn);
    }, [dirty]);

    const updateField = useCallback(
        (field: FormField) => change(prev => prev.map(f => (f.id === field.id ? field : f))),
        [change],
    );
    const selected = fields.find(f => f.id === selectedId) ?? null;

    const columns = useMemo(() => {
        const used = fields.flatMap(f => sourceColumns(f.source));
        return [...new Set([...(sample?.headers ?? []), ...used])];
    }, [fields, sample]);

    const columnMatches = useMemo(
        () => matchColumns(templateColumns(fields, settings), sample?.headers ?? [], aliases),
        [fields, settings, sample, aliases],
    );

    const missingColumns = useMemo(
        () => (sample ? [...columnMatches.values()].filter(m => m.index === null).map(m => m.wanted) : []),
        [columnMatches, sample],
    );

    // Live filled `.docx` preview whenever sample row, mappings, or settings change
    useEffect(() => {
        if (!docxBytes) {
            setLiveBytes(null);
            return;
        }
        if (!showValues || !sample || !sample.rows[sampleRow] || fields.length === 0) {
            setLiveBytes(docxBytes);
            return;
        }

        let cancelled = false;
        const timer = window.setTimeout(() => {
            const row = sample.rows[sampleRow] ?? [];
            const ctx = {
                row,
                rowNumber: sample.rowNumbers?.[sampleRow] ?? sampleRow + 2,
                columns: columnMatches,
                user: userName,
            };
            const values: RowValues = {};
            for (const f of fields) {
                values[f.id] = computeValue(f, ctx).value;
            }
            fillDocxRow(docxBytes, fields, values, settings)
                .then(res => {
                    if (!cancelled) setLiveBytes(res.bytes);
                })
                .catch(() => {
                    if (!cancelled) setLiveBytes(docxBytes);
                });
        }, 180);

        return () => {
            cancelled = true;
            window.clearTimeout(timer);
        };
    }, [docxBytes, showValues, sample, sampleRow, fields, columnMatches, userName, settings]);

    // Spots in the `.docx` not yet added to `fields` (offered under "+ Add field")
    const usedTargetKeys = useMemo(() => {
        const keys = new Set<string>();
        for (const f of fields) {
            if (f.kind === 'text' && f.docxTarget) keys.add(docxTargetKey(f.docxTarget));
            else if (f.kind === 'choice') {
                for (const o of f.options) if (o.docxTarget) keys.add(docxTargetKey(o.docxTarget));
            }
        }
        return keys;
    }, [fields]);

    const unusedTextSpots = useMemo(
        () => (layout?.textSpots ?? []).filter(s => !usedTargetKeys.has(docxTargetKey(s.target))),
        [layout, usedTargetKeys],
    );

    const unusedCheckboxGroups = useMemo(() => {
        const unused = (layout?.checkboxSpots ?? []).filter(s => !usedTargetKeys.has(docxTargetKey(s.target)));
        const map = new Map<string, DocxCheckboxSpot[]>();
        for (const s of unused) {
            const list = map.get(s.groupKey);
            if (list) list.push(s);
            else map.set(s.groupKey, [s]);
        }
        return [...map.values()];
    }, [layout, usedTargetKeys]);

    // ─── Actions ────────────────────────────────────────────────
    const autoSetup = useCallback(
        (sheet: SheetData | null = sample) => {
            if (!layout || !sheet) return;
            const res = autoMapDocxFields(layout, fields, sheet, aliases);
            const totalMapped = res.summary.text + res.summary.choice + res.summary.dates;
            if (totalMapped === 0) {
                toast.info('No more columns could be matched automatically. Click any field to choose its column.');
                return;
            }
            change(() => res.fields);
            setAliases(res.aliases);
            setReport(res.summary);
        },
        [layout, sample, fields, aliases, change],
    );

    const pickSample = async (e: ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        try {
            const book = await readWorkbook(file);
            const index = bestSheet(book);
            const sheet = sheetFrom(book, index);
            if (sheet.headers.length === 0) throw new Error('This spreadsheet looks empty.');
            if (sheet.rows.length === 0 && book.sheets.length === 1) {
                throw new Error('This spreadsheet has column names but no rows of answers under them.');
            }
            setSampleBook(book);
            setSampleSheet(index);
            setSampleNames(AUTO_NAMES);
            setSampleRow(0);
            if (step === 'sample') {
                if (book.sheets.length === 1) {
                    autoSetup(sheet);
                    setStep('edit');
                }
            } else {
                toast.success(`${sheet.rows.length} rows, ${sheet.headers.length} columns`);
            }
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not read the spreadsheet');
        }
    };

    const chooseSampleSheet = (index: number, nextNames: NameSource = AUTO_NAMES) => {
        setSampleSheet(index);
        setSampleNames(nextNames);
        setSampleRow(0);
    };

    const pickRevision = async (e: ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        const problem = checkDocxFile(file);
        if (problem) return toast.error(problem);
        setRevisionBusy(true);
        try {
            const bytes = new Uint8Array(await file.arrayBuffer());
            const nextLayout = await inspectDocx(bytes, file.name);
            const remapped = remapDocxRevision(fields, nextLayout);
            setDocxBytes(bytes);
            setLayout(nextLayout);
            setPendingFile(file);
            change(() => remapped.fields);
            const parts = [
                `kept ${remapped.kept} field${remapped.kept === 1 ? '' : 's'}`,
                remapped.added ? `added ${remapped.added} new` : '',
                remapped.missing ? `${remapped.missing} no longer in the file` : '',
            ].filter(Boolean);
            toast.info(`Updated Word file: ${parts.join(', ')}. Check the preview, then save.`);
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not read the new Word file');
        } finally {
            setRevisionBusy(false);
        }
    };

    const addTextSpot = (spot: DocxTextSpot) => {
        const created = fieldFromTextSpot(spot);
        change(prev => [...prev, created]);
        setSelectedId(created.id);
        setAddSpotOpen(false);
    };

    const addCheckboxGroup = (spots: DocxCheckboxSpot[]) => {
        const first = spots[0];
        if (!first) return;
        const field: ChoiceField = {
            id: newId('f'),
            kind: 'choice',
            name: first.groupLabel && first.groupLabel !== 'Checkboxes' ? first.groupLabel : spots.slice(0, 3).map(s => s.label).join(' / '),
            source: '',
            single: spots.some(s => s.groupSingle),
            options: spots.map(optionFromCheckboxSpot),
        };
        change(prev => [...prev, field]);
        setSelectedId(field.id);
        setAddSpotOpen(false);
    };

    const runPreview = async () => {
        if (!docxBytes) return;
        setPreviewModal({ bytes: null, warnings: [], error: null });
        try {
            const row = sample?.rows[sampleRow] ?? [];
            const values: RowValues = Object.fromEntries(
                fields.map(f => {
                    if (!sample) {
                        return [
                            f.id,
                            f.kind === 'text'
                                ? { kind: 'text' as const, text: f.name }
                                : { kind: 'choice' as const, ticked: f.options.slice(0, 1).map(o => o.id) },
                        ];
                    }
                    return [
                        f.id,
                        computeValue(f, {
                            row,
                            rowNumber: sample.rowNumbers?.[sampleRow] ?? sampleRow + 2,
                            columns: columnMatches,
                            user: userName,
                        }).value,
                    ];
                }),
            );
            const filled = await fillDocxRow(docxBytes, fields, values, settings);
            setPreviewModal({ bytes: filled.bytes, warnings: filled.warnings, error: null });
        } catch (err) {
            setPreviewModal({ bytes: null, warnings: [], error: err instanceof Error ? err.message : String(err) });
        }
    };

    const doSave = () => {
        if (!name.trim()) return toast.error('Please give the form a name (top of the right-hand panel).');
        if (!template && !pendingFile) return toast.error('Upload the Word (.docx) form first.');
        save.mutate(
            {
                id: template?.id,
                draft: {
                    name,
                    description,
                    fields,
                    column_aliases: aliases,
                    settings: { ...settings, format: 'docx' },
                },
                pdf: pendingFile ?? undefined,
            },
            {
                onSuccess: saved => {
                    toast.success('Saved. The Word form is ready to fill in.');
                    setDirty(false);
                    setPendingFile(null);
                    onSaved(saved);
                },
                onError: err => toast.error(err.message),
            },
        );
    };

    const rememberColumn = (wanted: string, header: string) => {
        setAliases(prev => ({ ...prev, [wanted]: [...new Set([...(prev[wanted] ?? []), header])] }));
        setDirty(true);
    };

    const back = () => (dirty ? setConfirmLeave(true) : onBack());
    const extraSpotCount = unusedTextSpots.length + unusedCheckboxGroups.length;

    return (
        <div className="space-y-4">
            <div className="sm:sticky sm:top-14 z-10 -mx-2 px-2 py-2 flex flex-wrap items-center gap-2 bg-background/98">
                <Button variant="ghost" onClick={back}>
                    <ArrowLeft size={15} /> Back to all forms
                </Button>
                <div className="flex items-center gap-2 flex-1 min-w-[10rem]">
                    <Badge tone="info" icon={<FileText size={11} />}>Word</Badge>
                    <h2 className="text-base font-semibold text-primary tracking-tight truncate">
                        {template ? `Set up “${template.name}”` : 'Add a new Word form'}
                        {dirty && <span className="ml-2 text-xs font-medium text-status-requested">unsaved</span>}
                    </h2>
                </div>
                {step === 'edit' && (
                    <>
                        <Button variant="ghost" onClick={undo} disabled={!canUndo} title="Undo (Ctrl+Z)">
                            <Undo2 size={15} /> Undo
                        </Button>
                        <Button variant="ghost" onClick={redo} disabled={!canRedo} title="Redo (Ctrl+Shift+Z)">
                            <Redo2 size={15} /> Redo
                        </Button>
                        {template && (
                            <label
                                title="The Word form was updated? Upload the new .docx: your column mappings carry over"
                                className={`inline-flex items-center gap-1.5 h-9 px-3.5 text-xs font-semibold rounded-xl border border-border-subtle bg-surface hover:bg-surface-elevated cursor-pointer ${revisionBusy ? 'opacity-60 pointer-events-none' : ''}`}
                            >
                                {revisionBusy ? <Loader2 size={15} className="animate-spin" /> : <FileUp size={15} />} New version of the Word file
                                <input type="file" accept={DOCX_ACCEPT} className="hidden" onChange={pickRevision} />
                            </label>
                        )}
                        <Button onClick={runPreview} disabled={!docxBytes}>
                            <Eye size={15} /> Preview
                        </Button>
                        <Button variant="primary" onClick={doSave} loading={save.isPending} disabled={!docxBytes || loadingDoc}>
                            <Save size={15} /> Save
                        </Button>
                    </>
                )}
            </div>

            {!template && <WordSetupSteps step={step} />}

            {layout?.tagSyntaxError && (
                <div className={`${calloutCls.warning} text-xs p-3 flex items-start gap-2`}>
                    <AlertTriangle size={15} className="shrink-0 mt-0.5 text-status-requested" />
                    <span>
                        <b>Heads up:</b> A placeholder in this Word document has a syntax issue ({layout.tagSyntaxError}). Fix any unclosed <code className="font-mono">{'{'}</code> in Word if a placeholder isn&apos;t listed below.
                    </span>
                </div>
            )}

            {step === 'sample' ? (
                <Card title="An example spreadsheet" icon={FileSpreadsheet} subtitle="Optional, but it links every column to your Word document for you">
                    <div className="grid gap-5 md:grid-cols-[240px_minmax(0,1fr)] items-start">
                        <div className="rounded-xl bg-surface-elevated/60 p-2.5 flex flex-col items-center gap-2">
                            {docError ? (
                                <p className={`${calloutCls.danger} text-xs p-2`}>{docError}</p>
                            ) : loadingDoc || !docxBytes || !layout ? (
                                <p className="flex items-center gap-2 text-xs text-muted py-16">
                                    <Loader2 size={15} className="animate-spin" /> Reading the Word file…
                                </p>
                            ) : (
                                <>
                                    <div className="w-full max-h-[300px] overflow-hidden rounded-lg">
                                        <DocxPreviewCanvas bytes={docxBytes} zoom="fit" maxPages={1} onPages={setPageCount} />
                                    </div>
                                    <p className="text-xs text-muted text-center">
                                        {pageCount > 0 ? `${pageCount} page${pageCount === 1 ? '' : 's'} · ` : ''}
                                        {layout.hasTags
                                            ? `${layout.tags.length} placeholder${layout.tags.length === 1 ? '' : 's'} found`
                                            : `${layout.textSpots.length} blank${layout.textSpots.length === 1 ? '' : 's'} found`}
                                        {layout.checkboxSpots.length > 0
                                            ? ` · ${layout.checkboxSpots.length} checkbox${layout.checkboxSpots.length === 1 ? '' : 'es'}`
                                            : ''}
                                    </p>
                                </>
                            )}
                        </div>
                        <div className="space-y-3">
                            <p className="text-sm text-primary">
                                Choose a spreadsheet with the kind of answers this Word document will be filled with: one row per person or group, with a title over each column.
                            </p>
                            <ul className="space-y-1 text-xs text-muted">
                                <li className="flex items-start gap-1.5">
                                    <CheckCircle2 size={13} className="text-status-confirmed shrink-0 mt-0.5" />
                                    {layout?.hasTags
                                        ? 'Each {placeholder} in your Word document is matched to its column automatically'
                                        : 'Blank table cells, underscore lines and form fields are matched to matching columns'}
                                </li>
                                <li className="flex items-start gap-1.5">
                                    <CheckCircle2 size={13} className="text-status-confirmed shrink-0 mt-0.5" />
                                    Your Word fonts, logos, tables and formatting stay intact
                                </li>
                                <li className="flex items-start gap-1.5">
                                    <CheckCircle2 size={13} className="text-status-confirmed shrink-0 mt-0.5" />
                                    The spreadsheet stays in your browser: nothing is uploaded
                                </li>
                            </ul>
                            <FileDropzone
                                accept={SHEET_ACCEPT}
                                onChange={pickSample}
                                disabled={loadingDoc || !layout}
                                title={layout ? 'Drop the spreadsheet here or click to browse' : 'Reading the Word file…'}
                                hint="It stays in your browser: nothing is uploaded"
                            />
                            {sampleBook && sample && (
                                <div className="space-y-3 rounded-xl border border-brand-500/30 bg-brand-500/5 p-3">
                                    <p className="text-sm font-semibold text-primary">
                                        {sampleBook.fileName}: check that this is the sheet with the answers
                                    </p>
                                    <SheetPicker
                                        key={`${sampleBook.fileName}-${sampleSheet}`}
                                        workbook={sampleBook}
                                        sheetIndex={sampleSheet}
                                        names={sampleNames}
                                        sheet={sample}
                                        onSheet={i => chooseSampleSheet(i)}
                                        onNames={n => chooseSampleSheet(sampleSheet, n)}
                                        preview
                                    />
                                    <Button
                                        variant="primary"
                                        onClick={() => {
                                            autoSetup(sample);
                                            setStep('edit');
                                        }}
                                        disabled={!layout || sample.rows.length === 0}
                                    >
                                        <Sparkles size={14} /> Set up the fields from this sheet
                                    </Button>
                                    {sample.rows.length === 0 && (
                                        <p className="text-xs text-muted">This sheet has no rows of answers. Choose another sheet above.</p>
                                    )}
                                </div>
                            )}
                            <div className="flex flex-wrap items-center gap-2">
                                <Button variant="ghost" onClick={() => setStep('edit')} disabled={loadingDoc || !layout}>
                                    {layout?.hasTags
                                        ? 'Skip: use the placeholders as they are'
                                        : 'I have no spreadsheet: skip, I’ll match the fields myself'}
                                </Button>
                                {onChooseAnother && (
                                    <Button variant="ghost" onClick={onChooseAnother}>
                                        Choose another file
                                    </Button>
                                )}
                            </div>
                        </div>
                    </div>
                </Card>
            ) : (
                <>
                    {report && (
                        <section className={`${calloutCls.success} relative p-4 pr-10`} aria-label="Set-up summary">
                            <button
                                type="button"
                                onClick={() => setReport(null)}
                                aria-label="Hide"
                                className="absolute top-2.5 right-2.5 p-1.5 text-muted hover:text-primary rounded-lg"
                            >
                                <X size={15} />
                            </button>
                            <p className="text-sm font-semibold text-primary flex items-center gap-2">
                                <CheckCircle2 size={16} className="text-status-confirmed" />
                                Matched {report.text} text field{report.text === 1 ? '' : 's'}
                                {report.dates ? `, ${report.dates} date${report.dates === 1 ? '' : 's'}` : ''}
                                {report.choice ? ` and ${report.choice} checkbox question${report.choice === 1 ? '' : 's'}` : ''} to your spreadsheet.
                            </p>
                            <p className="mt-1.5 text-xs text-primary">
                                Check the live Word preview on the left. Click any field on the right to adjust its column or filter, then click <b>Save</b>.
                            </p>
                            {report.unused.length > 0 && (
                                <p className="mt-2 text-xs text-muted">
                                    Columns not used on this Word form: {report.unused.slice(0, 8).join(' · ')}
                                    {report.unused.length > 8 ? ` +${report.unused.length - 8} more` : ''}
                                </p>
                            )}
                        </section>
                    )}

                    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_380px] items-start">
                        {/* Left: Live Word Preview */}
                        <Card flush className="overflow-hidden">
                            <div className="flex flex-wrap items-center gap-2 px-3 py-2.5 border-b border-border-subtle">
                                <span className="text-xs font-semibold text-primary flex items-center gap-1.5">
                                    <FileText size={14} className="text-brand-500" />
                                    {showValues && sample ? 'Live preview (filled with example row)' : 'Word document preview'}
                                </span>
                                {extraSpotCount > 0 && (
                                    <Button size="sm" variant="brand-soft" onClick={() => setAddSpotOpen(true)}>
                                        <Plus size={13} /> Add field ({extraSpotCount})
                                    </Button>
                                )}
                                <div className="ml-auto flex flex-wrap items-center gap-2.5">
                                    <label className="inline-flex items-center gap-1 text-xs text-muted">
                                        <ZoomIn size={13} aria-hidden="true" />
                                        <select
                                            aria-label="Page zoom"
                                            value={zoom}
                                            onChange={e => setZoom(e.target.value === 'fit' ? 'fit' : Number(e.target.value))}
                                            className="h-7 px-1.5 rounded-lg bg-surface border border-border-subtle text-xs font-semibold text-primary cursor-pointer"
                                        >
                                            <option value="fit">Fit</option>
                                            {[75, 100, 125, 150].map(pct => (
                                                <option key={pct} value={pct}>{pct}%</option>
                                            ))}
                                        </select>
                                    </label>
                                    {sample && (
                                        <label className="flex items-center gap-1.5 text-xs text-muted cursor-pointer">
                                            <input
                                                type="checkbox"
                                                checked={showValues}
                                                onChange={e => setShowValues(e.target.checked)}
                                                className="accent-brand-500"
                                            />
                                            Show example answers
                                        </label>
                                    )}
                                </div>
                            </div>
                            <div
                                className={`p-3 sm:p-4 bg-surface-elevated/50 max-h-[75vh] overflow-y-auto ${zoom === 'fit' ? 'overflow-x-hidden' : 'overflow-x-auto'} min-h-[320px]`}
                            >
                                {docError ? (
                                    <div className={`${calloutCls.danger} text-sm p-3`}>{docError}</div>
                                ) : loadingDoc || !liveBytes ? (
                                    <div className="flex items-center justify-center gap-2 text-sm text-muted py-20">
                                        <Loader2 size={18} className="animate-spin" /> Reading the Word file…
                                    </div>
                                ) : (
                                    <DocxPreviewCanvas bytes={liveBytes} zoom={zoom} onPages={setPageCount} />
                                )}
                            </div>
                            {layout && (
                                <p className="px-3 py-2 text-xs text-muted border-t border-border-subtle">
                                    {layout.hasTags
                                        ? `Found ${layout.tags.length} placeholder${layout.tags.length === 1 ? '' : 's'}`
                                        : `Found ${layout.textSpots.length} fillable blank${layout.textSpots.length === 1 ? '' : 's'}`}
                                    {layout.checkboxSpots.length > 0
                                        ? ` and ${layout.checkboxSpots.length} checkbox${layout.checkboxSpots.length === 1 ? '' : 'es'}`
                                        : ''}
                                    {pageCount > 0 ? ` across ${pageCount} page${pageCount === 1 ? '' : 's'}.` : '.'}
                                    {!layout.hasTags && layout.textSpots.length === 0 && layout.checkboxSpots.length === 0 && (
                                        <> No blanks or <code className="font-mono">{'{placeholders}'}</code> were found — add <code className="font-mono">{'{First Name}'}</code> style tags in Word and upload a new version.</>
                                    )}
                                </p>
                            )}
                        </Card>

                        {/* Right: Fields, Spreadsheet & Settings */}
                        <div className="space-y-3 lg:sticky lg:top-28 lg:max-h-[calc(100vh-8rem)] lg:overflow-y-auto lg:pr-1">
                            {selected ? (
                                <Card
                                    title={selected.kind === 'text' ? 'Word field' : 'Checkboxes'}
                                    subtitle={selected.kind === 'text' ? 'Which spreadsheet column fills this spot' : 'Which answer ticks these boxes'}
                                    icon={selected.kind === 'text' ? Type : CheckSquare}
                                    action={
                                        <Button size="sm" variant="brand-soft" onClick={() => setSelectedId(null)}>
                                            <ArrowLeft size={13} /> All fields
                                        </Button>
                                    }
                                >
                                    <FieldInspector
                                        field={selected}
                                        format="docx"
                                        onChange={updateField}
                                        onDelete={() => {
                                            change(prev => prev.filter(f => f.id !== selected.id));
                                            setSelectedId(null);
                                        }}
                                        columns={columns}
                                        sample={sample}
                                        sampleRow={sampleRow}
                                        columnMatches={columnMatches}
                                        userName={userName}
                                    />
                                </Card>
                            ) : (
                                <>
                                    <Card>
                                        <label className={labelCls} htmlFor="word-tpl-name">Name of this form</label>
                                        <input
                                            id="word-tpl-name"
                                            value={name}
                                            onChange={e => {
                                                nameTouched.current = true;
                                                setName(e.target.value);
                                                setDirty(true);
                                            }}
                                            className={fieldCls}
                                            placeholder="e.g. Training Referral Form"
                                        />
                                    </Card>
                                    <Segmented<Panel>
                                        ariaLabel="Editor sections"
                                        value={panel}
                                        onChange={setPanel}
                                        options={[
                                            { value: 'fields', label: 'Fields', count: fields.length },
                                            { value: 'sheet', label: 'Spreadsheet', dot: sample ? 'bg-emerald-500' : undefined },
                                            { value: 'about', label: 'More settings' },
                                        ]}
                                        className="w-full"
                                    />
                                    {panel === 'fields' && (
                                        <Card
                                            title="Fields in the Word form"
                                            subtitle="Click any field to choose its spreadsheet column or filter"
                                            action={
                                                extraSpotCount > 0 ? (
                                                    <Button size="xs" variant="ghost" onClick={() => setAddSpotOpen(true)}>
                                                        <Plus size={12} /> Add
                                                    </Button>
                                                ) : undefined
                                            }
                                        >
                                            {fields.length === 0 ? (
                                                <div className="space-y-2 text-xs text-muted">
                                                    <p>
                                                        No fields set up yet. Add <code className="font-mono text-primary">{'{Column Name}'}</code> placeholders in Word, or include empty table cells / checkboxes in your document.
                                                    </p>
                                                    {extraSpotCount > 0 && (
                                                        <Button size="sm" variant="brand-soft" onClick={() => setAddSpotOpen(true)}>
                                                            <Plus size={13} /> Choose from {extraSpotCount} detected spot{extraSpotCount === 1 ? '' : 's'}
                                                        </Button>
                                                    )}
                                                </div>
                                            ) : (() => {
                                                const q = fieldSearch.trim().toLowerCase();
                                                const visibleFields = q
                                                    ? fields.filter(
                                                          f =>
                                                              f.name.toLowerCase().includes(q) ||
                                                              f.source.toLowerCase().includes(q) ||
                                                              summarizeSource(f.source).toLowerCase().includes(q),
                                                      )
                                                    : fields;
                                                return (
                                                    <div className="space-y-2">
                                                        {fields.length > 5 && (
                                                            <div className="relative">
                                                                <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" />
                                                                <input
                                                                    type="search"
                                                                    value={fieldSearch}
                                                                    onChange={e => setFieldSearch(e.target.value)}
                                                                    placeholder="Search fields or columns…"
                                                                    aria-label="Search fields"
                                                                    className={`${fieldCls} h-8 pl-8 text-xs`}
                                                                />
                                                            </div>
                                                        )}
                                                        {visibleFields.length === 0 ? (
                                                            <p className="text-xs text-muted py-3 text-center">No fields match “{fieldSearch.trim()}”.</p>
                                                        ) : (
                                                            <ul className="space-y-1 max-h-[50vh] overflow-y-auto -mx-1 px-1">
                                                                {visibleFields.map(f => {
                                                                    const cols = sourceColumns(f.source);
                                                                    const missing = sample && cols.some(c => columnMatches.get(c)?.index === null);
                                                                    const isTag = f.kind === 'text' && f.docxTarget?.kind === 'tag';
                                                                    return (
                                                                        <li key={f.id}>
                                                                            <button
                                                                                type="button"
                                                                                onClick={() => setSelectedId(f.id)}
                                                                                className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-left hover:bg-surface-elevated"
                                                                            >
                                                                                {f.kind === 'text' ? (
                                                                                    isTag ? (
                                                                                        <Braces size={13} className="text-brand-500 shrink-0" />
                                                                                    ) : (
                                                                                        <Type size={13} className="text-sky-600 shrink-0" />
                                                                                    )
                                                                                ) : (
                                                                                    <Square size={13} className="text-emerald-600 shrink-0" />
                                                                                )}
                                                                                <span className="min-w-0 flex-1">
                                                                                    <span className="block text-xs font-medium text-primary truncate">{f.name}</span>
                                                                                    <span className="block text-xs text-muted truncate">← {summarizeSource(f.source)}</span>
                                                                                </span>
                                                                                {!f.source.trim() && <Badge tone="warning">no column</Badge>}
                                                                                {missing && <Badge tone="warning">column?</Badge>}
                                                                                {f.kind === 'choice' && <Badge>{f.options.length}</Badge>}
                                                                            </button>
                                                                        </li>
                                                                    );
                                                                })}
                                                            </ul>
                                                        )}
                                                    </div>
                                                );
                                            })()}
                                        </Card>
                                    )}
                                    {panel === 'sheet' && (
                                        <Card
                                            title="Example spreadsheet"
                                            icon={FileSpreadsheet}
                                            subtitle="Optional: fills the live preview with real answers so you can check every field"
                                        >
                                            <div className="space-y-3">
                                                <FileDropzone
                                                    compact
                                                    accept={SHEET_ACCEPT}
                                                    onChange={pickSample}
                                                    title={sample ? sample.fileName : 'Drop an Excel or CSV file'}
                                                    hint={sample ? `${sample.rows.length} rows · ${sample.headers.length} columns` : 'Stays in your browser'}
                                                />
                                                {sample && sampleBook && (
                                                    <>
                                                        <SheetPicker
                                                            key={`${sampleBook.fileName}-${sampleSheet}`}
                                                            workbook={sampleBook}
                                                            sheetIndex={sampleSheet}
                                                            names={sampleNames}
                                                            sheet={sample}
                                                            onSheet={i => chooseSampleSheet(i)}
                                                            onNames={n => chooseSampleSheet(sampleSheet, n)}
                                                        />
                                                        <Button
                                                            variant="brand-soft"
                                                            className="w-full"
                                                            onClick={() => {
                                                                autoSetup();
                                                                setPanel('fields');
                                                            }}
                                                            disabled={!layout}
                                                        >
                                                            <Sparkles size={14} /> Auto-match columns
                                                        </Button>
                                                        <div>
                                                            <label className={labelCls} htmlFor="word-sample-row">Example row</label>
                                                            <select
                                                                id="word-sample-row"
                                                                value={sampleRow}
                                                                onChange={e => setSampleRow(Number(e.target.value))}
                                                                className={fieldCls}
                                                            >
                                                                {sample.rows.map((r, i) => (
                                                                    <option key={i} value={i}>
                                                                        Row {sample.rowNumbers?.[i] ?? i + 2}: {(r.find(v => /\p{L}{2}/u.test(v)) ?? r.find(v => v.trim()) ?? '').slice(0, 50)}
                                                                    </option>
                                                                ))}
                                                            </select>
                                                        </div>
                                                        {missingColumns.length > 0 && (
                                                            <div className={`${calloutCls.warning} text-xs p-2.5 space-y-2`}>
                                                                <p className="font-semibold">Columns not in this spreadsheet:</p>
                                                                {missingColumns.map(w => (
                                                                    <div key={w}>
                                                                        <p className="truncate" title={w}>{w}</p>
                                                                        <select
                                                                            defaultValue=""
                                                                            onChange={e => e.target.value && rememberColumn(w, e.target.value)}
                                                                            className={`${fieldCls} h-7 text-xs mt-1`}
                                                                            aria-label={`Column for ${w}`}
                                                                        >
                                                                            <option value="">Use column…</option>
                                                                            {sample.headers.map(h => (
                                                                                <option key={h} value={h}>{h}</option>
                                                                            ))}
                                                                        </select>
                                                                    </div>
                                                                ))}
                                                            </div>
                                                        )}
                                                    </>
                                                )}
                                            </div>
                                        </Card>
                                    )}
                                    {panel === 'about' && (
                                        <Card title="More settings">
                                            <div className="space-y-3">
                                                <div>
                                                    <label className={labelCls} htmlFor="word-tpl-desc">Description (optional)</label>
                                                    <input
                                                        id="word-tpl-desc"
                                                        value={description}
                                                        onChange={e => {
                                                            setDescription(e.target.value);
                                                            setDirty(true);
                                                        }}
                                                        className={fieldCls}
                                                        placeholder="Which spreadsheet it is for"
                                                    />
                                                </div>
                                                <NameSetting
                                                    value={settings.fileName}
                                                    ext="docx"
                                                    onChange={fileName => {
                                                        setSettings({ ...settings, fileName });
                                                        setDirty(true);
                                                    }}
                                                    columns={columns}
                                                    automatic={defaultNamePattern(fields)}
                                                    example={pattern => {
                                                        if (!sample || !pattern) return null;
                                                        const row = sample.rows[sampleRow] ?? [];
                                                        const matches = matchColumns(
                                                            templateColumns(fields, { ...settings, fileName: pattern }),
                                                            sample.headers,
                                                            aliases,
                                                        );
                                                        return (
                                                            safeFileName(
                                                                evaluateSource(pattern, {
                                                                    row,
                                                                    columns: matches,
                                                                    rowNumber: sample.rowNumbers?.[sampleRow] ?? sampleRow + 2,
                                                                    user: userName,
                                                                }),
                                                            ) || null
                                                        );
                                                    }}
                                                />
                                                <div>
                                                    <label className={labelCls} htmlFor="word-tpl-mark">How boxes are ticked</label>
                                                    <select
                                                        id="word-tpl-mark"
                                                        value={settings.mark}
                                                        onChange={e => {
                                                            setSettings({ ...settings, mark: e.target.value as TemplateSettings['mark'] });
                                                            setDirty(true);
                                                        }}
                                                        className={fieldCls}
                                                    >
                                                        <option value="tick">☑ Tick</option>
                                                        <option value="cross">☒ Cross</option>
                                                    </select>
                                                </div>
                                                {pendingFile && template && (
                                                    <div className={`${calloutCls.info} text-xs p-2.5`}>
                                                        New Word file: {pendingFile.name}. It replaces revision {template.revision} when you save.
                                                    </div>
                                                )}
                                            </div>
                                        </Card>
                                    )}
                                </>
                            )}
                        </div>
                    </div>
                </>
            )}

            <Modal
                open={addSpotOpen}
                onClose={() => setAddSpotOpen(false)}
                title="Add a field from this Word document"
                subtitle="Choose any detected placeholder, blank table cell, blank line, or checkbox group"
                icon={Plus}
                size="lg"
            >
                <div className="space-y-4">
                    {unusedTextSpots.length > 0 && (
                        <div>
                            <p className="text-xs font-semibold text-muted uppercase tracking-wider mb-2">Text fields & blanks</p>
                            <ul className="space-y-1.5 max-h-[40vh] overflow-y-auto">
                                {unusedTextSpots.map(spot => (
                                    <li key={spot.id}>
                                        <button
                                            type="button"
                                            onClick={() => addTextSpot(spot)}
                                            className="w-full flex items-center gap-2.5 rounded-xl border border-border-subtle px-3 py-2 text-left hover:border-brand-500/50 hover:bg-brand-500/5 transition-colors"
                                        >
                                            {spot.origin === 'tag' ? (
                                                <Braces size={14} className="text-brand-500 shrink-0" />
                                            ) : (
                                                <Type size={14} className="text-sky-600 shrink-0" />
                                            )}
                                            <span className="min-w-0 flex-1">
                                                <span className="block text-xs font-semibold text-primary truncate">{spot.label}</span>
                                                <span className="block text-xs text-muted truncate">{spot.location}</span>
                                            </span>
                                            <Badge>{spot.origin === 'tag' ? 'placeholder' : spot.origin}</Badge>
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}
                    {unusedCheckboxGroups.length > 0 && (
                        <div>
                            <p className="text-xs font-semibold text-muted uppercase tracking-wider mb-2">Checkbox questions</p>
                            <ul className="space-y-1.5 max-h-[30vh] overflow-y-auto">
                                {unusedCheckboxGroups.map(group => (
                                    <li key={group[0].groupKey}>
                                        <button
                                            type="button"
                                            onClick={() => addCheckboxGroup(group)}
                                            className="w-full flex items-center gap-2.5 rounded-xl border border-border-subtle px-3 py-2 text-left hover:border-brand-500/50 hover:bg-brand-500/5 transition-colors"
                                        >
                                            <CheckSquare size={14} className="text-emerald-600 shrink-0" />
                                            <span className="min-w-0 flex-1">
                                                <span className="block text-xs font-semibold text-primary truncate">
                                                    {group[0].groupLabel || 'Checkboxes'}
                                                </span>
                                                <span className="block text-xs text-muted truncate">
                                                    {group.map(g => g.label).join(' · ')}
                                                </span>
                                            </span>
                                            <Badge>{group.length} box{group.length === 1 ? '' : 'es'}</Badge>
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}
                    {extraSpotCount === 0 && (
                        <p className="text-sm text-muted text-center py-6">All detected spots in this Word document are already in your fields list.</p>
                    )}
                </div>
            </Modal>

            <DocxPreviewModal
                open={!!previewModal}
                onClose={() => setPreviewModal(null)}
                title="Preview"
                fileName={`${name || 'form'} (preview).docx`}
                bytes={previewModal?.bytes ?? null}
                warnings={previewModal?.warnings}
                error={previewModal?.error}
            />

            <ConfirmDialog
                open={confirmLeave}
                title="Leave without saving?"
                message="Your changes to this form will be lost."
                confirmLabel="Leave"
                onConfirm={() => {
                    setConfirmLeave(false);
                    onBack();
                }}
                onCancel={() => setConfirmLeave(false)}
            />
        </div>
    );
}

const WORD_STEPS = [
    { key: 'file', label: 'The blank Word form' },
    { key: 'sample', label: 'An example spreadsheet' },
    { key: 'edit', label: 'Check and save' },
] as const;

function WordSetupSteps({ step }: { step: 'sample' | 'edit' }) {
    const at = WORD_STEPS.findIndex(s => s.key === step);
    return (
        <ol className="flex flex-wrap items-center gap-2 text-xs" aria-label="Steps">
            {WORD_STEPS.map((s, i) => (
                <li key={s.key} className="flex items-center gap-2" aria-current={i === at ? 'step' : undefined}>
                    <span
                        className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold ${
                            i < at
                                ? 'bg-emerald-500 text-white'
                                : i === at
                                    ? 'bg-brand-500 text-white'
                                    : 'bg-surface-elevated text-muted border border-border-subtle'
                        }`}
                    >
                        {i < at ? '✓' : i + 1}
                    </span>
                    <span className={i === at ? 'font-semibold text-primary' : 'text-muted'}>{s.label}</span>
                    {i < WORD_STEPS.length - 1 && <span className="w-8 h-px bg-border-subtle" />}
                </li>
            ))}
        </ol>
    );
}
