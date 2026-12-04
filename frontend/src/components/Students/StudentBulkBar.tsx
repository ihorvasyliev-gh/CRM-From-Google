import { Copy, FileSpreadsheet, GitMerge, GraduationCap, Loader2, Phone, X } from 'lucide-react';

const actionCls = 'inline-flex items-center gap-1.5 h-9 px-3 rounded-lg text-xs font-semibold text-white leading-none whitespace-nowrap transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-white/60 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer';

interface Props {
    count: number;
    exporting: boolean;
    onEnroll: () => void;
    onExport: () => void;
    onCopyEmails?: () => void;
    onCopyPhones?: () => void;
    onMergeTwo?: () => void;
    /** Optional "Select all N matching" when more rows match than currently selected */
    selectAllMatchingCount?: number;
    selectingAll?: boolean;
    onSelectAllMatching?: () => void;
    onClear: () => void;
}

/** Floating bar for the selected students (above the phone's bottom navigation) */
export default function StudentBulkBar({
    count,
    exporting,
    onEnroll,
    onExport,
    onCopyEmails,
    onCopyPhones,
    onMergeTwo,
    selectAllMatchingCount,
    selectingAll = false,
    onSelectAllMatching,
    onClear,
}: Props) {
    if (count === 0) return null;
    return (
        <div
            role="toolbar"
            aria-label="Selected students"
            className="fixed bottom-[max(calc(env(safe-area-inset-bottom)+4.25rem),4.25rem)] lg:bottom-6 left-1/2 -translate-x-1/2 z-40 animate-slideUpCenter"
        >
            <div className="glass-dark rounded-2xl shadow-float px-3 py-2 flex flex-wrap items-center gap-1.5 w-[calc(100vw-2rem)] sm:w-auto justify-between sm:justify-center">
                <span className="px-2 text-xs font-semibold text-white whitespace-nowrap" aria-live="polite">
                    <span className="tabular-nums">{count}</span> <span className="text-white/70">selected</span>
                </span>
                {selectAllMatchingCount != null && selectAllMatchingCount > count && onSelectAllMatching && (
                    <button
                        type="button"
                        disabled={selectingAll}
                        onClick={onSelectAllMatching}
                        className="px-2 py-1 text-[11px] font-semibold text-brand-300 hover:text-white underline underline-offset-2 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                        {selectingAll ? 'Selecting…' : `Select all ${Math.min(selectAllMatchingCount, 500)} matching`}
                    </button>
                )}
                <div className="flex flex-wrap items-center gap-1.5">
                    {onCopyEmails && (
                        <button type="button" onClick={onCopyEmails} title="Copy BCC emails (skips unsubscribed)" className={`${actionCls} bg-white/10 hover:bg-white/20`}>
                            <Copy size={14} aria-hidden />
                            <span className="hidden sm:inline">Copy Emails</span>
                        </button>
                    )}
                    {onCopyPhones && (
                        <button type="button" onClick={onCopyPhones} title="Copy phone numbers" className={`${actionCls} bg-white/10 hover:bg-white/20`}>
                            <Phone size={14} aria-hidden />
                            <span className="hidden md:inline">Phones</span>
                        </button>
                    )}
                    {count === 2 && onMergeTwo && (
                        <button type="button" onClick={onMergeTwo} title="Merge these 2 student profiles" className={`${actionCls} bg-violet-600 hover:bg-violet-700`}>
                            <GitMerge size={14} aria-hidden />
                            <span>Merge 2</span>
                        </button>
                    )}
                    <button type="button" onClick={onEnroll} className={`${actionCls} bg-brand-500 hover:bg-brand-600`}>
                        <GraduationCap size={14} aria-hidden />
                        <span className="hidden sm:inline">Enroll on a course</span>
                        <span className="sm:hidden">Enroll</span>
                    </button>
                    <button type="button" onClick={onExport} disabled={exporting} className={`${actionCls} bg-white/10 hover:bg-white/20`}>
                        {exporting ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <FileSpreadsheet size={14} aria-hidden />}
                        <span className="hidden sm:inline">Export to Excel</span>
                        <span className="sm:hidden">Excel</span>
                    </button>
                    <button
                        type="button"
                        onClick={onClear}
                        aria-label="Clear selection"
                        title="Clear selection (Esc)"
                        className="p-2 text-white/70 hover:text-white hover:bg-white/10 rounded-lg transition-colors cursor-pointer"
                    >
                        <X size={16} />
                    </button>
                </div>
            </div>
        </div>
    );
}
