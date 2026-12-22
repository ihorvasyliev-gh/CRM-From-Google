import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { PENDING_COMPLETIONS_KEY, usePendingApprovalsList, useApproveCompletion, useRejectCompletion } from '../hooks/useApprovals';
import { refreshCachedEnrollments } from '../lib/enrollmentCache';
import { PendingCompletionRequest, cleanVariant } from '../lib/types';
import type { NavigateFn } from '../lib/navigation';
import { supabase } from '../lib/supabase';
import { notify } from '../lib/toast';
import DialogLayer from './ui/DialogLayer';
import ConfirmDialog from './ConfirmDialog';
import { DateInput } from './ui/DatePicker';
import SearchInput from './ui/SearchInput';
import { ErrorState } from './ui/States';
import { formatDisplayDate } from '../lib/dateUtils';
import {
    X, CheckCircle, XCircle, Clock, GraduationCap,
    Calendar, CheckSquare, Square, Loader2, AlertCircle, Copy, Edit2, Check,
} from 'lucide-react';
import { errorMessage } from '../lib/errors';
import { pluralize } from '../lib/plural';
import { formatPhoneDisplay } from '../lib/contactUtils';

interface PendingApprovalsModalProps {
    open: boolean;
    onClose: () => void;
    onOpenStudentDetail?: (studentId: string) => void;
    onNavigate?: NavigateFn;
}

function formatDate(dateStr: string | null | undefined) {
    if (!dateStr) return null;
    // Date-only values must not shift a day in negative UTC offsets
    return formatDisplayDate(dateStr) || dateStr;
}

