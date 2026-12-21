import { useState } from 'react';
import { Award, Copy, Clock, Send, BellRing, Loader2, CheckCircle, GraduationCap, Ban, FileArchive, Trash2, X, MoreHorizontal, LogOut, Calendar, Star, Phone, Pencil, FileSpreadsheet, ListTodo, MailCheck } from 'lucide-react';
import ConfirmDialog from '../ConfirmDialog';
import Menu, { type MenuItem } from '../ui/Menu';
import { fittingActions } from './bulkActions';
import { fullName, getCoursePill, type EnrollmentStatus } from '../../lib/types';
import { STATUS_CONFIG } from '../../lib/statusConfig';
import { formatNamesForCertificates, openInCertificates } from '../../lib/certificates/handoff';
import { showToast } from '../../lib/toast';
import type { EnrollmentRow } from '../../hooks/useEnrollments';
import Modal from '../ui/Modal';
import { Button } from '../ui/Button';
import { pluralize } from '../../lib/plural';

const actionCls = 'inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-[12px] font-semibold text-white leading-none whitespace-nowrap transition-colors shadow-xs focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-white/60 disabled:opacity-50 disabled:cursor-not-allowed';

interface BulkActionBarProps {
    selectedCount: number;
    selectedEnrollments: EnrollmentRow[];
    /** A bulk change is being saved: the actions wait, so it can't be sent twice */
    busy?: boolean;
    /** A reminder email draft is being prepared */
    reminding?: boolean;
    /** A follow-up email draft is being prepared for invited enrollments */
    followingUp?: boolean;
    handleCopySelectedEmails: () => void;
    handleCopySelectedPhones?: () => void;
    bulkUpdateStatus: (status: EnrollmentStatus) => void;
    bulkSetPriority?: (priority: boolean) => void;
    /** Bulk add/replace note on selected enrollments */
    bulkAddNote?: (noteText: string, mode: 'append' | 'replace') => Promise<boolean>;
    /** Export selected enrollments to styled .xlsx */
    handleExportRoster?: () => void;
    /** Open Quick To-Do modal seeded with selected cohort */
    onAddTodo?: () => void;
    /** Opens the document generation dialog for the selection. */
    handleGenerateDocuments: () => void;
    sendReminder: () => void;
    sendFollowUp?: () => void;
    setBulkDeleteOpen: (open: boolean) => void;
    clearSelection: () => void;
    toggleSelect: (id: string) => void;
}

