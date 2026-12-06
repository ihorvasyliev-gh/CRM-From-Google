import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarDays, CheckCircle2, Database, Loader2, Users } from 'lucide-react';
import { Button } from '../ui/Button';
import { fieldCls } from '../ui/styles';
import { supabase } from '../../lib/supabase';
import { fetchAllPages, fetchCourses } from '../../lib/queries';
import { ENROLLMENTS_KEY, isPartialList } from '../../lib/enrollmentCache';
import type { EnrollmentRow } from '../../hooks/useEnrollments';
import { useViewerCourses } from '../Viewer/useViewerData';
import { buildCrmRosterSheet, type CrmRosterRecord } from '../../lib/pdfForms/crmSource';
import type { SheetData } from '../../lib/pdfForms/types';
import { formatDisplayDate } from '../../lib/dateUtils';
import type { Course, EnrollmentStatus, ViewerCourseRosterItem } from '../../lib/types';

type RosterStatusFilter = 'confirmed' | 'completed' | 'invited' | 'requested' | 'all';

const STATUS_OPTIONS: { value: RosterStatusFilter; label: string }[] = [
    { value: 'confirmed', label: 'Confirmed' },
    { value: 'completed', label: 'Completed' },
    { value: 'invited', label: 'Invited' },
    { value: 'requested', label: 'Requested' },
    { value: 'all', label: 'All statuses' },
];

interface AdminRosterRow {
    id: string;
    status: EnrollmentStatus;
    course_variant: string | null;
    created_at: string;
    invited_date: string | null;
    confirmed_date: string | null;
    completed_date: string | null;
    students: {
        first_name: string | null;
        last_name: string | null;
        email: string | null;
        phone: string | null;
        address: string | null;
        eircode: string | null;
        dob: string | null;
    } | null;
}

interface NormalizedRow extends CrmRosterRecord {
    id: string;
    status: EnrollmentStatus;
    sessionDateKey: string;
}

interface CrmRosterSourceProps {
    role: 'admin' | 'viewer';
    onLoadSheet: (sheet: SheetData) => void;
    activeSheetName?: string;
}

function pickSessionDate(row: { status: EnrollmentStatus; completed_date: string | null; confirmed_date: string | null; invited_date: string | null }): string {
    const raw =
        row.status === 'completed'
            ? (row.completed_date || row.confirmed_date || row.invited_date)
            : row.status === 'confirmed'
                ? (row.confirmed_date || row.invited_date)
                : (row.invited_date || row.confirmed_date || row.completed_date);
    return raw ? raw.slice(0, 10) : '';
}

/**
 * Loads a live CRM course cohort (course + status + session date) directly into PDF Forms
 * without exporting and re-uploading an intermediate Excel file.
 */
