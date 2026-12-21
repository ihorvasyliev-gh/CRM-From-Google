import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';
import type { EnrollmentRow } from './useEnrollments';
import type { EnrollmentStatus } from '../lib/types';
import type { ShowToast } from '../lib/toast';
import { changeEnrollmentStatus, linkedRows, statusUpdate } from '../lib/enrollmentStatus';
import { registerBoardUndo, undoStatusChange, UNDO_TOAST_MS } from '../lib/statusUndo';
import { cancelListReload, restoreCachedRows } from '../lib/enrollmentCache';
import { todayISO } from '../lib/dateUtils';
import { fetchOptedOutEmails, partitionByOptOut, skippedNote } from '../lib/emailOptOut';
import { formatPhoneDisplay } from '../lib/contactUtils';
import type { CourseSession } from '../lib/courseSessions';
import { downloadXlsx, type Row as XlsxRow } from '../lib/excelExport';
import { cleanVariant, fullName } from '../lib/types';
import { pluralize } from '../lib/plural';
import { STATUS_CONFIG } from '../lib/statusConfig';


function collectEmails(enrollments: EnrollmentRow[]): string {
    const emails = enrollments
        .map(e => e.students?.email)
        .filter((email): email is string => !!email && email.trim() !== '');
    return [...new Set(emails)].join('; ');
}

function collectPhones(enrollments: EnrollmentRow[]): string[] {
    const seen = new Set<string>();
    const result: string[] = [];
    for (const e of enrollments) {
        const raw = e.students?.phone?.trim();
        if (!raw) continue;
        const formatted = formatPhoneDisplay(raw);
        if (!seen.has(formatted)) {
            seen.add(formatted);
            result.push(formatted);
        }
    }
    return result;
}

interface UseBulkActionsProps {
    enrollments: EnrollmentRow[];
    setEnrollments: React.Dispatch<React.SetStateAction<EnrollmentRow[]>>;
    showToast: ShowToast;
    openInviteModal: (ids: string[], bulk: boolean) => void;
    openConfirmModal: (ids: string[], defaultDate: string, courseId: string) => void;
    sessions?: ReadonlyMap<string, CourseSession>;
}

