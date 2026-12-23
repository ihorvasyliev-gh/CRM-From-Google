import { Suspense, useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';
import { lazyWithRetry } from '../lib/lazyWithRetry';
import { Plus, Edit2, Trash2, Users, BookOpen, Languages, Globe, ArrowRight, FileOutput, FileText, Archive, ArchiveRestore, Copy, ArrowUpDown, CalendarDays, CalendarPlus } from 'lucide-react';
import SearchInput from './ui/SearchInput';
import Badge from './ui/Badge';
import { Toolbar } from './ui/Card';
import { Button, IconButton } from './ui/Button';
import { EmptyState } from './ui/States';
import { Course, CourseEmailInfo, type EnrollmentStatus } from '../lib/types';
import { CustomTooltip } from './ui/Tooltip';
import { useDialogMount } from '../hooks/usePresence';
import ConfirmDialog from './ConfirmDialog';
import { notify } from '../lib/toast';
import { useDebounce } from '../hooks/useDebounce';
import { usePersistentState } from '../hooks/usePersistentState';
import { useCourseDates } from '../hooks/useCourseDates';
import { formatDayDateShort } from '../lib/dateUtils';
import { placesOf, whenLabel, type ScheduleCourse } from '../lib/publicSchedule';
import { readAllEnrollments, type EnrollmentRow } from '../hooks/useEnrollments';
import { coursePreset, fetchDocumentTemplates } from '../lib/documentTemplates';
import {
    COURSE_ENROLLMENT_COUNTS_KEY,
    courseEmailTemplatesKey,
    fetchCourseEmailTemplates,
    fetchCourseEnrollmentCounts,
    fetchCourses,
    type CourseEnrollmentCount,
} from '../lib/queries';
import { ENROLLMENTS_KEY, removeCachedEnrollments, updateCachedRelations } from '../lib/enrollmentCache';

const CourseModal = lazyWithRetry(() => import('./CourseModal'));

type EnrollmentCount = CourseEnrollmentCount;

type CourseSort = 'name' | 'next' | 'requested' | 'active';

const isCourseSort = (v: unknown): v is CourseSort => v === 'name' || v === 'next' || v === 'requested' || v === 'active';
const isString = (v: unknown): v is string => typeof v === 'string';
const isBoolean = (v: unknown): v is boolean => typeof v === 'boolean';

/** The course's next date and how full it is; opens the board on that date. */
function NextDate({ schedule, onOpen }: { schedule: ScheduleCourse | undefined; onOpen: (date: string) => void }) {
    const next = schedule?.dates[0];
    if (!schedule || !next) {
        return (
            <p className="flex items-center gap-1.5 h-8 text-xs text-muted">
                <CalendarPlus size={13} className="shrink-0" aria-hidden /> No date planned
            </p>
        );
    }
    const { date } = next.session;
    const { state } = placesOf(schedule.capacity, next.confirmed);
    const more = schedule.dates.length - 1;
    return (
        <button
            type="button"
            onClick={e => { e.stopPropagation(); onOpen(date); }}
            title="Open the board on this date"
            className="w-full flex items-center gap-1.5 h-8 px-2.5 rounded-lg bg-surface-elevated/60 hover:bg-surface-elevated border border-border-subtle hover:border-border-strong text-xs text-muted text-left transition-colors"
        >
            <CalendarDays size={13} className="shrink-0 text-brand-500" aria-hidden />
            <span className="font-semibold text-primary whitespace-nowrap">{formatDayDateShort(date)}</span>
            <span className="truncate">{whenLabel(date)}{more > 0 && ` · +${more} more`}</span>
            <span className={`ml-auto shrink-0 font-semibold tabular-nums ${
                state === 'full' ? 'text-status-rejected' : state === 'filling' ? 'text-status-requested' : 'text-status-confirmed'
            }`}>
                {schedule.capacity == null ? `${next.confirmed} confirmed` : `${next.confirmed}/${schedule.capacity}${state === 'full' ? ' full' : ' confirmed'}`}
            </span>
        </button>
    );
}

// ─── Status Bar (extracted to module-level) ────────────────
function StatusBar({
    counts,
    onSelectStatus,
}: {
    counts: EnrollmentCount | undefined;
    onSelectStatus?: (status: EnrollmentStatus) => void;
}) {
    // In the board's order, in the colours used everywhere else
    const segments: Array<{ key: EnrollmentStatus; color: string; count: number; label: string }> = [
        { key: 'requested', color: 'var(--color-requested)', count: counts?.requested ?? 0, label: 'Requested' },
        { key: 'invited', color: 'var(--color-invited)', count: counts?.invited ?? 0, label: 'Invited' },
        { key: 'confirmed', color: 'var(--color-confirmed)', count: counts?.confirmed ?? 0, label: 'Confirmed' },
        { key: 'completed', color: 'var(--color-completed)', count: counts?.completed ?? 0, label: 'Completed' },
        { key: 'withdrawn', color: 'var(--chart-neutral)', count: counts?.withdrawn ?? 0, label: 'Withdrawn' },
        { key: 'rejected', color: 'var(--chart-rose)', count: counts?.rejected ?? 0, label: 'Rejected' },
    ];

    const visible = segments.filter(s => s.count > 0);
    const barTotal = visible.reduce((sum, s) => sum + s.count, 0);

    return (
        <div className="flex flex-col gap-2.5">
            <div className="flex h-2 w-full rounded-full overflow-hidden bg-border-subtle gap-px">
                {barTotal > 0 && visible.map(s => (
                    <div
                        key={s.key}
                        title={`${s.label}: ${s.count}`}
                        className="h-full transition-[width] duration-700 ease-out first:rounded-l-full last:rounded-r-full"
                        style={{ width: `${(s.count / barTotal) * 100}%`, backgroundColor: s.color }}
                    />
                ))}
            </div>
            {/* Legend: the statuses that have someone in them (clickable to open board on that status) */}
            <div className="flex flex-wrap gap-x-2.5 gap-y-1 min-h-4">
                {visible.length === 0 ? (
                    <span className="text-xs text-muted">No enrollments yet</span>
                ) : visible.map(s => (
                    onSelectStatus ? (
                        <button
                            key={s.key}
                            type="button"
                            onClick={e => {
                                e.stopPropagation();
                                onSelectStatus(s.key);
                            }}
                            title={`Open board filtered to ${s.label}`}
                            className="flex items-center gap-1.5 text-xs text-muted hover:text-primary hover:underline font-medium tabular-nums cursor-pointer"
                        >
                            <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: s.color }} />
                            {s.count} {s.label}
                        </button>
                    ) : (
                        <span key={s.key} className="flex items-center gap-1.5 text-xs text-muted font-medium tabular-nums">
                            <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: s.color }} />
                            {s.count} {s.label}
                        </span>
                    )
                ))}
            </div>
        </div>
    );
}

