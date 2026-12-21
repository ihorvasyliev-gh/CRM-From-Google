import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CalendarClock, Plus, Trash2, Check, Loader2, AlertCircle, MapPin, Clock } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import Modal from '../ui/Modal';
import { Button } from '../ui/Button';
import { DateInput } from '../ui/DatePicker';
import ConfirmDialog from '../ConfirmDialog';
import SessionScheduleEditor from './SessionScheduleEditor';
import {
    emptySession,
    formatTimeRange,
    normalizeSession,
    SESSION_COLUMNS,
    sessionDays,
    sessionFromRow,
    sessionToRow,
    type CourseSession,
} from '../../lib/courseSessions';
import { COURSE_SESSIONS_QUERY_KEY } from '../../hooks/useCourseSessions';
import { scheduleProblem } from '../../hooks/useInviteFlow';
import { formatDisplayDate, todayISO } from '../../lib/dateUtils';
import type { EnrollmentRow } from '../../hooks/useEnrollments';
import { showToast } from '../../lib/toast';
import { pluralize } from '../../lib/plural';

interface SessionManagerModalProps {
    open: boolean;
    courseId: string | null;
    courseName: string;
    maxCapacity?: number | null;
    /** Optional YYYY-MM-DD date to expand immediately on open */
    initialDate?: string | null;
    onClose: () => void;
    /** Optional enrollments list for confirmed/pending counts (falls back to React Query cache) */
    enrollments?: readonly EnrollmentRow[];
}

