import { Suspense, useEffect, useState, type ChangeEvent } from 'react';
import { CheckSquare, Download, FileInput, FileSpreadsheet, FileText, HelpCircle, Pencil, Plus, Trash2, Type, Wand2, X } from 'lucide-react';
import { lazyWithRetry } from '../lib/lazyWithRetry';
import Card, { SectionHeader } from './ui/Card';
import { Button, IconButton } from './ui/Button';
import Badge from './ui/Badge';
import Modal from './ui/Modal';
import FileDropzone from './ui/FileDropzone';
import { UnderlineTabs } from './ui/Tabs';
import { EmptyState, ErrorState, SkeletonRows } from './ui/States';
import ConfirmDialog from './ConfirmDialog';
import { toast } from '../lib/toast';
import { formatDisplayDate } from '../lib/dateUtils';
import { downloadBlob } from '../lib/download';
import { DOCX_MIME, downloadTemplatePdf, useDeletePdfFormTemplate, usePdfFormTemplates } from '../hooks/usePdfForms';
import { readWorkbook, SHEET_ACCEPT, type Workbook } from '../lib/pdfForms/excel';
import { clearWinner, rankTemplatesForWorkbook, type TemplateFit } from '../lib/pdfForms/pick';
import { templateColumns } from '../lib/pdfForms/plan';
import { templateFormat, type PdfFormTemplate } from '../lib/pdfForms/types';
import SavedScreen from './PdfForms/SavedScreen';
import { usePersistentState } from '../hooks/usePersistentState';
import type { NavigateFn } from '../lib/navigation';

const FillView = lazyWithRetry(() => import('./PdfForms/FillView'));
const TemplateEditor = lazyWithRetry(() => import('./PdfForms/TemplateEditor'));
const WordTemplateEditor = lazyWithRetry(() => import('./PdfForms/WordTemplateEditor'));
const WordConverter = lazyWithRetry(() => import('./PdfForms/WordConverter'));

type View =
    | { mode: 'list' }
    | { mode: 'fill'; id: string; workbook?: Workbook; sheetIndex?: number }
    | { mode: 'edit'; id: string | null; initialDocx?: File }
    | { mode: 'saved'; id: string; first: boolean };

const GUIDE_KEY = 'pdf_forms_guide_hidden';

function readGuideHidden(): boolean {
    try {
        return localStorage.getItem(GUIDE_KEY) === '1';
    } catch {
        return false;
    }
}

interface PdfFormsProps {
    /** Admins and "PDF Forms" users set up templates; everyone else fills forms from them */
    canManage: boolean;
    /** Admins: PDF → Word also offers the custom variables of Documents and 1-click Save to Documents */
    admin?: boolean;
    /** When present (admin or viewer), enables loading live CRM course rosters in Step 1 */
    crmRole?: 'admin' | 'viewer';
    /** Optional app navigator (used after saving a converted Word template directly to Documents) */
    onNavigate?: NavigateFn;
}

type Tab = 'sheet' | 'word';

/**
 * PDF & Word Forms: fill flat PDF forms or Word (.docx) forms (e.g. SICAP registration forms)
 * from a spreadsheet or CRM roster. Filling happens in the browser.
 */