export default function CourseList() {
    const navigate = useNavigate();
    const queryClient = useQueryClient();

    const { data: courses = [], isLoading: coursesLoading } = useQuery({
        queryKey: ['courses'],
        queryFn: fetchCourses,
    });

    const { data: enrollmentCounts = {}, isLoading: countsLoading } = useQuery({
        queryKey: COURSE_ENROLLMENT_COUNTS_KEY,
        queryFn: () => fetchCourseEnrollmentCounts(readAllEnrollments),
    });

    const { data: courseDates } = useCourseDates();

    const loading = coursesLoading || countsLoading;

    // This page is not kept in the background like the others, so it remembers what was typed and chosen
    const [search, setSearch] = usePersistentState('courses.search', '', { validate: isString });
    const debouncedSearch = useDebounce(search, 300);
    const [modalOpen, setModalOpen] = useState(false);
    // Kept while it animates out; each opening starts fresh
    const courseModalMount = useDialogMount(modalOpen);
    const [editingCourse, setEditingCourse] = useState<Course | null>(null);
    const [loadingEmailTemplates, setLoadingEmailTemplates] = useState(false);
    const [deleteTarget, setDeleteTarget] = useState<Course | null>(null);

    // Dashboard "+ Course" quick action lands here with { openCreate: true }
    const location = useLocation();
    useEffect(() => {
        if ((location.state as { openCreate?: boolean } | null)?.openCreate) {
            setEditingCourse(null);
            setLoadingEmailTemplates(false);
            setModalOpen(true);
            // Clear the flag so a refresh / back navigation doesn't reopen the modal
            navigate(location.pathname, { replace: true, state: null });
        }
    }, [location.state, location.pathname, navigate]);

    // All document templates — active ones can be picked, and switched-off ones already picked remain visible in CourseModal
    const { data: allTemplates = [] } = useQuery({ queryKey: ['doc_templates'], queryFn: fetchDocumentTemplates });

    // Helper to update courses cache optimistically
    const setCourses = useCallback((updater: (prev: Course[]) => Course[]) => {
        queryClient.setQueryData<Course[]>(['courses'], (old = []) => updater(old));
    }, [queryClient]);

    async function handleSave(data: { id?: string; name: string; requires_english?: boolean; max_capacity?: number | null; template_ids: string[]; email_templates: CourseEmailInfo }) {
        const maxCapacity = data.max_capacity ?? null;
        if (data.id) {
            const { error } = await supabase
                .from('courses')
                .update({ name: data.name, requires_english: data.requires_english ?? false, max_capacity: maxCapacity, template_ids: data.template_ids, email_templates: data.email_templates })
                .eq('id', data.id);
            if (error) throw new Error(error.message);
            setCourses(prev => prev.map(c => c.id === data.id ? { ...c, name: data.name, requires_english: data.requires_english, max_capacity: maxCapacity, template_ids: data.template_ids, email_templates: data.email_templates } : c));
            queryClient.setQueryData(courseEmailTemplatesKey(data.id), data.email_templates);
            // Its enrollments show the new name and settings, without reloading every enrollment
            updateCachedRelations(queryClient, { courses: [{ id: data.id, name: data.name, requires_english: data.requires_english ?? false, max_capacity: maxCapacity }] });
            queryClient.invalidateQueries({ queryKey: ['course_enrollment_counts'] });
            // Other lists of courses (documents) and open student cards show the new name too
            queryClient.invalidateQueries({ queryKey: ['courses'] });
            queryClient.invalidateQueries({ queryKey: [...ENROLLMENTS_KEY, 'by_student'] });
            notify({ message: 'Course updated', type: 'success' });
        } else {
            const { data: inserted, error } = await supabase
                .from('courses')
                .insert({ name: data.name, requires_english: data.requires_english ?? false, max_capacity: maxCapacity, template_ids: data.template_ids, email_templates: data.email_templates })
                .select();
            if (error) throw new Error(error.message);
            if (inserted?.[0]) {
                setCourses(prev => [...prev, inserted[0]].sort((a, b) => a.name.localeCompare(b.name)));
                queryClient.setQueryData(courseEmailTemplatesKey(inserted[0].id), data.email_templates);
            }
            queryClient.invalidateQueries({ queryKey: ['course_enrollment_counts'] });
            queryClient.invalidateQueries({ queryKey: ['courses'] });
            notify({ message: 'Course created', type: 'success' });
        }
    }

    /** The English chip switches the course in one click; the toast offers to switch it back */
    async function setCourseEnglish(course: Course, requiresEnglish: boolean, offerUndo = true) {
        // Optimistic update
        setCourses(prev => prev.map(c => c.id === course.id ? { ...c, requires_english: requiresEnglish } : c));
        try {
            const { error } = await supabase
                .from('courses')
                .update({ requires_english: requiresEnglish })
                .eq('id', course.id);
            if (error) throw error;
            updateCachedRelations(queryClient, { courses: [{ id: course.id, requires_english: requiresEnglish }] });
            queryClient.invalidateQueries({ queryKey: ['course_enrollment_counts'] });
            notify({
                message: `${course.name}: invitation letter switched to ${requiresEnglish ? 'High English' : 'Standard'}`,
                type: 'success',
                ...(offerUndo && { action: { label: 'Undo', kind: 'undo', onClick: () => void setCourseEnglish(course, !requiresEnglish, false) } }),
            });
        } catch {
            // Rollback on error
            setCourses(prev => prev.map(c => c.id === course.id ? { ...c, requires_english: !requiresEnglish } : c));
            notify({ message: 'Failed to update course template', type: 'error' });
        }
    }

    async function handleDelete() {
        if (!deleteTarget) return;
        const { error } = await supabase.from('courses').delete().eq('id', deleteTarget.id);
        if (error) {
            notify({ message: 'Failed to delete course', type: 'error' });
        } else {
            setCourses(prev => prev.filter(c => c.id !== deleteTarget.id));
            // Its enrollments were deleted with it
            removeCachedEnrollments(queryClient, e => e.course_id === deleteTarget.id);
            queryClient.invalidateQueries({ queryKey: ['course_enrollment_counts'] });
            queryClient.invalidateQueries({ queryKey: ['courses'] });
            queryClient.invalidateQueries({ queryKey: ['dashboard_stats'] });
            notify({ message: 'Course deleted', type: 'success' });
        }
        setDeleteTarget(null);
    }

    const [showArchived, setShowArchived] = usePersistentState('courses.showArchived', false, { validate: isBoolean });
    const [sortBy, setSortBy] = usePersistentState<CourseSort>('courses.sort', 'name', { storage: 'local', validate: isCourseSort });

    async function toggleArchiveCourse(course: Course) {
        const archiving = !course.archived_at;
        const nextArchivedAt = archiving ? new Date().toISOString() : null;
        setCourses(prev => prev.map(c => c.id === course.id ? { ...c, archived_at: nextArchivedAt } : c));
        try {
            const { error } = await supabase
                .from('courses')
                .update({ archived_at: nextArchivedAt })
                .eq('id', course.id);
            if (error) throw error;
            queryClient.invalidateQueries({ queryKey: ['courses'] });
            notify({
                message: archiving ? `"${course.name}" archived — hidden from new enrollments` : `"${course.name}" restored to active catalog`,
                type: 'success',
                action: { label: 'Undo', kind: 'undo', onClick: () => void toggleArchiveCourse({ ...course, archived_at: nextArchivedAt }) },
            });
        } catch (err) {
            setCourses(prev => prev.map(c => c.id === course.id ? { ...c, archived_at: course.archived_at ?? null } : c));
            const code = (err as { code?: string } | null)?.code;
            notify({
                message: code === '42703' || code === 'PGRST204'
                    ? 'Course archiving requires migration 100 to be applied'
                    : `Failed to ${archiving ? 'archive' : 'restore'} course`,
                type: 'error',
            });
        }
    }

    const archivedCount = useMemo(() => courses.filter(c => !!c.archived_at).length, [courses]);
    const activeCount = courses.length - archivedCount;

    const filtered = useMemo(() => {
        const q = debouncedSearch.toLowerCase();
        const list = courses.filter(c =>
            (showArchived || !c.archived_at) &&
            c.name.toLowerCase().includes(q)
        );
        return list.sort((a, b) => {
            if (sortBy === 'requested') {
                const diff = (enrollmentCounts[b.id]?.requested ?? 0) - (enrollmentCounts[a.id]?.requested ?? 0);
                if (diff !== 0) return diff;
            } else if (sortBy === 'next') {
                // Courses without a date go last
                const aNext = courseDates?.[a.name.trim()]?.dates[0]?.session.date ?? '9999';
                const bNext = courseDates?.[b.name.trim()]?.dates[0]?.session.date ?? '9999';
                if (aNext !== bNext) return aNext < bNext ? -1 : 1;
            } else if (sortBy === 'active') {
                const aActive = (enrollmentCounts[a.id]?.requested ?? 0) + (enrollmentCounts[a.id]?.invited ?? 0) + (enrollmentCounts[a.id]?.confirmed ?? 0);
                const bActive = (enrollmentCounts[b.id]?.requested ?? 0) + (enrollmentCounts[b.id]?.invited ?? 0) + (enrollmentCounts[b.id]?.confirmed ?? 0);
                if (bActive !== aActive) return bActive - aActive;
            }
            return a.name.localeCompare(b.name);
        });
    }, [courses, debouncedSearch, showArchived, sortBy, enrollmentCounts, courseDates]);

    // Check max confirmed on any single date (rather than summing across all dates) when editing capacity
    const editingMaxPerDateConfirmed = useMemo(() => {
        if (!editingCourse?.id) return 0;
        const cached = queryClient.getQueryData<EnrollmentRow[]>(ENROLLMENTS_KEY);
        if (!cached) return enrollmentCounts[editingCourse.id]?.confirmed ?? 0;
        const perDate = new Map<string, number>();
        for (const e of cached) {
            if (e.course_id !== editingCourse.id || e.status !== 'confirmed') continue;
            const d = (e.confirmed_date || e.invited_date || 'undated').split('T')[0];
            perDate.set(d, (perDate.get(d) ?? 0) + 1);
        }
        let max = 0;
        for (const count of perDate.values()) {
            if (count > max) max = count;
        }
        return max;
    }, [editingCourse, queryClient, enrollmentCounts]);

    const deleteTotal = deleteTarget ? enrollmentCounts[deleteTarget.id]?.total ?? 0 : 0;
    const deleteMessage = deleteTarget
        ? `Delete "${deleteTarget.name}"? ${deleteTotal > 0
            ? `${deleteTotal} ${deleteTotal === 1 ? 'enrollment' : 'enrollments'} will be deleted too (consider archiving instead to preserve history).`
            : 'It has no enrollments.'} This can't be undone.`
        : '';

    const modalRequestRef = useRef(0);

    const openCourseWithEmailTemplates = useCallback((sourceCourse: Course, draft: Course) => {
        const requestId = ++modalRequestRef.current;
        const cachedTemplates = sourceCourse.email_templates !== undefined
            ? sourceCourse.email_templates
            : queryClient.getQueryData<CourseEmailInfo | null>(courseEmailTemplatesKey(sourceCourse.id));

        if (cachedTemplates !== undefined) {
            setEditingCourse({ ...draft, email_templates: cachedTemplates });
            setLoadingEmailTemplates(false);
            setModalOpen(true);
            return;
        }

        setEditingCourse(draft);
        setLoadingEmailTemplates(true);
        setModalOpen(true);
        void queryClient
            .fetchQuery({
                queryKey: courseEmailTemplatesKey(sourceCourse.id),
                queryFn: () => fetchCourseEmailTemplates(sourceCourse.id),
            })
            .then(info => {
                queryClient.setQueryData<Course[]>(['courses'], prev =>
                    prev ? prev.map(c => (c.id === sourceCourse.id ? { ...c, email_templates: info } : c)) : prev,
                );
                if (modalRequestRef.current !== requestId) return;
                setEditingCourse(prev => (prev ? { ...prev, email_templates: info } : prev));
            })
            .catch(err => {
                console.warn('Could not load course email_templates:', err);
            })
            .finally(() => {
                if (modalRequestRef.current === requestId) setLoadingEmailTemplates(false);
            });
    }, [queryClient]);

    const openCreate = () => {
        modalRequestRef.current += 1;
        setEditingCourse(null);
        setLoadingEmailTemplates(false);
        setModalOpen(true);
    };
    const openEdit = (course: Course) => openCourseWithEmailTemplates(course, course);
    const openDuplicate = (course: Course) => openCourseWithEmailTemplates(course, {
        ...course,
        id: '',
        name: `${course.name} (Copy)`,
        archived_at: null,
    });

    return (
        <div className="space-y-4">
            {/* Toolbar */}
            <Toolbar>
                <div className="hidden md:flex items-center gap-2.5 min-w-0">
                    <span className="flex items-center justify-center w-8 h-8 rounded-xl bg-completed/15 text-status-completed shrink-0">
                        <BookOpen size={16} />
                    </span>
                    <span className="text-sm font-semibold text-primary">Course catalog</span>
                    <Badge tone="completed" shape="pill" className="tabular-nums">{activeCount} active</Badge>
                    {archivedCount > 0 && (
                        <button
                            type="button"
                            onClick={() => setShowArchived(prev => !prev)}
                            className={`inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full text-xs font-semibold border transition-colors cursor-pointer ${
                                showArchived
                                    ? 'bg-brand-500/10 border-brand-500/30 text-brand-600 dark:text-brand-400'
                                    : 'bg-surface border-border-subtle text-muted hover:text-primary'
                            }`}
                        >
                            <Archive size={12} />
                            <span>{showArchived ? 'Showing' : 'Show'} {archivedCount} archived</span>
                        </button>
                    )}
                </div>
                <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto sm:ml-auto">
                    <SearchInput
                        wrapperClassName="flex-1 basis-[calc(100%-4rem)] sm:basis-auto sm:w-64"
                        placeholder="Search courses..."
                        value={search}
                        onChange={setSearch}
                        aria-label="Search courses"
                    />
                    <div className="relative order-2">
                        <ArrowUpDown size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" />
                        <select
                            aria-label="Sort courses"
                            value={sortBy}
                            onChange={e => setSortBy(e.target.value as CourseSort)}
                            className="h-10 pl-7 pr-7 rounded-xl bg-surface border border-border-subtle text-xs font-medium text-primary focus:outline-hidden focus:border-brand-500 cursor-pointer"
                        >
                            <option value="name">A–Z</option>
                            <option value="next">Next date first</option>
                            <option value="requested">Most requested</option>
                            <option value="active">Most active</option>
                        </select>
                    </div>
                    {archivedCount > 0 && (
                        <button
                            type="button"
                            onClick={() => setShowArchived(prev => !prev)}
                            className={`md:hidden order-2 inline-flex items-center gap-1.5 h-10 px-3 rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
                                showArchived
                                    ? 'bg-brand-500/10 border-brand-500/30 text-brand-600 dark:text-brand-400'
                                    : 'bg-surface border-border-subtle text-muted hover:text-primary'
                            }`}
                        >
                            <Archive size={13} />
                            <span>{showArchived ? 'Hide' : 'Show'} archived ({archivedCount})</span>
                        </button>
                    )}
                    <Button variant="primary" size="lg" onClick={openCreate} aria-label="Add course" className="order-1 sm:order-3">
                        <Plus size={16} /> <span className="hidden sm:inline">Add course</span>
                    </Button>
                </div>
            </Toolbar>

            {/* Course Cards */}
            {loading ? (
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                    {Array.from({ length: 6 }).map((_, i) => (
                        <div key={i} className="bg-surface rounded-2xl shadow-card border border-border-subtle p-5 animate-pulse space-y-4">
                            <div className="flex items-center gap-3">
                                <div className="w-10 h-10 rounded-xl bg-muted/15" />
                                <div className="space-y-2">
                                    <div className="h-3.5 w-32 rounded-sm bg-muted/15" />
                                    <div className="h-3 w-20 rounded-sm bg-muted/10" />
                                </div>
                            </div>
                            <div className="h-2 rounded-full bg-muted/10" />
                            <div className="flex gap-3">
                                <div className="h-3 w-16 rounded-sm bg-muted/10" />
                                <div className="h-3 w-16 rounded-sm bg-muted/10" />
                            </div>
                        </div>
                    ))}
                </div>
            ) : filtered.length === 0 ? (
                <EmptyState
                    icon={<BookOpen size={24} />}
                    title="No courses found"
                    description={search.trim() ? `Nothing matches "${search.trim()}"` : 'Create your first course to get started'}
                    action={search.trim()
                        ? <Button variant="secondary" onClick={() => setSearch('')}>Clear search</Button>
                        : <Button variant="primary" onClick={openCreate}><Plus size={16} /> Add course</Button>}
                />
            ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                    {filtered.map(course => {
                        const counts = enrollmentCounts[course.id];
                        const isArchived = !!course.archived_at;
                        const openBoard = (status?: EnrollmentStatus) =>
                            navigate('/enrollments', { state: status ? { courseId: course.id, status } : { courseId: course.id } });
                        return (
                            <div
                                key={course.id}
                                role="link"
                                tabIndex={0}
                                aria-label={`Open ${course.name} on the enrollment board`}
                                onClick={() => openBoard()}
                                onKeyDown={e => {
                                    if (e.key === 'Enter' && e.target === e.currentTarget) openBoard();
                                }}
                                className={`focus-visible:ring-2 focus-visible:ring-brand-500 outline-hidden bg-surface rounded-2xl shadow-card border border-border-subtle hover:shadow-card-hover hover:border-border-strong transition-all duration-200 group cursor-pointer flex flex-col ${isArchived ? 'opacity-75' : ''}`}
                            >
                                <div className="course-card-body p-5 flex-1 flex flex-col gap-4">
                                    <div className="flex items-start justify-between gap-3">
                                        <div className="flex items-center gap-3 min-w-0">
                                            {/* One quiet colour for every course: the colours on the card belong to the statuses */}
                                            <div className="course-card-icon w-10 h-10 bg-brand-500/10 text-brand-600 dark:text-brand-400 rounded-xl flex items-center justify-center font-semibold text-xs shrink-0">
                                                {course.name.substring(0, 2).toUpperCase()}
                                            </div>
                                            <div className="min-w-0">
                                                <div className="flex items-center gap-1.5 flex-wrap">
                                                    <h3 className="text-[15px] font-semibold text-primary line-clamp-2 break-words group-hover:text-brand-600 dark:group-hover:text-brand-400 transition-colors">{course.name}</h3>
                                                    {isArchived && <Badge tone="neutral" shape="pill">Archived</Badge>}
                                                </div>
                                                <p className="text-xs text-muted flex items-center gap-1.5 mt-0.5">
                                                    <Users size={12} />
                                                    <span className="font-semibold text-primary tabular-nums">{counts?.total || 0}</span> {counts?.total === 1 ? 'enrollment' : 'enrollments'}
                                                </p>
                                            </div>
                                        </div>
                                        <div className="flex gap-0.5 shrink-0">
                                            <IconButton size="sm" tone="brand" label={`Edit ${course.name}`} onClick={e => { e.stopPropagation(); openEdit(course); }}>
                                                <Edit2 size={14} />
                                            </IconButton>
                                            <IconButton size="sm" tone="default" label={`Duplicate ${course.name}`} onClick={e => { e.stopPropagation(); openDuplicate(course); }}>
                                                <Copy size={14} />
                                            </IconButton>
                                            <IconButton
                                                size="sm"
                                                tone="default"
                                                label={isArchived ? `Restore ${course.name}` : `Archive ${course.name}`}
                                                onClick={e => { e.stopPropagation(); void toggleArchiveCourse(course); }}
                                            >
                                                {isArchived ? <ArchiveRestore size={14} /> : <Archive size={14} />}
                                            </IconButton>
                                            <IconButton size="sm" tone="danger" label={`Delete ${course.name}`} onClick={e => { e.stopPropagation(); setDeleteTarget(course); }}>
                                                <Trash2 size={14} />
                                            </IconButton>
                                        </div>
                                    </div>

                                    <StatusBar counts={counts} onSelectStatus={status => openBoard(status)} />

                                    {courseDates && !isArchived && (
                                        <div className="mt-auto">
                                            <NextDate
                                                schedule={courseDates[course.name.trim()]}
                                                onOpen={courseDate => navigate('/enrollments', { state: { courseId: course.id, courseDate } })}
                                            />
                                        </div>
                                    )}
                                </div>

                                <div className="flex flex-wrap items-center gap-2 px-5 py-3 border-t border-border-subtle">
                                    <CustomTooltip content={course.requires_english ? 'Invitation letter asks for good English. Click to switch to the Standard letter' : 'Standard invitation letter. Click to switch to the High English letter'}>
                                        <button
                                            type="button"
                                            onClick={(e) => { e.stopPropagation(); void setCourseEnglish(course, !course.requires_english); }}
                                            className={`inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg text-xs font-semibold border transition active:scale-95 ${
                                                course.requires_english
                                                    ? 'bg-info/10 border-info/30 text-status-invited hover:bg-info/15'
                                                    : 'bg-surface border-border-subtle text-muted hover:text-primary hover:border-border-strong'
                                            }`}
                                        >
                                            {course.requires_english ? <Languages size={13} /> : <Globe size={13} />}
                                            <span>{course.requires_english ? 'High English letter' : 'Standard letter'}</span>
                                        </button>
                                    </CustomTooltip>
                                    <CustomTooltip content={course.max_capacity ? `Max ${course.max_capacity} confirmed participants per date (click to edit)` : 'No participant limit (click to set one)'}>
                                        <button
                                            type="button"
                                            onClick={(e) => { e.stopPropagation(); openEdit(course); }}
                                            className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg text-xs font-semibold border bg-surface border-border-subtle text-muted hover:text-primary hover:border-border-strong transition active:scale-95"
                                        >
                                            <Users size={12} />
                                            <span>{course.max_capacity ? `Max ${course.max_capacity} / date` : 'No limit'}</span>
                                        </button>
                                    </CustomTooltip>
                                    {(() => {
                                        const preset = coursePreset(allTemplates, course.template_ids);
                                        const off = preset.state === 'preset-off';
                                        const title = preset.state === 'preset'
                                            ? `Documents: ${preset.templates.map(t => t.name).join(', ')} (click to edit)`
                                            : off ? 'Every template picked for this course is switched off, so no documents are made (click to edit)'
                                                : 'Documents use every template that is switched on (click to pick specific ones)';
                                        return (
                                            <CustomTooltip content={title}>
                                                <button
                                                    type="button"
                                                    onClick={(e) => { e.stopPropagation(); openEdit(course); }}
                                                    className={`inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg text-xs font-semibold border transition active:scale-95 ${
                                                        off ? 'bg-warning/10 border-warning/30 text-status-requested' : 'bg-surface border-border-subtle text-muted hover:text-primary hover:border-border-strong'
                                                    }`}
                                                >
                                                    <FileText size={12} />
                                                    <span>{preset.state === 'preset' ? `${preset.templates.length} template${preset.templates.length !== 1 ? 's' : ''}` : off ? 'No documents made' : 'All templates'}</span>
                                                </button>
                                            </CustomTooltip>
                                        );
                                    })()}
                                    <CustomTooltip content={`Make documents for people on ${course.name}`}>
                                        <button
                                            type="button"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                navigate('/documents', { state: { courseId: course.id, docTab: 'generate' } });
                                            }}
                                            className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg text-xs font-semibold border bg-surface border-border-subtle text-muted hover:text-brand-600 dark:hover:text-brand-400 hover:border-brand-500/40 transition active:scale-95"
                                        >
                                            <FileOutput size={12} />
                                            <span>Documents</span>
                                        </button>
                                    </CustomTooltip>
                                    {/* Always there (a touch screen has no hover); brightens on hover */}
                                    <span className="ml-auto inline-flex items-center gap-1 text-xs font-semibold text-muted group-hover:text-brand-600 dark:group-hover:text-brand-400 transition-colors">
                                        Open board <ArrowRight size={13} />
                                    </span>
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}

            {courseModalMount.mounted && (
                <Suspense fallback={null}>
                    <CourseModal
                        key={courseModalMount.key}
                        open={modalOpen}
                        course={editingCourse}
                        templates={allTemplates}
                        onSave={handleSave}
                        existingCourses={courses}
                        confirmedCount={editingMaxPerDateConfirmed}
                        emailTemplatesLoading={loadingEmailTemplates}
                        onClose={() => {
                            modalRequestRef.current += 1;
                            setLoadingEmailTemplates(false);
                            setModalOpen(false);
                        }}
                    />
                </Suspense>
            )}
            <ConfirmDialog
                open={!!deleteTarget}
                title="Delete course?"
                message={deleteMessage}
                onConfirm={handleDelete}
                onCancel={() => setDeleteTarget(null)}
            />
        </div>
    );
}