export default function SessionManagerModal({
    open,
    courseId,
    courseName,
    maxCapacity = null,
    initialDate = null,
    onClose,
    enrollments: propEnrollments,
}: SessionManagerModalProps) {
    const queryClient = useQueryClient();
    const [loading, setLoading] = useState(false);
    const [sessions, setSessions] = useState<CourseSession[]>([]);
    const [expandedDate, setExpandedDate] = useState<string | null>(null);
    const [drafts, setDrafts] = useState<Record<string, CourseSession>>({});
    const [savingDate, setSavingDate] = useState<string | null>(null);
    const [newDate, setNewDate] = useState('');
    const [addingDate, setAddingDate] = useState(false);
    const [showPast, setShowPast] = useState(false);
    const [deleteTarget, setDeleteTarget] = useState<{ date: string; activeCount: number } | null>(null);
    const [deleting, setDeleting] = useState(false);
    const [error, setError] = useState('');

    const enrollments = useMemo(
        () => propEnrollments ?? queryClient.getQueryData<EnrollmentRow[]>(['enrollments']) ?? [],
        [propEnrollments, queryClient],
    );

    const loadDates = useCallback(async () => {
        if (!courseId) return;
        setLoading(true);
        setError('');
        try {
            const { data, error: err } = await supabase
                .from('invite_dates')
                .select(SESSION_COLUMNS)
                .eq('course_id', courseId)
                .order('invite_date', { ascending: true });
            if (err) throw err;
            const list = (data || [])
                .map(row => sessionFromRow(row as Parameters<typeof sessionFromRow>[0]))
                .filter((s): s is CourseSession => !!s);
            // If opened for a specific date that isn't saved in invite_dates yet, include an empty placeholder
            if (initialDate && !list.some(s => s.date === initialDate)) {
                list.push(emptySession(initialDate));
                list.sort((a, b) => a.date.localeCompare(b.date));
            }
            setSessions(list);
            setDrafts({});
            if (initialDate) {
                setExpandedDate(initialDate);
                if (initialDate < todayISO()) setShowPast(true);
            } else {
                const today = todayISO();
                const firstUpcoming = list.find(s => s.date >= today);
                setExpandedDate(firstUpcoming?.date ?? list[0]?.date ?? null);
            }
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to load course dates');
        } finally {
            setLoading(false);
        }
    }, [courseId, initialDate]);

    useEffect(() => {
        if (open && courseId) {
            setNewDate('');
            setShowPast(false);
            void loadDates();
        }
    }, [open, courseId, loadDates]);

    const statsByDate = useMemo(() => {
        const map = new Map<string, { confirmed: number; invited: number }>();
        if (!courseId) return map;
        for (const e of enrollments) {
            if (e.course_id !== courseId) continue;
            if (e.status === 'confirmed' && e.confirmed_date) {
                const d = e.confirmed_date.slice(0, 10);
                const cur = map.get(d) ?? { confirmed: 0, invited: 0 };
                cur.confirmed++;
                map.set(d, cur);
            } else if (e.status === 'invited') {
                const dates = e.invited_dates?.length
                    ? e.invited_dates.map(x => x.slice(0, 10))
                    : e.invited_date
                        ? [e.invited_date.slice(0, 10)]
                        : [];
                for (const d of dates) {
                    const cur = map.get(d) ?? { confirmed: 0, invited: 0 };
                    cur.invited++;
                    map.set(d, cur);
                }
            }
        }
        return map;
    }, [enrollments, courseId]);

    const locationSuggestions = useMemo(
        () => [...new Set(sessions.map(s => s.location).filter((l): l is string => !!l))],
        [sessions],
    );

    const today = todayISO();
    const upcomingSessions = sessions.filter(s => s.date >= today);
    const pastSessions = sessions.filter(s => s.date < today).reverse();
    const visibleSessions = showPast ? [...upcomingSessions, ...pastSessions] : upcomingSessions;

    const getSession = (date: string): CourseSession => {
        return drafts[date] ?? sessions.find(s => s.date === date) ?? emptySession(date);
    };

    const updateDraft = (date: string, patch: Partial<Omit<CourseSession, 'date'>>) => {
        const current = getSession(date);
        setDrafts(prev => ({ ...prev, [date]: { ...current, ...patch, date } }));
    };

    const handleSaveSession = async (date: string) => {
        if (!courseId || savingDate) return;
        const draft = normalizeSession(getSession(date));
        const problem = scheduleProblem([draft]);
        if (problem) {
            setError(problem);
            return;
        }
        setSavingDate(date);
        setError('');
        try {
            const { error: upsertErr } = await supabase
                .from('invite_dates')
                .upsert(sessionToRow(courseId, draft), { onConflict: 'course_id,invite_date' });
            if (upsertErr) throw upsertErr;
            setSessions(prev => {
                const exists = prev.some(s => s.date === date);
                const next = exists ? prev.map(s => (s.date === date ? draft : s)) : [...prev, draft];
                return next.sort((a, b) => a.date.localeCompare(b.date));
            });
            setDrafts(prev => {
                const next = { ...prev };
                delete next[date];
                return next;
            });
            queryClient.invalidateQueries({ queryKey: COURSE_SESSIONS_QUERY_KEY });
            queryClient.invalidateQueries({ queryKey: ['invite_dates'] });
            showToast(`Schedule saved for ${formatDisplayDate(date)}`, 'success');
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to save schedule');
        } finally {
            setSavingDate(null);
        }
    };

    const handleAddDate = async () => {
        if (!courseId || !newDate || addingDate) return;
        const cleanDate = newDate.slice(0, 10);
        if (sessions.some(s => s.date === cleanDate)) {
            setExpandedDate(cleanDate);
            setNewDate('');
            return;
        }
        setAddingDate(true);
        setError('');
        try {
            // Inherit latest location/time defaults if present
            const latest = [...sessions].reverse().find(s => s.start_time || s.end_time || s.location);
            const created: CourseSession = {
                date: cleanDate,
                start_time: latest?.start_time ?? null,
                end_time: latest?.end_time ?? null,
                location: latest?.location ?? null,
                days: null,
            };
            const { error: upsertErr } = await supabase
                .from('invite_dates')
                .upsert(sessionToRow(courseId, created), { onConflict: 'course_id,invite_date' });
            if (upsertErr) throw upsertErr;
            setSessions(prev => [...prev, created].sort((a, b) => a.date.localeCompare(b.date)));
            setExpandedDate(cleanDate);
            if (cleanDate < today) setShowPast(true);
            setNewDate('');
            queryClient.invalidateQueries({ queryKey: COURSE_SESSIONS_QUERY_KEY });
            showToast(`Added date ${formatDisplayDate(cleanDate)}`, 'success');
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to add date');
        } finally {
            setAddingDate(false);
        }
    };

    const handleConfirmDelete = async () => {
        if (!courseId || !deleteTarget || deleting) return;
        setDeleting(true);
        setError('');
        try {
            const { date, activeCount } = deleteTarget;
            const { error: rpcErr } = await supabase.rpc('delete_invite_date', {
                p_course_id: courseId,
                p_date: date,
                p_force: activeCount > 0,
            });
            if (rpcErr) {
                if (rpcErr.code === 'PGRST202') {
                    const { error: delErr } = await supabase
                        .from('invite_dates')
                        .delete()
                        .eq('course_id', courseId)
                        .eq('invite_date', date);
                    if (delErr) throw delErr;
                } else {
                    throw rpcErr;
                }
            }
            setSessions(prev => prev.filter(s => s.date !== date));
            setDrafts(prev => {
                const next = { ...prev };
                delete next[date];
                return next;
            });
            if (expandedDate === date) setExpandedDate(null);
            queryClient.invalidateQueries({ queryKey: COURSE_SESSIONS_QUERY_KEY });
            queryClient.invalidateQueries({ queryKey: ['invite_dates'] });
            showToast(`Removed saved date ${formatDisplayDate(date)}`, 'success');
            setDeleteTarget(null);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to delete date');
        } finally {
            setDeleting(false);
        }
    };

    return (
        <>
            <Modal
                open={open}
                onClose={onClose}
                title="Sessions & Dates"
                subtitle={courseName}
                icon={CalendarClock}
                tone="info"
                size="lg"
                labelId="session-manager-title"
                footer={<Button variant="primary" onClick={onClose}>Done</Button>}
            >
                <div className="space-y-4">
                    {error && (
                        <div role="alert" className="flex items-start gap-2 px-3 py-2.5 rounded-xl bg-danger/10 border border-danger/30 text-xs text-status-rejected font-medium">
                            <AlertCircle size={14} className="shrink-0 mt-px" />
                            <span>{error}</span>
                        </div>
                    )}

                    {/* Add new date bar */}
                    <div className="flex flex-wrap items-end gap-2 p-3 rounded-xl bg-surface-elevated/60 border border-border-subtle">
                        <div className="flex-1 min-w-[180px]">
                            <label htmlFor="session-mgr-new-date" className="block text-xs font-semibold text-muted mb-1">
                                Add course date
                            </label>
                            <DateInput
                                id="session-mgr-new-date"
                                value={newDate}
                                onChange={setNewDate}
                                className="w-full px-3 py-2 bg-surface border border-border-subtle rounded-lg text-sm text-primary"
                            />
                        </div>
                        <Button
                            variant="primary"
                            size="md"
                            disabled={!newDate || addingDate}
                            loading={addingDate}
                            onClick={() => void handleAddDate()}
                        >
                            <Plus size={14} /> Add date
                        </Button>
                    </div>

                    {loading ? (
                        <div className="py-10 flex items-center justify-center text-muted text-sm gap-2">
                            <Loader2 size={16} className="animate-spin" /> Loading saved dates…
                        </div>
                    ) : visibleSessions.length === 0 ? (
                        <div className="py-8 text-center rounded-xl border border-dashed border-border-strong text-sm text-muted">
                            <p>No {showPast ? '' : 'upcoming '}saved dates yet.</p>
                            {pastSessions.length > 0 && !showPast && (
                                <button
                                    type="button"
                                    onClick={() => setShowPast(true)}
                                    className="mt-2 text-xs font-semibold text-brand-600 dark:text-brand-400 hover:underline cursor-pointer"
                                >
                                    Show {pastSessions.length} past date{pastSessions.length === 1 ? '' : 's'}
                                </button>
                            )}
                        </div>
                    ) : (
                        <div className="space-y-2.5">
                            {visibleSessions.map(saved => {
                                const d = saved.date;
                                const isPast = d < today;
                                const isExpanded = expandedDate === d;
                                const draft = drafts[d];
                                const effective = draft ?? saved;
                                const isDirty = !!draft && JSON.stringify(normalizeSession(draft)) !== JSON.stringify(normalizeSession(saved));
                                const stats = statsByDate.get(d) ?? { confirmed: 0, invited: 0 };
                                const activeCount = stats.confirmed + stats.invited;
                                const timeStr = formatTimeRange(effective.start_time, effective.end_time);
                                const dayCount = sessionDays(effective).length;

                                return (
                                    <div
                                        key={d}
                                        className={`rounded-xl border transition-colors ${
                                            isExpanded
                                                ? 'border-brand-500/40 bg-surface'
                                                : 'border-border-subtle bg-surface hover:border-border-strong'
                                        }`}
                                    >
                                        <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                                            <button
                                                type="button"
                                                onClick={() => setExpandedDate(isExpanded ? null : d)}
                                                className="flex-1 min-w-0 text-left flex flex-wrap items-center gap-x-2.5 gap-y-1 cursor-pointer"
                                            >
                                                <span className={`text-sm font-bold ${isPast ? 'text-muted' : 'text-primary'}`}>
                                                    {formatDisplayDate(d)}
                                                </span>
                                                {isPast && (
                                                    <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded-sm bg-surface-elevated text-muted">
                                                        Past
                                                    </span>
                                                )}
                                                {dayCount > 1 && (
                                                    <span className="text-[11px] font-semibold px-1.5 py-0.5 rounded-sm bg-info/10 text-status-invited">
                                                        {dayCount} days
                                                    </span>
                                                )}
                                                {timeStr && (
                                                    <span className="inline-flex items-center gap-1 text-xs text-muted tabular-nums">
                                                        <Clock size={11} /> {timeStr}
                                                    </span>
                                                )}
                                                {effective.location && (
                                                    <span className="inline-flex items-center gap-1 text-xs text-muted truncate max-w-[200px]">
                                                        <MapPin size={11} className="shrink-0" /> {effective.location}
                                                    </span>
                                                )}
                                            </button>

                                            <div className="flex items-center gap-1.5 shrink-0">
                                                <span className="text-[11px] font-mono font-semibold px-2 py-0.5 rounded-md bg-success/10 text-status-confirmed">
                                                    {stats.confirmed}{maxCapacity != null ? `/${maxCapacity}` : ''} conf
                                                </span>
                                                {stats.invited > 0 && (
                                                    <span className="text-[11px] font-mono font-semibold px-2 py-0.5 rounded-md bg-info/10 text-status-invited">
                                                        {stats.invited} inv
                                                    </span>
                                                )}
                                                <button
                                                    type="button"
                                                    onClick={() => setDeleteTarget({ date: d, activeCount })}
                                                    aria-label={`Remove ${formatDisplayDate(d)}`}
                                                    title={activeCount > 0 ? `Remove saved date (${activeCount} active enrollments stay untouched)` : 'Remove saved date'}
                                                    className="p-1.5 rounded-lg text-muted hover:text-status-rejected hover:bg-danger/10 transition-colors cursor-pointer"
                                                >
                                                    <Trash2 size={14} />
                                                </button>
                                            </div>
                                        </div>

                                        {isExpanded && (
                                            <div className="px-3.5 pb-3.5 pt-1 border-t border-border-subtle/70 space-y-3">
                                                <SessionScheduleEditor
                                                    session={effective}
                                                    onChange={patch => updateDraft(d, patch)}
                                                    locationSuggestions={locationSuggestions}
                                                />
                                                <div className="flex items-center justify-end gap-2">
                                                    {isDirty && (
                                                        <button
                                                            type="button"
                                                            onClick={() => setDrafts(prev => {
                                                                const next = { ...prev };
                                                                delete next[d];
                                                                return next;
                                                            })}
                                                            className="px-3 py-1.5 text-xs font-semibold text-muted hover:text-primary rounded-lg hover:bg-surface-elevated transition-colors cursor-pointer"
                                                        >
                                                            Reset
                                                        </button>
                                                    )}
                                                    <Button
                                                        variant="primary"
                                                        size="sm"
                                                        disabled={!isDirty || savingDate === d}
                                                        loading={savingDate === d}
                                                        onClick={() => void handleSaveSession(d)}
                                                    >
                                                        <Check size={13} /> Save schedule
                                                    </Button>
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    )}

                    {pastSessions.length > 0 && visibleSessions.length > 0 && (
                        <div className="pt-1 flex justify-center">
                            <button
                                type="button"
                                onClick={() => setShowPast(prev => !prev)}
                                className="text-xs font-semibold text-muted hover:text-primary cursor-pointer"
                            >
                                {showPast ? 'Hide past dates' : `Show ${pastSessions.length} past date${pastSessions.length === 1 ? '' : 's'}`}
                            </button>
                        </div>
                    )}
                </div>
            </Modal>

            <ConfirmDialog
                open={!!deleteTarget}
                title="Remove saved course date?"
                message={
                    deleteTarget && deleteTarget.activeCount > 0
                        ? `${formatDisplayDate(deleteTarget.date)} still has ${pluralize(deleteTarget.activeCount, 'active enrollment')}. Removing it deletes only the saved date & schedule template — existing enrollments are not removed.`
                        : `Remove ${deleteTarget ? formatDisplayDate(deleteTarget.date) : ''} and its saved schedule from ${courseName}?`
                }
                confirmLabel="Remove date"
                variant="danger"
                onConfirm={() => void handleConfirmDelete()}
                onCancel={() => setDeleteTarget(null)}
            />
        </>
    );
}