export default function CrmRosterSource({ role, onLoadSheet, activeSheetName }: CrmRosterSourceProps) {
    const queryClient = useQueryClient();
    const [courseId, setCourseId] = useState('');
    const [status, setStatus] = useState<RosterStatusFilter>('confirmed');
    const [dateFilter, setDateFilter] = useState<string>('all');
    const [showArchived, setShowArchived] = useState(false);

    const adminCoursesQuery = useQuery<Course[]>({
        queryKey: ['courses'],
        queryFn: fetchCourses,
        enabled: role === 'admin',
        staleTime: 60_000,
    });
    const viewerCoursesQuery = useViewerCourses(role === 'viewer');

    const courses = useMemo(() => {
        const list =
            role === 'admin'
                ? (adminCoursesQuery.data ?? []).map(c => ({ id: c.id, name: c.name, archived_at: c.archived_at ?? null }))
                : (viewerCoursesQuery.data ?? []).map(c => ({ id: c.id, name: c.name, archived_at: c.archived_at ?? null }));
        return list
            .filter(c => showArchived || !c.archived_at)
            .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
    }, [role, adminCoursesQuery.data, viewerCoursesQuery.data, showArchived]);

    const archivedCount = useMemo(() => {
        const list = role === 'admin' ? (adminCoursesQuery.data ?? []) : (viewerCoursesQuery.data ?? []);
        return list.filter(c => Boolean(c.archived_at)).length;
    }, [role, adminCoursesQuery.data, viewerCoursesQuery.data]);

    const selectedCourse = courses.find(c => c.id === courseId) ?? null;

    const rosterQuery = useQuery<NormalizedRow[]>({
        queryKey: ['pdf_forms_crm_roster', role, courseId],
        enabled: Boolean(courseId),
        staleTime: 30_000,
        queryFn: async () => {
            if (!courseId) return [];
            if (role === 'admin') {
                const cachedAll = !isPartialList()
                    ? queryClient.getQueryData<EnrollmentRow[]>(ENROLLMENTS_KEY)
                    : undefined;
                const rows: AdminRosterRow[] = cachedAll && cachedAll.length > 0
                    ? cachedAll
                        .filter(e => e.course_id === courseId)
                        .sort((a, b) =>
                            a.created_at !== b.created_at
                                ? (a.created_at < b.created_at ? -1 : 1)
                                : a.id.localeCompare(b.id),
                        )
                    : await fetchAllPages<AdminRosterRow>((from, to) =>
                        supabase
                            .from('enrollments')
                            .select('id, status, course_variant, created_at, invited_date, confirmed_date, completed_date, students(first_name, last_name, email, phone, address, eircode, dob)')
                            .eq('course_id', courseId)
                            .order('created_at', { ascending: true })
                            .order('id', { ascending: true })
                            .range(from, to) as unknown as PromiseLike<{ data: AdminRosterRow[] | null; error: unknown }>,
                    );
                return rows
                    .filter(r => Boolean(Array.isArray(r.students) ? r.students[0] : r.students))
                    .map(r => {
                        const st = Array.isArray(r.students) ? r.students[0] : r.students;
                        const sessionDateKey = pickSessionDate(r);
                        return {
                            id: r.id,
                            status: r.status,
                            sessionDateKey,
                            firstName: st?.first_name ?? '',
                            lastName: st?.last_name ?? '',
                            email: st?.email ?? '',
                            phone: st?.phone ?? '',
                            address: st?.address ?? '',
                            eircode: st?.eircode ?? '',
                            dob: st?.dob ?? '',
                            courseName: selectedCourse?.name ?? '',
                            courseDate: sessionDateKey || null,
                            variant: r.course_variant ?? '',
                            registeredAt: r.created_at,
                        };
                    });
            }

            const rows = await fetchAllPages<ViewerCourseRosterItem>((from, to) => {
                const req = supabase.rpc('get_viewer_course_roster', {
                    p_course_id: courseId,
                    p_status: null,
                    p_search: null,
                }) as unknown as {
                    range?: (f: number, t: number) => PromiseLike<{ data: ViewerCourseRosterItem[] | null; error: unknown }>;
                } & PromiseLike<{ data: ViewerCourseRosterItem[] | null; error: unknown }>;
                return typeof req?.range === 'function' ? req.range(from, to) : req;
            });
            return rows.map(r => {
                const sessionDateKey = pickSessionDate(r);
                return {
                    id: r.enrollment_id,
                    status: r.status,
                    sessionDateKey,
                    firstName: r.first_name ?? '',
                    lastName: r.last_name ?? '',
                    email: r.email ?? '',
                    phone: r.phone ?? '',
                    courseName: selectedCourse?.name ?? '',
                    courseDate: sessionDateKey || null,
                    variant: r.course_variant ?? '',
                    registeredAt: r.created_at,
                };
            });
        },
    });

    const statusRows = useMemo(() => {
        const all = rosterQuery.data ?? [];
        if (status === 'all') return all;
        return all.filter(r => r.status === status);
    }, [rosterQuery.data, status]);

    const sessionDates = useMemo(() => {
        const counts = new Map<string, number>();
        for (const row of statusRows) {
            if (!row.sessionDateKey) continue;
            counts.set(row.sessionDateKey, (counts.get(row.sessionDateKey) ?? 0) + 1);
        }
        return Array.from(counts.entries())
            .map(([date, count]) => ({ date, count }))
            .sort((a, b) => b.date.localeCompare(a.date));
    }, [statusRows]);

    const effectiveDateFilter =
        dateFilter === 'all' || sessionDates.some(d => d.date === dateFilter) ? dateFilter : 'all';

    const matchedRows = useMemo(() => {
        if (effectiveDateFilter === 'all') return statusRows;
        return statusRows.filter(r => r.sessionDateKey === effectiveDateFilter);
    }, [statusRows, effectiveDateFilter]);

    const loadingCourses = role === 'admin' ? adminCoursesQuery.isLoading : viewerCoursesQuery.isLoading;

    const handleLoad = () => {
        if (!selectedCourse || matchedRows.length === 0) return;
        const statusLabel = STATUS_OPTIONS.find(o => o.value === status)?.label;
        const sheet = buildCrmRosterSheet(
            matchedRows.map(r => ({
                ...r,
                courseName: selectedCourse.name,
            })),
            {
                courseName: selectedCourse.name,
                dateLabel: effectiveDateFilter !== 'all' ? formatDisplayDate(effectiveDateFilter) : undefined,
                statusLabel,
            },
        );
        onLoadSheet(sheet);
    };

    return (
        <div className="rounded-xl border border-border-subtle bg-surface-elevated/35 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-primary">
                    <Database size={14} className="text-brand-500" />
                    <span>Load participants directly from a CRM course</span>
                </div>
                {archivedCount > 0 && (
                    <label className="inline-flex items-center gap-1.5 text-xs text-muted cursor-pointer">
                        <input
                            type="checkbox"
                            checked={showArchived}
                            onChange={e => setShowArchived(e.target.checked)}
                            className="accent-brand-500 cursor-pointer"
                        />
                        Include archived ({archivedCount})
                    </label>
                )}
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
                <label className="block">
                    <span className="block text-xs font-semibold text-muted mb-1">Course</span>
                    <select
                        aria-label="CRM course"
                        value={courseId}
                        onChange={e => {
                            setCourseId(e.target.value);
                            setDateFilter('all');
                        }}
                        disabled={loadingCourses}
                        className={`${fieldCls} h-10 text-sm cursor-pointer`}
                    >
                        <option value="">{loadingCourses ? 'Loading courses…' : 'Choose a course…'}</option>
                        {courses.map(c => (
                            <option key={c.id} value={c.id}>
                                {c.name}{c.archived_at ? ' (Archived)' : ''}
                            </option>
                        ))}
                    </select>
                </label>

                <label className="block">
                    <span className="block text-xs font-semibold text-muted mb-1">Status</span>
                    <select
                        aria-label="Enrollment status"
                        value={status}
                        onChange={e => {
                            setStatus(e.target.value as RosterStatusFilter);
                            setDateFilter('all');
                        }}
                        className={`${fieldCls} h-10 text-sm cursor-pointer`}
                    >
                        {STATUS_OPTIONS.map(o => (
                            <option key={o.value} value={o.value}>{o.label}</option>
                        ))}
                    </select>
                </label>

                <label className="block">
                    <span className="block text-xs font-semibold text-muted mb-1">Course date</span>
                    <select
                        aria-label="Course session date"
                        value={effectiveDateFilter}
                        onChange={e => setDateFilter(e.target.value)}
                        disabled={!courseId || rosterQuery.isLoading || sessionDates.length === 0}
                        className={`${fieldCls} h-10 text-sm cursor-pointer`}
                    >
                        <option value="all">All dates ({statusRows.length})</option>
                        {sessionDates.map(d => (
                            <option key={d.date} value={d.date}>
                                {formatDisplayDate(d.date)} ({d.count})
                            </option>
                        ))}
                    </select>
                </label>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="text-xs text-muted flex items-center gap-1.5 min-w-0">
                    {!courseId ? (
                        <span>Pick a course above to load its participants as spreadsheet rows.</span>
                    ) : rosterQuery.isLoading ? (
                        <>
                            <Loader2 size={13} className="animate-spin text-brand-500" />
                            <span>Loading course roster…</span>
                        </>
                    ) : rosterQuery.error ? (
                        <span className="text-status-rejected">Could not load participants for this course.</span>
                    ) : (
                        <>
                            <Users size={13} className="text-brand-500 shrink-0" />
                            <span>
                                <strong className="text-primary tabular-nums">{matchedRows.length}</strong>{' '}
                                {matchedRows.length === 1 ? 'participant' : 'participants'} matched
                                {effectiveDateFilter !== 'all' && (
                                    <span className="inline-flex items-center gap-1 ml-1.5">
                                        <CalendarDays size={11} /> {formatDisplayDate(effectiveDateFilter)}
                                    </span>
                                )}
                            </span>
                        </>
                    )}
                </div>

                <Button
                    variant="primary"
                    size="sm"
                    disabled={!selectedCourse || rosterQuery.isLoading || matchedRows.length === 0}
                    onClick={handleLoad}
                >
                    <Database size={14} />
                    Load {matchedRows.length > 0 ? matchedRows.length : ''} {matchedRows.length === 1 ? 'participant' : 'participants'}
                </Button>
            </div>

            {activeSheetName && (
                <p className="text-xs text-status-confirmed flex items-center gap-1.5">
                    <CheckCircle2 size={13} className="shrink-0" />
                    <span className="truncate">Loaded: <strong className="font-semibold">{activeSheetName}</strong></span>
                </p>
            )}
            {role === 'viewer' && (
                <p className="text-[11px] text-muted">
                    Viewer rosters include name, email, phone, course and date (address, Eircode and date of birth are left blank for privacy).
                </p>
            )}
        </div>
    );
}