export default function PdfForms({ canManage, admin = false, crmRole, onNavigate }: PdfFormsProps) {
    const { data: templates = [], isLoading, error, refetch } = usePdfFormTemplates();
    useEffect(() => {
        if (error) console.error('PDF forms could not be loaded', error);
    }, [error]);
    const [view, setView] = useState<View>({ mode: 'list' });
    const [tab, setTab] = usePersistentState<Tab>('pdf_forms_tab', 'sheet', { validate: (v): v is Tab => v === 'sheet' || v === 'word' });
    const [wordVisited, setWordVisited] = useState<boolean>(() => tab === 'word');
    const handleTabChange = (next: Tab) => {
        if (next === 'word') setWordVisited(true);
        setTab(next);
    };
    const [confirmDelete, setConfirmDelete] = useState<PdfFormTemplate | null>(null);
    const [choice, setChoice] = useState<{ workbook: Workbook; fits: TemplateFit[] } | null>(null);
    const [reading, setReading] = useState(false);
    const [guideHidden, setGuideHidden] = useState(readGuideHidden);
    const remove = useDeletePdfFormTemplate();

    const toggleGuide = (hidden: boolean) => {
        setGuideHidden(hidden);
        try {
            localStorage.setItem(GUIDE_KEY, hidden ? '1' : '0');
        } catch {
            // storage unavailable — the choice just isn't remembered
        }
    };

    // Drop a spreadsheet on the page: open the form whose columns it has
    const pickSheet = async (e: ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        setReading(true);
        try {
            const workbook = await readWorkbook(file);
            const fits = rankTemplatesForWorkbook(templates, workbook);
            const winner = clearWinner(fits);
            if (winner) {
                const fit = fits.find(f => f.template.id === winner.id)!;
                toast.success(`Opened “${winner.name}”: it matches this spreadsheet`);
                setView({ mode: 'fill', id: winner.id, workbook, sheetIndex: fit.sheetIndex });
            } else {
                setChoice({ workbook, fits });
            }
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not read the spreadsheet');
        } finally {
            setReading(false);
        }
    };

    const downloadBlank = async (t: PdfFormTemplate) => {
        try {
            const bytes = await downloadTemplatePdf(t.pdf_path);
            const mime = templateFormat(t) === 'docx' ? DOCX_MIME : 'application/pdf';
            downloadBlob(new Blob([bytes as BlobPart], { type: mime }), t.pdf_name);
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not download the form');
        }
    };

    if (view.mode === 'edit' && canManage) {
        const template = view.id ? templates.find(t => t.id === view.id) ?? null : null;
        const isWord = Boolean(view.initialDocx) || (template !== null && templateFormat(template) === 'docx');
        if (isWord) {
            return (
                <Suspense fallback={<SkeletonRows rows={6} />}>
                    <WordTemplateEditor
                        key={view.id ?? view.initialDocx?.name ?? 'new-word'}
                        template={template}
                        initialFile={view.initialDocx ?? null}
                        onBack={() => setView({ mode: 'list' })}
                        onChooseAnother={template ? undefined : () => setView({ mode: 'edit', id: null })}
                        onSaved={saved => setView({ mode: 'saved', id: saved.id, first: !template })}
                    />
                </Suspense>
            );
        }
        return (
            <Suspense fallback={<SkeletonRows rows={6} />}>
                <TemplateEditor
                    key={view.id ?? 'new'}
                    template={template}
                    onBack={() => setView({ mode: 'list' })}
                    onPickDocx={file => setView({ mode: 'edit', id: null, initialDocx: file })}
                    onSaved={saved => setView({ mode: 'saved', id: saved.id, first: !template })}
                />
            </Suspense>
        );
    }
    if (view.mode === 'saved') {
        const template = templates.find(t => t.id === view.id);
        if (template) {
            return (
                <SavedScreen
                    template={template}
                    first={view.first}
                    onFill={() => setView({ mode: 'fill', id: template.id })}
                    onEdit={canManage ? () => setView({ mode: 'edit', id: template.id }) : undefined}
                    onBack={() => setView({ mode: 'list' })}
                />
            );
        }
    }
    if (view.mode === 'fill') {
        const template = templates.find(t => t.id === view.id);
        if (template) {
            return (
                <Suspense fallback={<SkeletonRows rows={6} />}>
                    <FillView
                        key={template.id}
                        template={template}
                        initialWorkbook={view.workbook ?? null}
                        initialSheetIndex={view.sheetIndex}
                        canManage={canManage}
                        crmRole={crmRole}
                        onBack={() => setView({ mode: 'list' })}
                        onEdit={() => setView({ mode: 'edit', id: template.id })}
                    />
                </Suspense>
            );
        }
    }

    const steps = [
        ...(canManage ? [{ icon: FileInput, title: 'Add a form once', text: 'Choose the empty PDF or Word (.docx) form and an example spreadsheet: everything is set up for you.' }] : []),
        { icon: FileSpreadsheet, title: 'Choose your spreadsheet', text: 'Excel or CSV, one row per person or group. The right form opens by itself.' },
        { icon: CheckSquare, title: 'Tick who needs a form', text: 'Find people by name or by the day they registered. Anything odd is shown in orange.' },
        { icon: Download, title: 'Download and print', text: 'One file with all the forms, ready to print. Nothing is sent anywhere.' },
    ];

    return (
        <div className="space-y-5">
            {/* The admin top bar already names the page; other roles see no other title */}
            {!admin && <SectionHeader icon={FileInput} title="PDF & Word Forms" />}

            <div className="space-y-2.5">
                <div className="flex items-end justify-between gap-3 border-b border-border-subtle">
                    <UnderlineTabs
                        ariaLabel="PDF & Word Forms"
                        value={tab}
                        onChange={handleTabChange}
                        className="border-b-0 min-w-0"
                        tabs={[
                            { value: 'sheet', label: 'Fill from a spreadsheet', icon: FileSpreadsheet },
                            { value: 'word', label: 'Make a Word template', icon: FileText },
                        ]}
                    />
                    {tab === 'sheet' && (
                        <div className="flex items-center gap-2 shrink-0 pb-1.5">
                            {guideHidden && (
                                <IconButton label="How it works" onClick={() => toggleGuide(false)}>
                                    <HelpCircle size={17} />
                                </IconButton>
                            )}
                            {canManage && (
                                <Button variant={templates.length ? 'secondary' : 'primary'} onClick={() => setView({ mode: 'edit', id: null })} aria-label="Add a new form">
                                    <Plus size={15} /> <span className="hidden sm:inline">Add a new form</span>
                                </Button>
                            )}
                        </div>
                    )}
                </div>
                <p className="text-xs text-muted">
                    {tab === 'word'
                        ? 'Turn a PDF form into a Word template you can edit, then fill in from a spreadsheet or in Documents.'
                        : 'Fill in the same PDF or Word (.docx) form for many people, using a spreadsheet or a CRM course roster.'}
                </p>
            </div>

            {/* Mount WordConverter lazily on first visit, then keep it mounted so drafts survive tab switches */}
            {(wordVisited || tab === 'word') && (
                <div className={tab === 'word' ? '' : 'hidden'}>
                    <Suspense fallback={<SkeletonRows rows={6} />}>
                        <WordConverter
                            admin={admin}
                            onOpenDocumentsTemplates={onNavigate ? () => onNavigate('documents', { docTab: 'templates' }) : undefined}
                            onUseAsForm={
                                canManage
                                    ? file => {
                                          handleTabChange('sheet');
                                          setView({ mode: 'edit', id: null, initialDocx: file });
                                      }
                                    : undefined
                            }
                        />
                    </Suspense>
                </div>
            )}

            <div className={tab === 'sheet' ? 'space-y-5' : 'hidden'}>
            {!guideHidden && (
                <section aria-label="How it works" className="relative rounded-2xl border border-brand-500/20 bg-brand-500/5 p-4 pr-10">
                    <button type="button" onClick={() => toggleGuide(true)} aria-label="Hide these tips" title="Hide these tips" className="absolute top-2.5 right-2.5 p-1.5 text-muted hover:text-primary rounded-lg">
                        <X size={15} />
                    </button>
                    <ol className={`grid gap-3 sm:grid-cols-2 ${steps.length === 4 ? 'lg:grid-cols-4' : 'lg:grid-cols-3'}`}>
                        {steps.map(({ icon: Icon, title, text }, i) => (
                            <li key={title} className="flex items-start gap-3">
                                <span className="w-8 h-8 rounded-xl bg-brand-500/10 text-brand-600 dark:text-brand-400 flex items-center justify-center shrink-0">
                                    <Icon size={16} />
                                </span>
                                <span className="min-w-0">
                                    <span className="block text-sm font-semibold text-primary">{i + 1}. {title}</span>
                                    <span className="block text-xs text-muted mt-0.5">{text}</span>
                                </span>
                            </li>
                        ))}
                    </ol>
                </section>
            )}

            {isLoading ? (
                <SkeletonRows rows={3} />
            ) : error ? (
                <ErrorState title="The forms couldn't be loaded. Check your internet connection and try again." error={null} onRetry={() => refetch()} />
            ) : templates.length === 0 ? (
                <EmptyState
                    icon={<FileInput size={22} />}
                    title="No forms yet"
                    description={
                        canManage
                            ? 'Start with a blank PDF or Word (.docx) form. If you have an example spreadsheet, the fields are set up for you.'
                            : 'Ask an admin (or a “PDF Forms” user) to add the form you need.'
                    }
                    action={canManage ? <Button variant="primary" size="lg" onClick={() => setView({ mode: 'edit', id: null })}><Plus size={16} /> Add your first form</Button> : undefined}
                />
            ) : (
                <>
                    <FileDropzone
                        accept={SHEET_ACCEPT}
                        onChange={pickSheet}
                        uploading={reading}
                        icon={<FileSpreadsheet size={18} />}
                        title="Fill in forms: click here to choose your spreadsheet, or drag it onto this box"
                        hint="Excel or CSV file. The right PDF or Word form opens by itself, and the file stays on this computer."
                        className="py-8"
                    />
                    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                        {templates.map(t => {
                            const isWord = templateFormat(t) === 'docx';
                            const text = t.fields.filter(f => f.kind === 'text').length;
                            const boxes = t.fields.filter(f => f.kind === 'choice').length;
                            const cols = templateColumns(t.fields, t.settings);
                            return (
                                <Card
                                    key={t.id}
                                    title={t.name}
                                    icon={isWord ? FileText : FileInput}
                                    subtitle={t.description || t.pdf_name}
                                    action={
                                        <>
                                            <IconButton label={`Download the blank ${t.name}`} size="sm" onClick={() => downloadBlank(t)}>
                                                <Download size={14} />
                                            </IconButton>
                                            {canManage && (
                                                <>
                                                    <IconButton label={`Edit ${t.name}`} size="sm" onClick={() => setView({ mode: 'edit', id: t.id })}>
                                                        <Pencil size={14} />
                                                    </IconButton>
                                                    <IconButton label={`Delete ${t.name}`} size="sm" tone="danger" onClick={() => setConfirmDelete(t)}>
                                                        <Trash2 size={14} />
                                                    </IconButton>
                                                </>
                                            )}
                                        </>
                                    }
                                >
                                    <div className="flex flex-wrap items-center gap-1.5 mb-2">
                                        <Badge tone={isWord ? 'info' : 'neutral'}>{isWord ? 'Word' : 'PDF'}</Badge>
                                        <Badge icon={<Type size={11} />}>{text} text</Badge>
                                        {boxes > 0 && <Badge icon={<CheckSquare size={11} />}>{boxes} checkbox</Badge>}
                                        <Badge tone="brand">version {t.revision}</Badge>
                                        <span className="text-xs text-muted ml-auto">updated {formatDisplayDate(t.updated_at)}</span>
                                    </div>
                                    {cols.length > 0 && (
                                        <p className="text-xs text-muted mb-4 line-clamp-2" title={cols.join('\n')}>
                                            Uses: {cols.slice(0, 5).map(c => (c.length > 28 ? `${c.slice(0, 26)}…` : c)).join(' · ')}
                                            {cols.length > 5 ? ` +${cols.length - 5}` : ''}
                                        </p>
                                    )}
                                    {t.fields.length === 0 ? (
                                        <Button variant="brand-soft" className="w-full" onClick={() => setView({ mode: 'edit', id: t.id })} disabled={!canManage}>
                                            <Pencil size={15} /> {canManage ? 'Set up its fields' : 'Not set up yet'}
                                        </Button>
                                    ) : (
                                        <Button variant="primary" className="w-full" onClick={() => setView({ mode: 'fill', id: t.id })}>
                                            <Wand2 size={15} /> Fill in this form
                                        </Button>
                                    )}
                                </Card>
                            );
                        })}
                    </div>
                </>
            )}
            </div>

            <Modal
                open={!!choice}
                onClose={() => setChoice(null)}
                title="Which form is this spreadsheet for?"
                subtitle={choice?.workbook.fileName ?? ''}
                icon={FileSpreadsheet}
                size="lg"
            >
                {choice && (
                    <ul className="space-y-2">
                        {choice.fits.map(fit => {
                            const isWord = templateFormat(fit.template) === 'docx';
                            return (
                                <li key={fit.template.id}>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setView({ mode: 'fill', id: fit.template.id, workbook: choice.workbook, sheetIndex: fit.sheetIndex });
                                            setChoice(null);
                                        }}
                                        className="w-full flex items-center gap-3 rounded-xl border border-border-subtle px-3.5 py-3 text-left hover:border-brand-500/50 hover:bg-brand-500/5 transition-colors"
                                    >
                                        {isWord ? (
                                            <FileText size={18} className="text-brand-500 shrink-0" />
                                        ) : (
                                            <FileInput size={18} className="text-brand-500 shrink-0" />
                                        )}
                                        <span className="min-w-0 flex-1">
                                            <span className="flex items-center gap-1.5 text-sm font-semibold text-primary truncate">
                                                <span className="truncate">{fit.template.name}</span>
                                                <Badge tone={isWord ? 'info' : 'neutral'}>{isWord ? 'Word' : 'PDF'}</Badge>
                                            </span>
                                            <span className="block text-xs text-muted">
                                                {fit.total ? `${fit.found} of ${fit.total} columns found in this file` : 'This form has no fields yet'}
                                                {choice.workbook.sheets.length > 1 && fit.total ? ` (sheet “${choice.workbook.sheets[fit.sheetIndex].name}”)` : ''}
                                            </span>
                                        </span>
                                        <Badge tone={fit.score >= 0.8 ? 'success' : fit.score >= 0.5 ? 'warning' : 'neutral'}>{Math.round(fit.score * 100)}%</Badge>
                                    </button>
                                </li>
                            );
                        })}
                    </ul>
                )}
            </Modal>

            <ConfirmDialog
                open={!!confirmDelete}
                title="Delete this form?"
                message={`“${confirmDelete?.name ?? ''}” will be removed for everyone. Forms you already downloaded are not affected.`}
                onConfirm={async () => {
                    if (!confirmDelete) return;
                    try {
                        await remove.mutateAsync(confirmDelete);
                        toast.success('Form deleted');
                        setConfirmDelete(null);
                    } catch (err) {
                        toast.error((err as Error).message);
                    }
                }}
                onCancel={() => setConfirmDelete(null)}
            />
        </div>
    );
}