export default function BulkActionBar({
    selectedCount,
    selectedEnrollments,
    busy = false,
    reminding = false,
    followingUp = false,
    handleCopySelectedEmails,
    handleCopySelectedPhones,
    bulkUpdateStatus,
    bulkSetPriority,
    bulkAddNote,
    handleExportRoster,
    onAddTodo,
    handleGenerateDocuments,
    sendReminder,
    sendFollowUp,
    setBulkDeleteOpen,
    clearSelection,
    toggleSelect
}: BulkActionBarProps) {
    const [confirmRejectOpen, setConfirmRejectOpen] = useState(false);
    const [showList, setShowList] = useState(false);
    const [noteModalOpen, setNoteModalOpen] = useState(false);
    const [bulkNoteText, setBulkNoteText] = useState('');
    const [bulkNoteMode, setBulkNoteMode] = useState<'append' | 'replace'>('append');
    const [savingNote, setSavingNote] = useState(false);

    if (selectedCount === 0) return null;

    const fits = fittingActions(new Set(selectedEnrollments.map(e => e.status)));
    const hasUnstarred = selectedEnrollments.some(e => !e.is_priority);
    const hasStarred = selectedEnrollments.some(e => e.is_priority);

    const handleCopyNamesForCertificates = async () => {
        const names = selectedEnrollments.map(e => fullName(e.students)).filter(Boolean);
        const text = formatNamesForCertificates(names);
        if (!text) {
            showToast('No student names in selection', 'info');
            return;
        }
        try {
            await navigator.clipboard.writeText(text);
            showToast(`Copied ${names.length} name${names.length === 1 ? '' : 's'} (one per line for Certificates)`, 'success');
        } catch {
            showToast('Could not copy names to clipboard', 'error');
        }
    };

    const handleOpenInCertificates = () => {
        const names = selectedEnrollments.map(e => fullName(e.students)).filter(Boolean);
        if (!names.length) {
            showToast('No student names in selection', 'info');
            return;
        }
        const uniqueCourseNames = [...new Set(selectedEnrollments.map(e => e.courses?.name).filter((n): n is string => Boolean(n)))];
        const uniqueDates = [...new Set(
            selectedEnrollments
                .map(e => (e.completed_date || e.confirmed_date || e.invited_date || '').slice(0, 10))
                .filter(Boolean),
        )];
        openInCertificates({
            names,
            courseName: uniqueCourseNames.length === 1 ? uniqueCourseNames[0] : undefined,
            courseDate: uniqueDates.length === 1 ? uniqueDates[0] : null,
        });
    };

    const moreItems: MenuItem[] = [
        ...(handleCopySelectedPhones ? [{ label: 'Copy phones', icon: <Phone size={14} />, onSelect: handleCopySelectedPhones }] : []),
        { label: 'Copy names (Certificates)', icon: <Copy size={14} />, onSelect: () => void handleCopyNamesForCertificates() },
        { label: 'Open in Certificates', icon: <Award size={14} />, onSelect: handleOpenInCertificates },
        ...(bulkAddNote ? [{ label: 'Add note…', icon: <Pencil size={14} />, onSelect: () => { setBulkNoteText(''); setBulkNoteMode('append'); setNoteModalOpen(true); } }] : []),
        ...(handleExportRoster ? [{ label: 'Export roster (.xlsx)', icon: <FileSpreadsheet size={14} />, onSelect: handleExportRoster }] : []),
        ...(onAddTodo ? [{ label: 'Add To-Do…', icon: <ListTodo size={14} />, onSelect: onAddTodo }] : []),
        ...(bulkSetPriority && hasUnstarred ? [{ label: 'Mark as priority', icon: <Star size={14} />, onSelect: () => bulkSetPriority(true) }] : []),
        ...(bulkSetPriority && hasStarred ? [{ label: 'Remove priority', icon: <Star size={14} />, onSelect: () => bulkSetPriority(false) }] : []),
        ...(fits.backToRequested ? [{ label: 'Back to requested', icon: <Clock size={14} />, onSelect: () => bulkUpdateStatus('requested') }] : []),
        ...(fits.withdraw ? [{ label: 'Withdraw', icon: <LogOut size={14} />, onSelect: () => bulkUpdateStatus('withdrawn') }] : []),
        ...(fits.reject ? [{ label: 'Reject…', icon: <Ban size={14} />, onSelect: () => setConfirmRejectOpen(true), tone: 'danger' as const }] : []),
        { label: 'Delete…', icon: <Trash2 size={14} />, onSelect: () => setBulkDeleteOpen(true), tone: 'danger' },
    ];

    const handleSaveBulkNote = async () => {
        if (!bulkAddNote || savingNote) return;
        setSavingNote(true);
        try {
            const ok = await bulkAddNote(bulkNoteText, bulkNoteMode);
            if (ok) setNoteModalOpen(false);
        } finally {
            setSavingNote(false);
        }
    };

    return (
        <>
        <div className="fixed bottom-[max(calc(env(safe-area-inset-bottom)+4.25rem),4.25rem)] lg:bottom-6 left-1/2 -translate-x-1/2 z-50 flex flex-col items-center gap-3 animate-slideUpCenter">

            {showList && (
                <div className="bg-surface border border-border-subtle rounded-xl shadow-float w-80 max-h-72 flex flex-col overflow-hidden animate-slideUp">
                    <div className="px-4 py-3 border-b border-border-subtle flex justify-between items-center bg-surface">
                        <span className="text-xs font-bold text-primary uppercase tracking-wider">Selected Students ({selectedCount})</span>
                        <button type="button" onClick={() => setShowList(false)} aria-label="Close the list" className="text-muted hover:text-primary transition-colors">
                            <X size={16} />
                        </button>
                    </div>
                    <div className="overflow-y-auto p-1.5 flex-1 space-y-0.5 min-h-0">
                        {selectedEnrollments.map((e: EnrollmentRow) => {
                            const stCfg = STATUS_CONFIG[e.status];
                            return (
                                <div key={e.id} className="flex items-center justify-between gap-2 px-3 py-2 hover:bg-surface-elevated rounded-lg group transition-colors">
                                    <div className="min-w-0 flex-1">
                                        <p className="text-[13px] font-semibold text-primary truncate">
                                            {e.students?.first_name} {e.students?.last_name}
                                        </p>
                                        <p className="text-[11px] text-muted truncate flex items-center gap-1.5">
                                            <span>{getCoursePill(e)}</span>
                                            {stCfg && (
                                                <span className={`font-semibold ${stCfg.color}`}>· {stCfg.label}</span>
                                            )}
                                        </p>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => toggleSelect(e.id)}
                                        className="text-muted sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100 hover:text-red-500 hover:bg-danger/10 transition-all p-1 rounded-md shrink-0"
                                        aria-label={`Deselect ${e.students?.first_name ?? ''} ${e.students?.last_name ?? ''}`.trim()}
                                        title="Deselect"
                                    >
                                        <X size={14} />
                                    </button>
                                </div>
                            );
                        })}
                    </div>
                </div>
            )}

            <div className="glass-dark rounded-2xl shadow-float px-4 py-2.5 flex flex-wrap justify-center items-center gap-1.5 w-[calc(100vw-2rem)] sm:w-auto max-w-[450px] sm:max-w-none">
                <button
                    type="button"
                    onClick={() => setShowList(!showList)}
                    aria-expanded={showList}
                    className={`flex items-center justify-center gap-1.5 px-3 py-1.5 text-[12px] font-bold text-white leading-none rounded-lg transition-colors whitespace-nowrap ${showList ? 'bg-white/30' : 'bg-white/10 hover:bg-white/20'}`}
                    title="View selected list"
                >
                    {busy && <Loader2 size={12} className="animate-spin" aria-hidden="true" />}
                    <span className="font-mono">{selectedCount}</span>
                    <span className="font-medium text-white/70">{busy ? 'saving…' : 'selected'}</span>
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" className={`transition-transform ${showList ? 'rotate-180' : ''} opacity-60`}>
                        <polyline points="6 9 12 15 18 9" />
                    </svg>
                </button>


                <div className="w-px h-5 bg-white/10 ml-0.5" />

                <button type="button" onClick={handleCopySelectedEmails} aria-label="Copy emails (BCC)" title="Copy emails (BCC)" className={`${actionCls} bg-white/10 hover:bg-white/20`}>
                    <Copy size={14} />
                    <span className="hidden sm:inline">Emails</span>
                </button>

                {fits.invite && (
                    <button type="button" disabled={busy} onClick={() => bulkUpdateStatus('invited')} className={`${actionCls} bg-blue-500 hover:bg-blue-600`}>
                        <Send size={14} /> Invite
                    </button>
                )}
                {fits.followUp && sendFollowUp && (
                    <button type="button" disabled={busy || followingUp} onClick={sendFollowUp} title="Send a gentle follow-up reminder to confirm (keeps current deadline)" className={`${actionCls} bg-indigo-500 hover:bg-indigo-600`}>
                        {followingUp ? <Loader2 size={14} className="animate-spin" /> : <MailCheck size={14} />} Follow up
                    </button>
                )}
                {fits.remind && (
                    <button type="button" disabled={busy || reminding} onClick={sendReminder} title="Send a reminder to the confirmed ones" className={`${actionCls} bg-sky-500 hover:bg-sky-600`}>
                        {reminding ? <Loader2 size={14} className="animate-spin" /> : <BellRing size={14} />} Remind
                    </button>
                )}
                {fits.confirm && (
                    <button type="button" disabled={busy} onClick={() => bulkUpdateStatus('confirmed')} className={`${actionCls} bg-emerald-500 hover:bg-emerald-600`}>
                        <CheckCircle size={14} /> Confirm
                    </button>
                )}
                {fits.reschedule && (
                    <button type="button" disabled={busy} onClick={() => bulkUpdateStatus('confirmed')} title="Change course date for selected confirmed enrollments" className={`${actionCls} bg-emerald-600 hover:bg-emerald-700`}>
                        <Calendar size={14} /> Change date
                    </button>
                )}
                {fits.complete && (
                    <button type="button" disabled={busy} onClick={() => bulkUpdateStatus('completed')} className={`${actionCls} bg-teal-500 hover:bg-teal-600`}>
                        <GraduationCap size={14} /> Complete
                    </button>
                )}

                <div className="w-px h-5 bg-white/10" />

                <button type="button" onClick={handleGenerateDocuments} aria-label="Generate documents" title="Generate documents" className={`${actionCls} bg-white/10 hover:bg-white/20`}>
                    <FileArchive size={14} />
                    <span className="hidden sm:inline">Docs</span>
                </button>

                <Menu label="More actions" placement="top" items={moreItems} triggerClassName={`${actionCls} bg-white/10 hover:bg-white/20`}>
                    <MoreHorizontal size={14} />
                    <span className="hidden sm:inline">More</span>
                </Menu>

                <div className="w-px h-5 bg-white/10" />

                <button
                    type="button"
                    onClick={clearSelection}
                    aria-label="Clear selection"
                    title="Clear selection"
                    className="text-white/60 hover:text-white transition-all p-1.5 hover:bg-white/10 rounded-lg"
                >
                    <X size={15} />
                </button>
            </div>
        </div>

            <ConfirmDialog
                open={confirmRejectOpen}
                title="Reject Selected Enrollments"
                message={`Are you sure you want to reject ${pluralize(selectedCount, 'selected enrollment')}?`}
                confirmLabel="Reject"
                onConfirm={() => { bulkUpdateStatus('rejected'); setConfirmRejectOpen(false); }}
                onCancel={() => setConfirmRejectOpen(false)}
            />

            <Modal
                open={noteModalOpen}
                onClose={() => !savingNote && setNoteModalOpen(false)}
                title={`Add note to ${pluralize(selectedCount, 'enrollment')}`}
                icon={Pencil}
                tone="warning"
                size="sm"
                labelId="bulk-note-title"
                footer={
                    <>
                        <Button variant="ghost" onClick={() => setNoteModalOpen(false)} disabled={savingNote}>Cancel</Button>
                        <Button variant="primary" loading={savingNote} disabled={!bulkNoteText.trim() && bulkNoteMode === 'append'} onClick={() => void handleSaveBulkNote()}>
                            Save note
                        </Button>
                    </>
                }
            >
                <div className="space-y-3">
                    <div className="flex items-center gap-3 text-xs">
                        <label className="inline-flex items-center gap-1.5 cursor-pointer text-primary font-medium">
                            <input
                                type="radio"
                                name="bulk-note-mode"
                                checked={bulkNoteMode === 'append'}
                                onChange={() => setBulkNoteMode('append')}
                                className="accent-brand-500"
                            />
                            Append to existing notes
                        </label>
                        <label className="inline-flex items-center gap-1.5 cursor-pointer text-primary font-medium">
                            <input
                                type="radio"
                                name="bulk-note-mode"
                                checked={bulkNoteMode === 'replace'}
                                onChange={() => setBulkNoteMode('replace')}
                                className="accent-brand-500"
                            />
                            Replace notes
                        </label>
                    </div>
                    <textarea
                        rows={3}
                        value={bulkNoteText}
                        onChange={e => setBulkNoteText(e.target.value)}
                        placeholder={bulkNoteMode === 'append' ? 'Text to append to each selected enrollment…' : 'New note (leave empty to clear existing notes)…'}
                        className="w-full px-3 py-2 bg-surface border border-border-subtle rounded-xl text-sm text-primary focus:outline-hidden focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 resize-none"
                    />
                </div>
            </Modal>
        </>
    );
}
