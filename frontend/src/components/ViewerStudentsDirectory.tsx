import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, keepPreviousData } from '@tanstack/react-query';
import {
    ArrowDownUp, BookOpen, Calendar, CheckSquare, ChevronLeft, ChevronRight, Copy, FileSpreadsheet,
    Loader2, MessageSquare, Minus, Phone, RefreshCw, Square, Star, Users, X,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import { cleanVariant, fullName, type ViewerStudentDirectoryItem } from '../lib/types';
import { formatDisplayDate, todayISO } from '../lib/dateUtils';
import { formatPhoneDisplay } from '../lib/contactUtils';
import { downloadXlsx, styledTable } from '../lib/excelExport';
import { toast } from '../lib/toast';
import { isAnyModalOpen } from '../hooks/useModalBehavior';
import { useViewerCourses } from './Viewer/useViewerData';
import { useUrlParams, useUrlSearchInput } from './Viewer/useUrlParams';
import { usePublishStudentList, useStudentDrawer } from './Viewer/studentDrawer';
import {
    Avatar, Button, ContactActions, CopyText, EmptyState, ErrorState, FilterChip, PageHeader, PriorityStar,
    SearchField, Segmented, SelectField, SkeletonRows, StatusBadge, type SegmentOption,
} from './Viewer/ViewerUI';
import { handleRowArrowKeys } from './Viewer/viewerMeta';
import { copyList, pluralize, relativeDay } from './Viewer/viewerUtils';
import { STATUS_CONFIG } from '../lib/statusConfig';

export type { ViewerStudentDirectoryItem };
export type SortOption = 'date_desc' | 'date_asc' | 'queue' | 'name_asc';
export type StatusFilterOption = 'all' | 'requested' | 'invited' | 'confirmed' | 'completed';

const STATUS_OPTIONS: SegmentOption<StatusFilterOption>[] = [
    { value: 'all', label: 'All' },
    { value: 'requested', label: 'In queue', dot: 'bg-amber-500' },
    { value: 'invited', label: 'Invited', dot: 'bg-sky-500' },
    { value: 'confirmed', label: 'Confirmed', dot: 'bg-emerald-500' },
    { value: 'completed', label: 'Completed', dot: 'bg-violet-500' },
];
const SORT_OPTIONS: { value: SortOption; label: string }[] = [
    { value: 'date_desc', label: 'Newest first' },
    { value: 'date_asc', label: 'Oldest first' },
    { value: 'queue', label: 'Queue position' },
    { value: 'name_asc', label: 'Name A–Z' },
];

const PAGE_SIZE = 50;

function MinusSquare() {
    return (
        <span className="relative inline-flex w-[17px] h-[17px] items-center justify-center text-brand-500">
            <Square size={17} className="absolute inset-0" />
            <Minus size={11} strokeWidth={3} />
        </span>
    );
}

export default function ViewerStudentsDirectory() {
    const { get, setParams } = useUrlParams();
    const drawer = useStudentDrawer();
    const search = useUrlSearchInput('q', { page: null });

    const courseId = get('course') || 'all';
    const status = (STATUS_OPTIONS.some(o => o.value === get('status')) ? get('status') : 'all') as StatusFilterOption;
    const priorityOnly = get('priority') === '1';
    const notesOnly = get('notes') === '1';
    const sortBy = (SORT_OPTIONS.some(o => o.value === get('sort')) ? get('sort') : 'date_desc') as SortOption;
    const page = Math.max(1, parseInt(get('page', '1'), 10) || 1);
    const committedSearch = search.committed;

    const { data: courses = [] } = useViewerCourses();
    const dropdownCourses = useMemo(
        () => courses.filter(c => !c.archived_at || c.id === courseId),
        [courses, courseId],
    );

    const {
        data: students = [],
        isLoading,
        isFetching,
        isPlaceholderData,
        error,
        refetch,
    } = useQuery<ViewerStudentDirectoryItem[]>({
        queryKey: ['viewer_students_directory', committedSearch, courseId, status, priorityOnly, sortBy, page],
        queryFn: async () => {
            const { data, error } = await supabase.rpc('get_viewer_students_directory', {
                p_search: committedSearch || null,
                p_course_id: courseId === 'all' ? null : courseId,
                p_status: status === 'all' ? null : status,
                p_priority_only: priorityOnly,
                p_sort_by: sortBy,
                p_limit: PAGE_SIZE,
                p_offset: (page - 1) * PAGE_SIZE,
            });
            if (error) throw error;
            return (data || []) as ViewerStudentDirectoryItem[];
        },
        // Keep the current page on screen while the next page / search result loads
        placeholderData: keepPreviousData,
    });

    const visibleStudents = useMemo(
        () => (notesOnly ? students.filter(s => s.notes_count > 0) : students),
        [students, notesOnly],
    );

    usePublishStudentList(visibleStudents.map(s => s.student_id));

    // ── Selection ────────────────────────────────────────────
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [exporting, setExporting] = useState(false);
    const lastClicked = useRef<number | null>(null);

    const selectedRows = useMemo(
        () => visibleStudents.filter(s => selected.has(s.student_id)),
        [visibleStudents, selected],
    );
    const allSelected = visibleStudents.length > 0 && selectedRows.length === visibleStudents.length;
    const someSelected = selectedRows.length > 0 && !allSelected;

    const toggleRow = (index: number, shiftKey: boolean) => {
        const id = visibleStudents[index].student_id;
        const anchor = lastClicked.current;
        setSelected(prev => {
            const next = new Set(prev);
            const willSelect = !next.has(id);
            if (shiftKey && anchor !== null && anchor < visibleStudents.length) {
                const [fromIdx, toIdx] = [Math.min(anchor, index), Math.max(anchor, index)];
                for (let i = fromIdx; i <= toIdx; i++) {
                    if (willSelect) next.add(visibleStudents[i].student_id);
                    else next.delete(visibleStudents[i].student_id);
                }
            } else if (willSelect) next.add(id);
            else next.delete(id);
            return next;
        });
        lastClicked.current = index;
    };

    const toggleAll = () =>
        setSelected(allSelected ? new Set() : new Set(visibleStudents.map(s => s.student_id)));
    const clearSelection = useCallback(() => {
        setSelected(new Set());
        lastClicked.current = null;
    }, []);

    useEffect(() => {
        if (selected.size === 0) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== 'Escape' || e.defaultPrevented || isAnyModalOpen()) return;
            const t = e.target as HTMLElement | null;
            if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
            clearSelection();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [selected.size, clearSelection]);

    const exportSelected = async (items: ViewerStudentDirectoryItem[]) => {
        if (items.length === 0 || exporting) return;
        setExporting(true);
        try {
            const sheet = styledTable(
                'Students',
                ['First Name', 'Last Name', 'Email', 'Phone', 'Primary Course', 'Status', 'Priority', 'Notes', 'Registered'],
                items.map(s => [
                    s.first_name,
                    s.last_name,
                    s.email,
                    s.phone ? formatPhoneDisplay(s.phone) : '',
                    s.primary_course_name ?? '',
                    s.primary_status ? STATUS_CONFIG[s.primary_status]?.label ?? s.primary_status : '',
                    s.is_priority ? 'Yes' : 'No',
                    s.notes_count,
                    formatDisplayDate(s.created_at),
                ]),
                { filter: true },
            );
            await downloadXlsx([sheet], `students-${todayISO()}.xlsx`);
            toast.success(`Exported ${pluralize(items.length, 'student')} to Excel`);
        } catch {
            toast.error('Failed to export students');
        } finally {
            setExporting(false);
        }
    };

    const totalCount = students.length > 0 ? Number(students[0].total_count) : 0;
    const displayCount = notesOnly ? visibleStudents.length : totalCount;
    // A ?page= past the last page (old link, list got shorter): go back to page 1
    const pageOutOfRange = page > 1 && !isLoading && !isFetching && !error && students.length === 0;
    useEffect(() => {
        if (pageOutOfRange) setParams({ page: null });
    }, [pageOutOfRange, setParams]);
    const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));
    const from = totalCount === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
    const to = Math.min(page * PAGE_SIZE, totalCount);

    // Scroll back to the top of the list when the page changes
    const topRef = useRef<HTMLDivElement>(null);
    const prevPage = useRef(page);
    useEffect(() => {
        if (prevPage.current !== page) topRef.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
        prevPage.current = page;
    }, [page]);

    const setFilter = (patch: Record<string, string | number | boolean | null>) => setParams({ ...patch, page: null });
    const goToPage = (p: number) => setParams({ page: p <= 1 ? null : p });

    const selectedCourse = courses.find(c => c.id === courseId);
    // Filters narrow the list ("12 students match"); a different sort only reorders it
    const isFiltered = !!(search.value.trim() || courseId !== 'all' || status !== 'all' || priorityOnly || notesOnly);
    const isCustomised = isFiltered || sortBy !== 'date_desc';
    const resetFilters = () => {
        search.setValue('');
        setParams({ q: null, course: null, status: null, priority: null, notes: null, sort: null, page: null });
    };

    return (
        <div ref={topRef} className="max-w-7xl mx-auto w-full min-w-0 space-y-4 scroll-mt-20 pb-20">
            <PageHeader
                title="Students"
                subtitle={
                    isLoading ? 'Loading…' : error ? 'Failed to load' : (
                        <span className="inline-flex items-center gap-2">
                            {pluralize(displayCount, 'student')}{isFiltered ? ' match' : ''}
                            {isFetching && <span className="w-1.5 h-1.5 rounded-full bg-brand-500 animate-pulse" title="Updating…" />}
                        </span>
                    )
                }
                actions={
                    <Button onClick={() => refetch()} aria-label="Refresh students" title="Refresh">
                        <RefreshCw size={14} className={isFetching ? 'animate-spin' : ''} />
                        <span className="hidden sm:inline">Refresh</span>
                    </Button>
                }
            />

            {/* Toolbar */}
            <div className="space-y-2">
                <SearchField
                    value={search.value}
                    onChange={search.setValue}
                    onClear={search.clear}
                    placeholder="Name, email, phone, eircode…"
                    ariaLabel="Search students"
                    onEnter={() => { if (visibleStudents.length === 1) drawer.open(visibleStudents[0].student_id); }}
                />
                <div className="flex flex-col md:flex-row gap-2">
                    <Segmented className="self-start" ariaLabel="Status filter" options={STATUS_OPTIONS} value={status} onChange={v => setFilter({ status: v === 'all' ? null : v })} />
                    {/* Phones: course on its own line, then priority + notes + sort; wider screens: one row */}
                    <div className="grid grid-cols-[auto_auto_minmax(0,1fr)] gap-2 sm:flex sm:flex-1 sm:min-w-0">
                        <SelectField label="Course filter" value={courseId} onChange={v => setFilter({ course: v === 'all' ? null : v })} className="col-span-3 min-w-0 sm:flex-1 md:max-w-[260px]" icon={<BookOpen size={13} />}>
                            <option value="all">All courses</option>
                            {dropdownCourses.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                        </SelectField>
                        <button
                            type="button"
                            aria-pressed={priorityOnly}
                            onClick={() => setFilter({ priority: priorityOnly ? null : '1' })}
                            className={`h-9 px-3 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 border whitespace-nowrap transition-all ${
                                priorityOnly ? 'priority-badge' : 'bg-surface text-muted hover:text-primary border-border-subtle'
                            }`}
                            title="Show priority students only"
                        >
                            <Star size={13} className={priorityOnly ? 'fill-amber-400 text-amber-500' : ''} />
                            Priority
                        </button>
                        <button
                            type="button"
                            aria-pressed={notesOnly}
                            onClick={() => setFilter({ notes: notesOnly ? null : '1' })}
                            className={`h-9 px-3 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 border whitespace-nowrap transition-all ${
                                notesOnly
                                    ? 'bg-brand-500/10 text-brand-700 dark:text-brand-300 border-brand-500/35'
                                    : 'bg-surface text-muted hover:text-primary border-border-subtle'
                            }`}
                            title="Show students with notes on this page"
                        >
                            <MessageSquare size={13} />
                            Has notes
                        </button>
                        <SelectField label="Sort by" value={sortBy} defaultValue="date_desc" onChange={v => setFilter({ sort: v === 'date_desc' ? null : v })} className="min-w-0 sm:w-40 sm:shrink-0" icon={<ArrowDownUp size={13} />}>
                            {SORT_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                        </SelectField>
                    </div>
                </div>
                {isCustomised && (
                    <div className="flex items-center gap-1.5 flex-wrap text-xs">
                        {search.value.trim() && <FilterChip label={`"${search.value.trim()}"`} onRemove={search.clear} />}
                        {selectedCourse && <FilterChip label={selectedCourse.name} onRemove={() => setFilter({ course: null })} />}
                        {status !== 'all' && <FilterChip label={STATUS_OPTIONS.find(o => o.value === status)?.label} onRemove={() => setFilter({ status: null })} />}
                        {priorityOnly && <FilterChip label="Priority" onRemove={() => setFilter({ priority: null })} />}
                        {notesOnly && <FilterChip label="Has notes" onRemove={() => setFilter({ notes: null })} />}
                        {sortBy !== 'date_desc' && <FilterChip label={SORT_OPTIONS.find(o => o.value === sortBy)?.label} onRemove={() => setFilter({ sort: null })} />}
                        <button type="button" onClick={resetFilters} className="ml-1 font-semibold text-brand-600 dark:text-brand-400 hover:underline">
                            Reset filters
                        </button>
                    </div>
                )}
            </div>

            {/* Results */}
            {isLoading || pageOutOfRange ? (
                <SkeletonRows rows={8} />
            ) : error ? (
                <ErrorState title="Failed to load students" error={error} onRetry={() => refetch()} />
            ) : visibleStudents.length === 0 ? (
                <EmptyState
                    icon={<Users size={22} />}
                    title={isFiltered ? 'No students match these filters' : 'No students yet'}
                    description={isFiltered ? 'Try a different search or reset the filters.' : 'Students will appear here once they register.'}
                    action={isFiltered ? <Button variant="primary" onClick={resetFilters}>Reset filters</Button> : undefined}
                />
            ) : (
                <>
                    <div className={`bg-surface rounded-2xl border border-border-subtle shadow-card overflow-hidden transition-opacity ${isPlaceholderData ? 'opacity-60' : ''}`}>
                        <div className="flex items-center gap-3 px-3 sm:px-4 h-10 border-b border-border-subtle bg-surface-elevated/50 text-xs font-bold uppercase tracking-wider text-muted">
                            <button
                                type="button"
                                role="checkbox"
                                aria-checked={allSelected ? 'true' : someSelected ? 'mixed' : 'false'}
                                aria-label={allSelected ? 'Deselect all' : 'Select all'}
                                onClick={toggleAll}
                                className="p-1 -m-1 text-muted hover:text-brand-600"
                            >
                                {allSelected ? <CheckSquare size={17} className="text-brand-500" /> : someSelected ? <MinusSquare /> : <Square size={17} />}
                            </button>
                            <span className="flex-1 md:pl-8">{selectedRows.length > 0 ? `${selectedRows.length} selected` : 'Student'}</span>
                            <span className="hidden lg:block w-36">Phone</span>
                            <span className="hidden md:block w-[30%]">Course & status</span>
                            <span className="hidden md:block w-28">Registered</span>
                            <span className="hidden md:block w-[136px] lg:w-[108px]" />
                        </div>
                        <div data-row-list className="divide-y divide-border-subtle">
                            {visibleStudents.map((s, idx) => (
                                <StudentRow
                                    key={s.student_id}
                                    student={s}
                                    selected={selected.has(s.student_id)}
                                    onToggle={shift => toggleRow(idx, shift)}
                                    onOpen={() => drawer.open(s.student_id)}
                                    active={drawer.currentId === s.student_id}
                                />
                            ))}
                        </div>
                    </div>

                    {totalPages > 1 && (
                        <nav className="flex items-center justify-between gap-3" aria-label="Pagination">
                            <span className="text-xs text-muted">
                                <strong className="text-primary tabular-nums">{from}–{to}</strong> of <span className="tabular-nums">{totalCount}</span>
                            </span>
                            <div className="flex items-center gap-1">
                                <Button size="sm" onClick={() => goToPage(page - 1)} disabled={page <= 1} aria-label="Previous page">
                                    <ChevronLeft size={14} /> <span className="hidden sm:inline">Previous</span>
                                </Button>
                                <span className="px-2 text-xs font-medium text-muted tabular-nums">
                                    Page <strong className="text-primary">{page}</strong> of <strong className="text-primary">{totalPages}</strong>
                                </span>
                                <Button size="sm" onClick={() => goToPage(page + 1)} disabled={page >= totalPages} aria-label="Next page">
                                    <span className="hidden sm:inline">Next</span> <ChevronRight size={14} />
                                </Button>
                            </div>
                        </nav>
                    )}
                </>
            )}

            {/* Floating bulk action bar */}
            {selectedRows.length > 0 && (
                <div className="fixed left-1/2 bottom-[calc(env(safe-area-inset-bottom)+4.75rem)] lg:bottom-6 z-30 w-[calc(100%-1.5rem)] sm:w-auto max-w-2xl animate-slideUpCenter" role="toolbar" aria-label="Bulk actions">
                    <div className="flex items-center gap-1.5 p-1.5 pl-3 bg-surface border border-border-subtle rounded-2xl shadow-float overflow-x-auto scrollbar-none">
                        <span className="text-xs font-bold text-primary whitespace-nowrap pr-1">{selectedRows.length} selected</span>
                        <Button size="sm" variant="ghost" onClick={() => copyList(selectedRows.map(s => s.email), 'Emails')} title="Copy emails (comma separated, ready for BCC)">
                            <Copy size={13} /> Copy emails
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => copyList(selectedRows.map(s => s.phone), 'Phone numbers')} title="Copy phone numbers">
                            <Phone size={13} /> Copy Phones
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => void exportSelected(selectedRows)} disabled={exporting}>
                            {exporting ? <Loader2 size={13} className="animate-spin" /> : <FileSpreadsheet size={13} className="text-emerald-500" />} Export to Excel
                        </Button>
                        <button type="button" onClick={clearSelection} aria-label="Clear selection" title="Clear selection (Esc)" className="p-1.5 text-muted hover:text-primary rounded-lg hover:bg-surface shrink-0">
                            <X size={15} />
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
}

function StudentRow({
    student,
    selected,
    onToggle,
    onOpen,
    active,
}: {
    student: ViewerStudentDirectoryItem;
    selected: boolean;
    onToggle: (shift: boolean) => void;
    onOpen: () => void;
    active: boolean;
}) {
    const name = fullName(student);
    const variant = student.primary_course_name && student.primary_course_variant
        ? cleanVariant(student.primary_course_name, student.primary_course_variant)
        : null;

    const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (e.target !== e.currentTarget) return;
        if (handleRowArrowKeys(e)) return;
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(); }
        else if (e.key === 'x') { e.preventDefault(); onToggle(e.shiftKey); }
    };

    return (
        <div
            data-row
            data-testid="student-row"
            role="button"
            tabIndex={0}
            onClick={e => {
                if (e.shiftKey || e.metaKey || e.ctrlKey) {
                    e.preventDefault();
                    onToggle(e.shiftKey);
                    return;
                }
                onOpen();
            }}
            onKeyDown={onKeyDown}
            aria-label={`Open ${name}`}
            className={`group flex flex-wrap md:flex-nowrap items-center gap-x-3 gap-y-1.5 px-3 sm:px-4 py-3 cursor-pointer transition-colors focus-visible:outline-hidden focus-visible:bg-brand-500/5 ${
                selected ? 'bg-brand-500/6' : active ? 'bg-brand-500/[0.07]' : 'hover:bg-surface-elevated/60'
            }`}
        >
            <button
                type="button"
                role="checkbox"
                aria-checked={selected}
                aria-label={selected ? `Deselect ${name}` : `Select ${name}`}
                onClick={e => { e.stopPropagation(); onToggle(e.shiftKey); }}
                onKeyDown={e => e.stopPropagation()}
                className="p-1 -m-1 text-muted hover:text-brand-600 shrink-0"
            >
                {selected ? <CheckSquare size={17} className="text-brand-500" /> : <Square size={17} />}
            </button>

            <Avatar id={student.student_id} person={student} />

            <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 min-w-0">
                    <span className="font-semibold text-sm text-primary truncate group-hover:text-brand-600 dark:group-hover:text-brand-400 transition-colors">{name}</span>
                    {student.is_priority && <PriorityStar />}
                    {student.notes_count > 0 && (
                        <span className="inline-flex items-center gap-0.5 text-xs font-bold text-muted" title={`${pluralize(student.notes_count, 'note')}`}>
                            <MessageSquare size={11} className="text-brand-500" />{student.notes_count}
                        </span>
                    )}
                </div>
                <div className="text-xs text-muted flex flex-col sm:flex-row sm:items-center sm:gap-2 min-w-0">
                    <CopyText value={student.email} label="Email" className="min-w-0" />
                    {student.phone && (
                        <CopyText value={student.phone} label="Phone" className="lg:hidden shrink-0 tabular-nums">
                            <span className="hidden sm:inline">· </span>{formatPhoneDisplay(student.phone)}
                        </CopyText>
                    )}
                </div>
            </div>

            <div className="hidden lg:block w-36 text-xs text-muted truncate">
                {student.phone ? <CopyText value={student.phone} label="Phone" className="tabular-nums">{formatPhoneDisplay(student.phone)}</CopyText> : <span className="text-muted/50">—</span>}
            </div>

            <div className="hidden md:block w-[30%] min-w-0">
                <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-xs font-medium text-primary truncate">{student.primary_course_name || <span className="text-muted">No course</span>}</span>
                    {variant && <span className="text-xs text-muted bg-surface-elevated border border-border-subtle px-1.5 py-0.5 rounded-md shrink-0">{variant}</span>}
                </div>
                <div className="flex items-center gap-1.5 mt-1">
                    <StatusBadge status={student.primary_status} queuePosition={student.primary_queue_position} />
                    {student.total_enrollments > 1 && (
                        <span className="text-xs font-bold text-brand-600 dark:text-brand-400" title="Enrolled in other courses too">
                            +{student.total_enrollments - 1} more
                        </span>
                    )}
                </div>
            </div>

            <div className="hidden md:block w-28 text-xs">
                <div className="text-primary inline-flex items-center gap-1"><Calendar size={11} className="text-muted" />{formatDisplayDate(student.created_at)}</div>
                <div className="text-xs text-muted">{relativeDay(student.created_at.slice(0, 10))}</div>
            </div>

            <div className="flex items-center justify-end gap-1 md:w-[136px] lg:w-[108px] shrink-0">
                <ContactActions phone={student.phone} email={student.email} name={name} copy={false} touch />
                <ChevronRight size={16} className="hidden sm:block text-muted/60 group-hover:text-muted" />
            </div>

            {/* Phones and small tablets: course & status on their own line, under the name */}
            <div className="md:hidden basis-full flex items-center gap-1.5 pl-16 min-w-0">
                <StatusBadge status={student.primary_status} queuePosition={student.primary_queue_position} />
                <span className="text-xs text-muted truncate">{student.primary_course_name}</span>
                {student.total_enrollments > 1 && <span className="text-xs font-bold text-brand-600 dark:text-brand-400 shrink-0">+{student.total_enrollments - 1}</span>}
            </div>
        </div>
    );
}