export function useBulkActions({
    enrollments,
    setEnrollments,
    showToast,
    openInviteModal,
    openConfirmModal,
    sessions,
}: UseBulkActionsProps) {
    const queryClient = useQueryClient();
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

    const toggleSelect = useCallback((id: string) => {
        setSelectedIds(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    }, []);

    /** Removes an id from the selection if present (never adds it, unlike toggleSelect). */
    const deselect = useCallback((id: string) => {
        setSelectedIds(prev => {
            if (!prev.has(id)) return prev;
            const next = new Set(prev);
            next.delete(id);
            return next;
        });
    }, []);

    /**
     * Drops from the selection every card that is no longer shown (filtered out, or gone), so the
     * bar's count and its actions always match the cards the user can see.
     */
    const keepOnly = useCallback((shown: ReadonlySet<string>) => {
        setSelectedIds(prev => {
            if (prev.size === 0) return prev;
            const next = new Set([...prev].filter(id => shown.has(id)));
            return next.size === prev.size ? prev : next;
        });
    }, []);

    /** Adds these ids to the selection (Shift+click on the board picks a run of cards). */
    const selectMany = useCallback((ids: string[]) => {
        setSelectedIds(prev => {
            if (ids.every(id => prev.has(id))) return prev;
            const next = new Set(prev);
            ids.forEach(id => next.add(id));
            return next;
        });
    }, []);

    /** Replaces the selection with these exact ids (Top-N picker in a queue). */
    const replaceSelection = useCallback((ids: string[]) => {
        setSelectedIds(new Set(ids));
    }, []);

    const selectAllInList = useCallback((items: EnrollmentRow[]) => {
        setSelectedIds(prev => {
            const allSelected = items.every(i => prev.has(i.id));
            const next = new Set(prev);
            items.forEach(i => allSelected ? next.delete(i.id) : next.add(i.id));
            return next;
        });
    }, []);

    const clearSelection = useCallback(() => {
        // Keep the same Set instance when already empty so memoized columns don't re-render
        setSelectedIds(prev => (prev.size === 0 ? prev : new Set()));
    }, []);

    const { mutate: mutateBulkStatus, isPending: statusPending } = useMutation({
        mutationFn: ({ newStatus, confirmedDate, explicitIds }: { newStatus: EnrollmentStatus, confirmedDate?: string, explicitIds?: string[] }) => {
            const idSet = explicitIds ? new Set(explicitIds) : selectedIds;
            const chosen = enrollments.filter(e => idSet.has(e.id));
            return changeEnrollmentStatus(enrollments, chosen, newStatus, { confirmedDate, sessions });
        },
        onMutate: async ({ newStatus, confirmedDate, explicitIds }) => {
            cancelListReload(queryClient);
            const previousEnrollments = queryClient.getQueryData<EnrollmentRow[]>(['enrollments']);
            const idSet = explicitIds ? new Set(explicitIds) : selectedIds;
            const source = previousEnrollments ?? enrollments;
            const chosen = source.filter(e => idSet.has(e.id));
            if (chosen.length === 0) return { previousEnrollments, touchedIds: [] as string[] };

            const { alsoUpdate, remove } = linkedRows(source, chosen, newStatus);
            const toUpdate = [...chosen, ...alsoUpdate];
            const fieldsById = new Map(
                toUpdate.map(row => [row.id, statusUpdate(row, newStatus, { confirmedDate, sessions })]),
            );
            const removedIds = new Set(remove.map(e => e.id));
            const touchedIds = [...fieldsById.keys(), ...removedIds];

            setEnrollments(prev => prev
                .filter(e => !removedIds.has(e.id))
                .map(e => fieldsById.has(e.id) ? { ...e, ...fieldsById.get(e.id)! } : e),
            );
            return { previousEnrollments, touchedIds };
        },
        onSuccess: ({ updated, removed, removeFailed, undo: undoData }, { newStatus, explicitIds }) => {
            const saved = new Map(updated.map(snap => [snap.id, snap]));
            const removedIds = new Set(removed.map(e => e.id));
            setEnrollments(prev => prev
                .filter(e => !removedIds.has(e.id))
                .map(e => saved.has(e.id) ? { ...e, ...saved.get(e.id)! } : e)
            );
            if (!explicitIds) setSelectedIds(new Set());
            const statusLabel = STATUS_CONFIG[newStatus]?.label ?? newStatus;

            const undo = () => undoStatusChange({
                queryClient, setEnrollments, undo: undoData, removedRows: removed, showToast,
                doneMessage: 'Bulk status changes undone', failMessage: 'Failed to undo status changes',
            });

            if (removeFailed) {
                queryClient.invalidateQueries({ queryKey: ['enrollments'] });
                showToast(`${pluralize(updated.length, 'enrollment')} → ${statusLabel}, but the requested duplicates could not be removed`, 'error');
                return;
            }
            const removedCount = undoData.removed.length;
            const extra = removedCount > 0 ? `, removed ${pluralize(removedCount, 'other request')}` : '';
            const runUndo = () => { void undo(); };
            registerBoardUndo(runUndo, UNDO_TOAST_MS);
            showToast(`${pluralize(updated.length, 'enrollment')} → ${statusLabel}${extra}`, 'success', {
                action: { label: 'Undo', kind: 'undo', onClick: runUndo },
                duration: UNDO_TOAST_MS,
            });
        },
        onError: (err, _vars, context) => {
            console.error('Bulk status update failed:', err);
            if (context?.previousEnrollments && context.touchedIds.length > 0) {
                restoreCachedRows(queryClient, context.previousEnrollments, context.touchedIds);
            }
            // Some rows may have been written before the failure: show what the database has
            queryClient.invalidateQueries({ queryKey: ['enrollments'] });
            showToast('Error updating status', 'error');
        }
    });

    const { mutate: mutateBulkPriority, isPending: priorityPending } = useMutation({
        mutationFn: async ({ ids, priority }: { ids: string[]; priority: boolean }) => {
            const { error } = await supabase.from('enrollments').update({ is_priority: priority }).in('id', ids);
            if (error) throw error;
            return { ids, priority };
        },
        onMutate: async ({ ids, priority }) => {
            cancelListReload(queryClient);
            const previousEnrollments = queryClient.getQueryData<EnrollmentRow[]>(['enrollments']);
            const idSet = new Set(ids);
            setEnrollments(prev => prev.map(e => idSet.has(e.id) ? { ...e, is_priority: priority } : e));
            return { previousEnrollments, ids };
        },
        onSuccess: ({ ids, priority }) => {
            setSelectedIds(new Set());
            showToast(priority ? `${pluralize(ids.length, 'enrollment')} marked as priority` : `Removed priority from ${pluralize(ids.length, 'enrollment')}`, 'success');
        },
        onError: (_err, _vars, context) => {
            if (context?.previousEnrollments) {
                restoreCachedRows(queryClient, context.previousEnrollments, context.ids);
            } else {
                queryClient.invalidateQueries({ queryKey: ['enrollments'] });
            }
            showToast('Failed to update priority', 'error');
        },
    });

    const { mutateAsync: mutateBulkNote, isPending: notePending } = useMutation({
        mutationFn: async ({ ids, noteText, mode }: { ids: string[]; noteText: string; mode: 'append' | 'replace' }) => {
            const clean = noteText.trim();
            if (mode === 'replace') {
                const { error } = await supabase.from('enrollments').update({ notes: clean || null }).in('id', ids);
                if (error) throw error;
                return { updates: ids.map(id => ({ id, notes: clean })) };
            }
            // Append mode: group rows that end up with the same note text so all blank-note rows
            // (typically the vast majority) update in a single `.in('id', groupIds)` statement.
            const idSet = new Set(ids);
            const rows = enrollments.filter(e => idSet.has(e.id));
            const updates = rows.map(r => {
                const existing = r.notes?.trim() || '';
                const next = existing && clean ? `${existing} · ${clean}` : (clean || existing);
                return { id: r.id, notes: next };
            });
            const grouped = new Map<string, string[]>();
            for (const u of updates) {
                const bucket = grouped.get(u.notes) ?? [];
                bucket.push(u.id);
                grouped.set(u.notes, bucket);
            }
            const results = await Promise.all(
                Array.from(grouped.entries()).map(([note, groupIds]) =>
                    groupIds.length === 1
                        ? supabase.from('enrollments').update({ notes: note || null }).eq('id', groupIds[0])
                        : supabase.from('enrollments').update({ notes: note || null }).in('id', groupIds),
                ),
            );
            const failed = results.find(r => r.error);
            if (failed?.error) throw failed.error;
            return { updates };
        },
        onMutate: async ({ ids, noteText, mode }) => {
            cancelListReload(queryClient);
            const previousEnrollments = queryClient.getQueryData<EnrollmentRow[]>(['enrollments']);
            const clean = noteText.trim();
            const idSet = new Set(ids);
            setEnrollments(prev => prev.map(e => {
                if (!idSet.has(e.id)) return e;
                if (mode === 'replace') return { ...e, notes: clean };
                const existing = e.notes?.trim() || '';
                const next = existing && clean ? `${existing} · ${clean}` : (clean || existing);
                return { ...e, notes: next };
            }));
            return { previousEnrollments, ids };
        },
        onSuccess: ({ updates }) => {
            const byId = new Map(updates.map(u => [u.id, u.notes]));
            setEnrollments(prev => prev.map(e => byId.has(e.id) ? { ...e, notes: byId.get(e.id)! } : e));
            setSelectedIds(new Set());
            showToast(`Note updated on ${pluralize(updates.length, 'enrollment')}`, 'success');
        },
        onError: (_err, _vars, context) => {
            if (context?.previousEnrollments) {
                restoreCachedRows(queryClient, context.previousEnrollments, context.ids);
            } else {
                queryClient.invalidateQueries({ queryKey: ['enrollments'] });
            }
            showToast('Failed to update notes', 'error');
        },
    });

    const busyRef = useRef(false);

    const bulkUpdateStatus = useCallback(async (newStatus: EnrollmentStatus, confirmedDate?: string) => {
        // While a change is being saved a second one waits: the bar shows "saving…"
        if (selectedIds.size === 0 || busyRef.current) return;

        if (newStatus === 'invited') {
            openInviteModal(Array.from(selectedIds), true);
            return;
        }

        if (newStatus === 'confirmed' && !confirmedDate) {
            const ids = Array.from(selectedIds);
            // One course date belongs to one course (the invite dialog has the same rule)
            const chosen = enrollments.filter(e => selectedIds.has(e.id));
            if (new Set(chosen.map(e => e.course_id)).size > 1) {
                showToast('Select people from one course to confirm: a course date belongs to one course.', 'error');
                return;
            }
            const firstId = ids[0];
            const first = enrollments.find(e => e.id === firstId);
            const defaultDate = first?.confirmed_date || first?.invited_date || todayISO();
            if (first) {
                openConfirmModal(ids, defaultDate, first.course_id);
            }
            return;
        }

        mutateBulkStatus({ newStatus, confirmedDate });
    }, [selectedIds, enrollments, openInviteModal, openConfirmModal, mutateBulkStatus, showToast]);

    /** Restores an explicit list of enrollments (e.g. selected rows in SecondaryPanel) to Requested, with Undo. */
    const bulkRestoreIds = useCallback((ids: string[]) => {
        if (ids.length === 0 || busyRef.current) return;
        mutateBulkStatus({ newStatus: 'requested', explicitIds: ids });
    }, [mutateBulkStatus]);

    /** Marks an explicit list of enrollments (e.g. a date cohort group) as Completed, with Undo. */
    const bulkCompleteIds = useCallback((ids: string[]) => {
        if (ids.length === 0 || busyRef.current) return;
        mutateBulkStatus({ newStatus: 'completed', explicitIds: ids });
    }, [mutateBulkStatus]);

    const bulkSetPriority = useCallback((priority: boolean) => {
        if (selectedIds.size === 0 || busyRef.current) return;
        mutateBulkPriority({ ids: Array.from(selectedIds), priority });
    }, [selectedIds, mutateBulkPriority]);

    const bulkAddNote = useCallback(async (noteText: string, mode: 'append' | 'replace' = 'append'): Promise<boolean> => {
        if (selectedIds.size === 0 || busyRef.current) return false;
        try {
            await mutateBulkNote({ ids: Array.from(selectedIds), noteText, mode });
            return true;
        } catch {
            return false;
        }
    }, [selectedIds, mutateBulkNote]);

    const { mutate: mutateBulkDelete, isPending: deletePending } = useMutation({
        mutationFn: async (explicitIds?: string[]) => {
            const ids = explicitIds ?? Array.from(selectedIds);
            const { error } = await supabase.from('enrollments').delete().in('id', ids);
            if (error) throw error;
            return { ids, explicit: !!explicitIds };
        },
        onMutate: async (explicitIds?: string[]) => {
            cancelListReload(queryClient);
            const previousEnrollments = queryClient.getQueryData<EnrollmentRow[]>(['enrollments']);
            const ids = explicitIds ?? Array.from(selectedIds);
            const idSet = new Set(ids);
            setEnrollments(prev => prev.filter(e => !idSet.has(e.id)));
            return { previousEnrollments, ids };
        },
        onSuccess: ({ ids, explicit }) => {
            if (!explicit) setSelectedIds(new Set());
            showToast(`${pluralize(ids.length, 'enrollment')} deleted`, 'success');
        },
        onError: (_err, _variables, context) => {
            if (context?.previousEnrollments) {
                restoreCachedRows(queryClient, context.previousEnrollments, context.ids);
            } else {
                queryClient.invalidateQueries({ queryKey: ['enrollments'] });
            }
            showToast('Failed to delete enrollments', 'error');
        }
    });

    const busy = statusPending || deletePending || priorityPending || notePending;
    useEffect(() => { busyRef.current = busy; }, [busy]);

    const handleBulkDelete = useCallback(async () => {
        if (selectedIds.size === 0 || busyRef.current) return;
        mutateBulkDelete(undefined);
    }, [selectedIds, mutateBulkDelete]);

    const bulkDeleteIds = useCallback((ids: string[]) => {
        if (ids.length === 0 || busyRef.current) return;
        mutateBulkDelete(ids);
    }, [mutateBulkDelete]);

    const handleCopyEmails = useCallback(async (items: EnrollmentRow[], label: string) => {
        let skipped: number;
        try {
            // Leave out people who unsubscribed from our emails
            const optedOut = await fetchOptedOutEmails(items.map(e => e.students?.email));
            const parts = partitionByOptOut(items, e => e.students?.email, optedOut);
            items = parts.allowed;
            skipped = new Set(parts.skipped.map(e => e.students?.email?.trim().toLowerCase())).size;
        } catch (err) {
            console.error('Failed to check the unsubscribe list:', err);
            showToast('Could not check the unsubscribe list. Please try again.', 'error');
            return;
        }
        const emailStr = collectEmails(items);
        if (!emailStr) { showToast(skipped ? 'Everyone selected has unsubscribed from emails' : 'No emails to copy', 'error'); return; }
        try {
            await navigator.clipboard.writeText(emailStr);
            showToast(`${label} emails copied!${skippedNote(skipped)}`, 'success');
        } catch (err) {
            console.error('Clipboard copy failed:', err);
            showToast('Failed to copy emails to clipboard', 'error');
        }
    }, [showToast]);

    const handleCopySelectedEmails = useCallback(async (filteredEnrollments: EnrollmentRow[]) => {
        const selected = filteredEnrollments.filter(e => selectedIds.has(e.id));
        await handleCopyEmails(selected, `${selected.length}`);
    }, [selectedIds, handleCopyEmails]);

    const handleCopySelectedPhones = useCallback(async (filteredEnrollments: EnrollmentRow[]) => {
        const selected = filteredEnrollments.filter(e => selectedIds.has(e.id));
        const phones = collectPhones(selected);
        if (phones.length === 0) {
            showToast('No phone numbers to copy', 'error');
            return;
        }
        try {
            await navigator.clipboard.writeText(phones.join('\n'));
            showToast(`${phones.length} phone number${phones.length === 1 ? '' : 's'} copied!`, 'success');
        } catch (err) {
            console.error('Clipboard copy failed:', err);
            showToast('Failed to copy phone numbers', 'error');
        }
    }, [selectedIds, showToast]);

    const handleExportRosterXlsx = useCallback(async (selected: EnrollmentRow[]) => {
        if (selected.length === 0) return;
        try {
            const header: XlsxRow = [
                'Full Name', 'Email', 'Phone', 'Address', 'Eircode', 'DOB',
                'Course', 'Language', 'Status', 'Course Date', 'Completed Date', 'Notes',
            ].map(v => ({ value: v, fontWeight: 'bold' as const, backgroundColor: '#EEF2FF' }));
            const rows: XlsxRow[] = [
                header,
                ...selected.map(e => {
                    const courseName = e.courses?.name || '';
                    const lang = cleanVariant(courseName, e.course_variant);
                    const courseDate = e.confirmed_date || e.invited_date || '';
                    return [
                        { value: fullName(e.students) || '' },
                        { value: e.students?.email || '' },
                        { value: e.students?.phone ? formatPhoneDisplay(e.students.phone) : '' },
                        { value: e.students?.address || '' },
                        { value: e.students?.eircode || '' },
                        { value: e.students?.dob || '' },
                        { value: courseName },
                        { value: lang },
                        { value: e.status },
                        { value: courseDate ? courseDate.slice(0, 10) : '' },
                        { value: e.completed_date ? e.completed_date.slice(0, 10) : '' },
                        { value: e.notes || '' },
                    ];
                }),
            ];
            const firstCourse = selected[0]?.courses?.name?.replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_|_$/g, '') || 'Roster';
            const sameCourse = selected.every(e => e.course_id === selected[0]?.course_id);
            const fileName = `${sameCourse ? firstCourse : 'Selected_Enrollments'}_${todayISO()}.xlsx`;
            await downloadXlsx([{
                name: 'Roster',
                rows,
                widths: [24, 28, 18, 30, 12, 12, 24, 14, 12, 14, 14, 30],
                stickyRows: 1,
                filterRow: 0,
            }], fileName);
            showToast(`Exported ${pluralize(selected.length, 'enrollment')} to Excel`, 'success');
        } catch (err) {
            console.error('Failed to export roster:', err);
            showToast('Failed to export Excel roster', 'error');
        }
    }, [showToast]);

    return useMemo(() => ({
        selectedIds,
        /** A bulk status change, priority change or delete is being saved */
        busy,
        toggleSelect,
        deselect,
        selectMany,
        replaceSelection,
        keepOnly,
        selectAllInList,
        clearSelection,
        bulkUpdateStatus,
        bulkSetPriority,
        bulkAddNote,
        bulkRestoreIds,
        bulkCompleteIds,
        bulkDeleteIds,
        handleBulkDelete,
        handleCopyEmails,
        handleCopySelectedEmails,
        handleCopySelectedPhones,
        handleExportRosterXlsx,
    }), [
        selectedIds,
        busy,
        toggleSelect,
        deselect,
        selectMany,
        replaceSelection,
        keepOnly,
        selectAllInList,
        clearSelection,
        bulkUpdateStatus,
        bulkSetPriority,
        bulkAddNote,
        bulkRestoreIds,
        bulkCompleteIds,
        bulkDeleteIds,
        handleBulkDelete,
        handleCopyEmails,
        handleCopySelectedEmails,
        handleCopySelectedPhones,
        handleExportRosterXlsx,
    ]);
}