function formatDateTime(dateTimeStr: string | null | undefined) {
    if (!dateTimeStr) return null;
    try {
        const d = new Date(dateTimeStr);
        return `${formatDisplayDate(dateTimeStr)} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    } catch {
        return dateTimeStr;
    }
}

export default function PendingApprovalsModal({
    open,
    onClose,
    onOpenStudentDetail,
    onNavigate,
}: PendingApprovalsModalProps) {
    const queryClient = useQueryClient();
    const { data: pendingList = [], isLoading, error, refetch } = usePendingApprovalsList(open);
    const approveMutation = useApproveCompletion();
    const rejectMutation = useRejectCompletion();

    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
    const lastClickedIdRef = useRef<string | null>(null);
    // One request (its Reject button) or the whole selection
    const [rejectionTargets, setRejectionTargets] = useState<string[] | null>(null);
    const [rejectionReason, setRejectionReason] = useState<string>('');
    // Batch approvals ask first
    const [batchToConfirm, setBatchToConfirm] = useState<string[] | null>(null);
    // Search & course filter
    const [search, setSearch] = useState('');
    const [courseFilter, setCourseFilter] = useState<string>('all');
    // Inline pending_completion_date editing
    const [editingDateId, setEditingDateId] = useState<string | null>(null);
    const [editingDateValue, setEditingDateValue] = useState<string>('');
    const [savingDate, setSavingDate] = useState(false);

    // Course counts for quick filter pills
    const courseOptions = useMemo(() => {
        const map = new Map<string, { id: string; name: string; count: number }>();
        for (const item of pendingList) {
            const existing = map.get(item.course_id);
            if (existing) existing.count += 1;
            else map.set(item.course_id, { id: item.course_id, name: item.course_name, count: 1 });
        }
        return [...map.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    }, [pendingList]);

    // Reset course filter if that course is no longer in the pending list
    const effectiveCourseFilter = courseFilter === 'all' || courseOptions.some(c => c.id === courseFilter)
        ? courseFilter
        : 'all';

    const visibleList = useMemo(() => {
        const q = search.trim().toLowerCase();
        return pendingList.filter(item => {
            if (effectiveCourseFilter !== 'all' && item.course_id !== effectiveCourseFilter) return false;
            if (!q) return true;
            return (
                item.student_name.toLowerCase().includes(q)
                || (item.student_email || '').toLowerCase().includes(q)
                || (item.student_phone || '').toLowerCase().includes(q)
                || item.course_name.toLowerCase().includes(q)
                || (item.completion_requested_by || '').toLowerCase().includes(q)
            );
        });
    }, [pendingList, effectiveCourseFilter, search]);

    const activeCourseOption = effectiveCourseFilter !== 'all'
        ? courseOptions.find(c => c.id === effectiveCourseFilter)
        : undefined;

    // Forget selections for requests that are no longer pending (approved elsewhere, list refreshed)
    useEffect(() => {
        setSelectedIds(prev => {
            const live = new Set(pendingList.map(p => p.enrollment_id));
            const next = new Set([...prev].filter(id => live.has(id)));
            return next.size === prev.size ? prev : next;
        });
    }, [pendingList]);

    const isAllVisibleSelected = visibleList.length > 0 && visibleList.every(p => selectedIds.has(p.enrollment_id));

    const toggleSelectAll = () => {
        if (isAllVisibleSelected) {
            setSelectedIds(prev => {
                const next = new Set(prev);
                visibleList.forEach(p => next.delete(p.enrollment_id));
                return next;
            });
        } else {
            setSelectedIds(prev => {
                const next = new Set(prev);
                visibleList.forEach(p => next.add(p.enrollment_id));
                return next;
            });
        }
    };

    const toggleSelectItem = (id: string, shiftKey = false) => {
        const prevAnchor = lastClickedIdRef.current;
        lastClickedIdRef.current = id;
        if (shiftKey && prevAnchor) {
            const ids = visibleList.map(p => p.enrollment_id);
            const from = ids.indexOf(prevAnchor);
            const to = ids.indexOf(id);
            if (from !== -1 && to !== -1) {
                const [lo, hi] = from < to ? [from, to] : [to, from];
                const range = ids.slice(lo, hi + 1);
                const selectRange = !selectedIds.has(id);
                setSelectedIds(prev => {
                    const next = new Set(prev);
                    for (const rid of range) {
                        if (selectRange) next.add(rid);
                        else next.delete(rid);
                    }
                    return next;
                });
                return;
            }
        }
        setSelectedIds(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    };

    const handleCopyEmail = (email: string) => {
        if (!email) return;
        navigator.clipboard?.writeText(email)
            .then(() => notify({ message: 'Email copied', type: 'success' }))
            .catch(() => notify({ message: 'Could not copy email', type: 'error' }));
    };

    const handleSavePendingDate = async (item: PendingCompletionRequest) => {
        const trimmed = editingDateValue.trim();
        if (!trimmed) {
            notify({ message: 'Please choose a valid completion date', type: 'error' });
            return;
        }
        setSavingDate(true);
        try {
            const { error: updateErr } = await supabase
                .from('enrollments')
                .update({ pending_completion_date: trimmed })
                .eq('id', item.enrollment_id);
            if (updateErr) throw updateErr;
            setEditingDateId(null);
            notify({ message: `Updated requested date to ${formatDate(trimmed)}`, type: 'success' });
            await refetch();
        } catch (err) {
            notify({ message: errorMessage(err, 'Failed to update completion date'), type: 'error' });
        } finally {
            setSavingDate(false);
        }
    };

    const handleUndoSingleApprove = async (item: PendingCompletionRequest) => {
        try {
            const { error: undoErr } = await supabase
                .from('enrollments')
                .update({
                    status: 'confirmed',
                    completed_date: null,
                    completed_at: null,
                    pending_completion_date: item.pending_completion_date,
                    completion_requested_at: item.completion_requested_at,
                    completion_requested_by: item.completion_requested_by,
                })
                .eq('id', item.enrollment_id);
            if (undoErr) throw undoErr;
            queryClient.invalidateQueries({ queryKey: PENDING_COMPLETIONS_KEY });
            void refreshCachedEnrollments(queryClient, [item.enrollment_id]);
            queryClient.invalidateQueries({ queryKey: ['dashboard_stats'] });
            queryClient.invalidateQueries({ queryKey: ['outcomes_graduates'] });
            notify({ message: `Restored ${item.student_name} to pending approvals`, type: 'info' });
        } catch (err) {
            notify({ message: errorMessage(err, 'Could not undo approval'), type: 'error' });
        }
    };

    const handleApproveSingle = async (item: PendingCompletionRequest) => {
        try {
            await approveMutation.mutateAsync({ enrollmentIds: [item.enrollment_id] });
            notify({
                message: `Approved course completion for ${item.student_name} (${item.course_name})`,
                type: 'success',
                duration: 8000,
                action: {
                    label: 'Undo',
                    onClick: () => { void handleUndoSingleApprove(item); },
                },
            });
            setSelectedIds(prev => {
                const next = new Set(prev);
                next.delete(item.enrollment_id);
                return next;
            });
        } catch (err) {
            notify({ message: errorMessage(err, 'Failed to approve request'), type: 'error' });
        }
    };

    const handleApproveBatch = async (ids: string[]) => {
        if (ids.length === 0) return;
        try {
            await approveMutation.mutateAsync({ enrollmentIds: ids });
            notify({
                message: `Approved ${pluralize(ids.length, 'course completion')}`,
                type: 'success',
            });
            setSelectedIds(new Set());
        } catch (err) {
            notify({ message: errorMessage(err, 'Failed to approve requests'), type: 'error' });
        }
    };

    const handleReject = async () => {
        if (!rejectionTargets?.length) return;
        const ids = rejectionTargets;
        try {
            await rejectMutation.mutateAsync({
                enrollmentIds: ids,
                reason: rejectionReason.trim() || undefined,
            });
            notify({
                message: ids.length === 1 ? 'Completion request rejected' : `Rejected ${ids.length} completion requests`,
                type: 'info',
            });
            setRejectionTargets(null);
            setRejectionReason('');
            setSelectedIds(prev => {
                const next = new Set(prev);
                ids.forEach(id => next.delete(id));
                return next;
            });
        } catch (err) {
            notify({ message: errorMessage(err, 'Failed to reject request'), type: 'error' });
        }
    };

    return (
        <>
            <DialogLayer
                open={open}
                onClose={onClose}
                label="Pending approvals"
                className="z-50 flex items-center justify-center p-3 sm:p-6"
                backdropClassName="bg-black/45"
                panelClassName="bg-surface rounded-3xl border border-border-subtle shadow-card max-w-4xl w-full max-h-[90dvh] flex flex-col overflow-hidden"
            >
                {/* Header */}
                <div className="p-4 sm:p-5 border-b border-border-subtle flex items-start sm:items-center justify-between gap-3 shrink-0">
                    <div className="flex items-center gap-3 min-w-0">
                        <div className="p-2.5 bg-amber-500/10 text-status-requested rounded-2xl flex items-center justify-center">
                            <Clock size={22} className="animate-pulse" />
                        </div>
                        <div>
                            <div className="flex items-center gap-2 flex-wrap">
                                <h2 className="text-base sm:text-lg font-bold text-primary tracking-tight">
                                    Pending Course Completions
                                </h2>
                                <span className="text-xs font-bold text-status-requested bg-amber-500/15 border border-amber-500/30 px-2 py-0.5 rounded-full">
                                    {isLoading ? 'Loading…' : `${pendingList.length} pending`}
                                </span>
                            </div>
                            <p className="text-xs text-muted">
                                Review course completion requests submitted by viewers
                            </p>
                        </div>
                    </div>

                    <button
                        type="button"
                        onClick={onClose}
                        aria-label="Close"
                        className="p-2 text-muted hover:text-primary hover:bg-surface-elevated rounded-xl transition-all"
                        title="Close modal"
                    >
                        <X size={20} />
                    </button>
                </div>

                {/* Search + Course filter pills */}
                {pendingList.length > 1 && (
                    <div className="px-4 sm:px-5 py-2.5 border-b border-border-subtle/70 bg-surface-elevated/10 space-y-2 shrink-0">
                        <div className="flex flex-wrap items-center gap-2">
                            <SearchInput
                                value={search}
                                onChange={setSearch}
                                placeholder="Filter by student, email, course or requester…"
                                wrapperClassName="flex-1 min-w-[200px]"
                                aria-label="Filter pending approvals"
                            />
                            {courseOptions.length > 1 && (
                                <div className="flex flex-wrap items-center gap-1.5">
                                    <button
                                        type="button"
                                        onClick={() => setCourseFilter('all')}
                                        className={`h-7 px-2.5 rounded-lg text-xs font-semibold transition-colors ${
                                            effectiveCourseFilter === 'all'
                                                ? 'bg-brand-500 text-white'
                                                : 'bg-surface border border-border-subtle text-muted hover:text-primary'
                                        }`}
                                    >
                                        {`All (${pendingList.length})`}
                                    </button>
                                    {courseOptions.map(c => (
                                        <button
                                            key={c.id}
                                            type="button"
                                            onClick={() => setCourseFilter(c.id)}
                                            className={`h-7 px-2.5 rounded-lg text-xs font-semibold transition-colors ${
                                                effectiveCourseFilter === c.id
                                                    ? 'bg-brand-500 text-white'
                                                    : 'bg-surface border border-border-subtle text-muted hover:text-primary'
                                            }`}
                                        >
                                            {`${c.name} (${c.count})`}
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>
                    </div>
                )}

                {/* Batch Action Toolbar */}
                {pendingList.length > 0 && (
                    <div className="px-4 sm:px-5 py-3 border-b border-border-subtle/70 bg-surface-elevated/20 flex flex-wrap items-center justify-between gap-3 shrink-0">
                        <button
                            type="button"
                            onClick={toggleSelectAll}
                            aria-pressed={isAllVisibleSelected}
                            className="flex items-center gap-1.5 text-xs font-semibold text-primary hover:text-brand-500 transition-colors"
                        >
                            {isAllVisibleSelected ? <CheckSquare size={16} className="text-brand-500" /> : <Square size={16} />}
                            <span>Select All ({visibleList.length})</span>
                        </button>

                        <div className="flex items-center gap-2">
                            {selectedIds.size > 0 ? (
                                <>
                                    <button
                                        onClick={() => { setRejectionTargets(Array.from(selectedIds)); setRejectionReason(''); }}
                                        disabled={approveMutation.isPending || rejectMutation.isPending}
                                        className="px-3.5 py-1.5 text-xs font-semibold text-status-rejected bg-danger/10 hover:bg-danger/20 rounded-xl transition-all flex items-center gap-1.5 disabled:opacity-50"
                                    >
                                        <XCircle size={14} />
                                        <span>Reject Selected ({selectedIds.size})</span>
                                    </button>
                                    <button
                                        onClick={() => setBatchToConfirm(Array.from(selectedIds))}
                                        disabled={approveMutation.isPending}
                                        className="px-3.5 py-1.5 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl transition-all flex items-center gap-1.5 shadow-xs disabled:opacity-50"
                                    >
                                        {approveMutation.isPending ? <Loader2 size={13} className="animate-spin" /> : <CheckCircle size={14} />}
                                        <span>Approve Selected ({selectedIds.size})</span>
                                    </button>
                                </>
                            ) : activeCourseOption && visibleList.length > 0 ? (
                                <button
                                    onClick={() => setBatchToConfirm(visibleList.map(p => p.enrollment_id))}
                                    disabled={approveMutation.isPending}
                                    className="px-3.5 py-1.5 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl transition-all flex items-center gap-1.5 shadow-xs disabled:opacity-50"
                                >
                                    {approveMutation.isPending ? <Loader2 size={13} className="animate-spin" /> : <GraduationCap size={14} />}
                                    <span>Approve All for {activeCourseOption.name} ({visibleList.length})</span>
                                </button>
                            ) : (
                                <button
                                    onClick={() => setBatchToConfirm(visibleList.map(p => p.enrollment_id))}
                                    disabled={approveMutation.isPending || visibleList.length === 0}
                                    className="px-3.5 py-1.5 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl transition-all flex items-center gap-1.5 shadow-xs disabled:opacity-50"
                                >
                                    {approveMutation.isPending ? <Loader2 size={13} className="animate-spin" /> : <GraduationCap size={14} />}
                                    <span>Approve All ({visibleList.length})</span>
                                </button>
                            )}
                        </div>
                    </div>
                )}

                {/* Content List */}
                <div className="flex-1 overflow-y-auto p-3 sm:p-5 space-y-3">
                    {isLoading ? (
                        <div className="flex flex-col items-center justify-center py-20 gap-3 text-muted">
                            <Loader2 size={32} className="animate-spin text-brand-500" />
                            <span className="text-xs font-semibold">Loading pending approvals...</span>
                        </div>
                    ) : error ? (
                        <ErrorState title="Couldn't load the requests" error={error} onRetry={() => refetch()} />
                    ) : pendingList.length === 0 ? (
                        <div className="text-center py-16">
                            <div className="w-14 h-14 bg-emerald-500/10 text-status-confirmed rounded-2xl flex items-center justify-center mx-auto mb-3">
                                <CheckCircle size={28} />
                            </div>
                            <h3 className="text-base font-bold text-primary">All caught up!</h3>
                            <p className="text-xs text-muted mt-1 max-w-sm mx-auto">
                                There are no pending course completion requests waiting for approval.
                            </p>
                        </div>
                    ) : visibleList.length === 0 ? (
                        <div className="text-center py-12 space-y-2">
                            <p className="text-sm font-semibold text-primary">No requests match your filter</p>
                            <button
                                type="button"
                                onClick={() => { setSearch(''); setCourseFilter('all'); }}
                                className="px-3 py-1.5 text-xs font-semibold text-brand-600 dark:text-brand-400 bg-brand-500/10 hover:bg-brand-500/15 rounded-xl"
                            >
                                Reset filter
                            </button>
                        </div>
                    ) : (
                        visibleList.map(item => {
                            const isSelected = selectedIds.has(item.enrollment_id);
                            const isEditingDate = editingDateId === item.enrollment_id;
                            return (
                                <div
                                    key={item.enrollment_id}
                                    className={`p-4 rounded-2xl border transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
                                        isSelected
                                            ? 'bg-brand-500/5 border-brand-500 shadow-xs'
                                            : 'bg-surface border-border-subtle hover:border-border-strong'
                                    }`}
                                >
                                    {/* Left: Checkbox + Student details */}
                                    <div className="flex items-start gap-3 min-w-0 flex-1">
                                        <button
                                            type="button"
                                            onClick={e => {
                                                if (e.shiftKey) window.getSelection?.()?.removeAllRanges();
                                                toggleSelectItem(item.enrollment_id, e.shiftKey);
                                            }}
                                            aria-pressed={isSelected}
                                            aria-label={`Select ${item.student_name}`}
                                            className="mt-1 text-muted hover:text-brand-500 transition-colors shrink-0"
                                        >
                                            {isSelected ? <CheckSquare size={18} className="text-brand-500" /> : <Square size={18} />}
                                        </button>

                                        <div className="min-w-0 flex-1 space-y-1">
                                            <div className="flex items-center gap-2 flex-wrap">
                                                {onOpenStudentDetail ? (
                                                    <button
                                                        type="button"
                                                        onClick={() => onOpenStudentDetail(item.student_id)}
                                                        className="font-bold text-primary hover:text-brand-600 dark:hover:text-brand-400 text-sm text-left underline-offset-2 hover:underline transition-colors"
                                                    >
                                                        {item.student_name}
                                                    </button>
                                                ) : (
                                                    <h4 className="font-bold text-primary text-sm">
                                                        {item.student_name}
                                                    </h4>
                                                )}
                                                {onNavigate ? (
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            onClose();
                                                            onNavigate('enrollments', {
                                                                courseId: item.course_id,
                                                                courseDate: item.confirmed_date || undefined,
                                                                status: 'confirmed',
                                                            });
                                                        }}
                                                        className="text-xs font-bold text-brand-600 dark:text-brand-400 bg-brand-500/10 hover:bg-brand-500/20 px-2 py-0.5 rounded-md transition-colors"
                                                        title="Open course cohort on Enrollment Board"
                                                    >
                                                        {item.course_name}
                                                    </button>
                                                ) : (
                                                    <span className="text-xs font-bold text-brand-600 dark:text-brand-400 bg-brand-500/10 px-2 py-0.5 rounded-md">
                                                        {item.course_name}
                                                    </span>
                                                )}
                                                {item.course_variant && (
                                                    <span className="text-xs bg-surface-elevated text-muted px-1.5 py-0.5 rounded-sm border border-border-subtle">
                                                        {cleanVariant(item.course_name, item.course_variant)}
                                                    </span>
                                                )}
                                            </div>

                                            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-muted">
                                                {item.student_email && (
                                                    <span className="inline-flex items-center gap-1">
                                                        <span>{item.student_email}</span>
                                                        <button
                                                            type="button"
                                                            onClick={() => handleCopyEmail(item.student_email)}
                                                            aria-label={`Copy email for ${item.student_name}`}
                                                            title="Copy email"
                                                            className="p-0.5 text-muted hover:text-brand-500 rounded-sm transition-colors"
                                                        >
                                                            <Copy size={11} />
                                                        </button>
                                                    </span>
                                                )}
                                                {item.student_phone && (
                                                    <span>• <a href={`tel:${item.student_phone.replace(/[^\d+]/g, '')}`} className="hover:text-brand-500 underline-offset-2 hover:underline">{formatPhoneDisplay(item.student_phone)}</a></span>
                                                )}
                                            </div>

                                            {/* Request Info Bar */}
                                            <div className="flex flex-wrap items-center gap-3 pt-1 text-xs">
                                                {isEditingDate ? (
                                                    <div className="inline-flex items-center gap-1.5 bg-surface-elevated px-2 py-1 rounded-lg border border-border-strong">
                                                        <DateInput
                                                            value={editingDateValue}
                                                            onChange={setEditingDateValue}
                                                            aria-label="Edit requested completion date"
                                                            className="h-7 text-xs w-36"
                                                        />
                                                        <button
                                                            type="button"
                                                            disabled={savingDate || !editingDateValue}
                                                            onClick={() => void handleSavePendingDate(item)}
                                                            className="p-1 text-emerald-600 hover:bg-emerald-500/15 rounded-md disabled:opacity-50"
                                                            title="Save date"
                                                            aria-label="Save completion date"
                                                        >
                                                            {savingDate ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
                                                        </button>
                                                        <button
                                                            type="button"
                                                            disabled={savingDate}
                                                            onClick={() => setEditingDateId(null)}
                                                            className="p-1 text-muted hover:text-primary rounded-md"
                                                            title="Cancel"
                                                            aria-label="Cancel date edit"
                                                        >
                                                            <X size={13} />
                                                        </button>
                                                    </div>
                                                ) : (
                                                    <span className="text-status-confirmed font-bold inline-flex items-center gap-1 bg-emerald-500/10 px-2 py-0.5 rounded-lg border border-emerald-500/20">
                                                        <Calendar size={12} />
                                                        Requested Completion Date: <strong>{formatDate(item.pending_completion_date)}</strong>
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                setEditingDateId(item.enrollment_id);
                                                                setEditingDateValue(item.pending_completion_date || '');
                                                            }}
                                                            aria-label={`Edit completion date for ${item.student_name}`}
                                                            title="Edit requested completion date"
                                                            className="ml-0.5 p-0.5 text-status-confirmed/70 hover:text-status-confirmed rounded-sm transition-colors"
                                                        >
                                                            <Edit2 size={11} />
                                                        </button>
                                                    </span>
                                                )}
                                                <span className="text-muted">
                                                    Submitted by: <strong className="text-primary font-medium">{item.completion_requested_by || 'Viewer'}</strong> on {formatDateTime(item.completion_requested_at)}
                                                </span>
                                            </div>
                                        </div>
                                    </div>

                                    {/* Right: Actions */}
                                    <div className="flex items-center gap-2 shrink-0 sm:self-center [&>button]:flex-1 sm:[&>button]:flex-none [&>button]:justify-center">
                                        <button
                                            onClick={() => handleApproveSingle(item)}
                                            disabled={approveMutation.isPending || rejectMutation.isPending}
                                            className="px-3 py-1.5 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 rounded-xl transition-all flex items-center gap-1.5 shadow-xs active:scale-95"
                                            title="Approve completion"
                                        >
                                            <CheckCircle size={14} />
                                            <span>Approve</span>
                                        </button>

                                        <button
                                            onClick={() => {
                                                setRejectionTargets([item.enrollment_id]);
                                                setRejectionReason('');
                                            }}
                                            disabled={approveMutation.isPending || rejectMutation.isPending}
                                            className="px-3 py-1.5 text-xs font-semibold text-status-rejected bg-danger/10 hover:bg-danger/20 rounded-xl transition-all flex items-center gap-1.5 active:scale-95"
                                            title="Reject completion request"
                                        >
                                            <XCircle size={14} />
                                            <span>Reject</span>
                                        </button>
                                    </div>
                                </div>
                            );
                        })
                    )}
                </div>

                {/* Footer */}
                <div className="p-3 sm:p-4 pb-[max(env(safe-area-inset-bottom),0.75rem)] border-t border-border-subtle bg-surface-elevated/40 flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-2 sm:gap-3 text-xs text-muted shrink-0">
                    <span>Approving marks the student <strong className="text-teal-600 dark:text-teal-400 font-bold">Completed</strong> with the date shown above.</span>
                    <button
                        type="button"
                        onClick={onClose}
                        className="px-4 py-2 sm:py-1.5 bg-surface border border-border-subtle hover:bg-surface-elevated text-primary font-semibold rounded-xl transition-all"
                    >
                        Close
                    </button>
                </div>
            </DialogLayer>

            <ConfirmDialog
                open={!!batchToConfirm}
                variant="warning"
                title={`Approve ${batchToConfirm?.length ?? 0} completion${batchToConfirm?.length === 1 ? '' : 's'}?`}
                message="Each student will be marked Completed with the date shown. This can't be undone from here."
                confirmLabel="Approve"
                onCancel={() => setBatchToConfirm(null)}
                onConfirm={async () => {
                    const ids = batchToConfirm ?? [];
                    setBatchToConfirm(null);
                    await handleApproveBatch(ids);
                }}
            />

            {/* Rejection Prompt Modal */}
            <DialogLayer
                open={!!rejectionTargets}
                onClose={() => setRejectionTargets(null)}
                label="Reject Completion Request"
                className="z-60 flex items-center justify-center p-4"
                backdropClassName="bg-black/45"
                panelClassName="bg-surface rounded-2xl border border-border-subtle shadow-card max-w-sm w-full p-5 space-y-3"
            >
                <div className="flex items-center gap-2.5 text-red-500">
                    <AlertCircle size={20} />
                    <h3 className="font-bold text-sm text-primary">
                        {rejectionTargets && rejectionTargets.length > 1 ? `Reject ${rejectionTargets.length} Completion Requests` : 'Reject Completion Request'}
                    </h3>
                </div>
                <p className="text-xs text-muted">
                    Provide an optional reason for rejecting. The requester will see this note.
                </p>
                <textarea
                    autoFocus
                    placeholder="Reason (optional, e.g. Student missed final test)..."
                    value={rejectionReason}
                    onChange={e => setRejectionReason(e.target.value)}
                    rows={3}
                    className="w-full p-2.5 bg-surface-elevated border border-border-strong rounded-xl text-xs text-primary focus:outline-hidden focus:ring-2 focus:ring-red-500/50"
                />
                <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                        onClick={() => setRejectionTargets(null)}
                        className="px-3 py-1.5 text-xs text-muted hover:text-primary rounded-xl"
                    >
                        Cancel
                    </button>
                    <button
                        onClick={handleReject}
                        disabled={rejectMutation.isPending}
                        className="px-3 py-1.5 text-xs font-bold text-white bg-red-600 hover:bg-red-700 rounded-xl transition-all flex items-center gap-1 shadow-xs"
                    >
                        {rejectMutation.isPending && <Loader2 size={12} className="animate-spin" />}
                        <span>Confirm Rejection</span>
                    </button>
                </div>
            </DialogLayer>
        </>
    );
}
