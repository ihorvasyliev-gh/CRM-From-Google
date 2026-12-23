import { memo, useState, useCallback, useEffect, useLayoutEffect, useRef, useMemo } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Check, Copy, Loader2, ListChecks, ChevronLeft, ChevronRight, Calendar, Star, Timer, AlertTriangle, Pencil, MoreHorizontal, BellRing, MailCheck, GraduationCap, Link2, ListTodo, FileArchive, Users } from 'lucide-react';
import { useDroppable } from '@dnd-kit/core';
import type { EnrollmentRow } from '../../hooks/useEnrollments';
import type { EnrollmentStatus, StudentArea, StudentFlag } from '../../lib/types';
import { STATUS_CONFIG } from '../../lib/statusConfig';
import EnrollmentCard from './EnrollmentCard';
import type { EligibilityMark } from '../../lib/eligibility';
import { sessionForEnrollment, type CourseSession } from '../../lib/courseSessions';
import { CustomTooltip } from '../ui/Tooltip';
import Menu, { type MenuItem } from '../ui/Menu';
import { useCardsAnimation } from '../../hooks/useListAnimation';
import { useIsCompactDensity } from '../../hooks/useDensity';
import { safeMeasureElement } from '../../hooks/usePageVirtualizer';
import { useScrollingMark } from '../../hooks/useScrollingMark';
import { daysBetween, todayISO } from '../../lib/dateUtils';
import { normalizeEmail } from '../../lib/emailOptOut';
import type { InviteFilter } from '../../lib/inviteDeadline';
import type { SortOrder } from './boardSort';
import { computeColumnGroups, pickTopN, type ColumnGroup } from './boardFilters';
import { pluralize } from '../../lib/plural';

// Cards rendered at first for short lists; once a column exceeds VIRTUALIZE_THRESHOLD,
// @tanstack/react-virtual recycles DOM nodes so 500+ card columns stay smooth.
const INITIAL_CARDS = 24;
const MORE_CARDS = 24;
/** Cards slide into place while at most this many are rendered in the column */
const ANIMATED_CARDS_MAX = 24;
const VIRTUALIZE_THRESHOLD = 24;
const EMPTY_OPTED_OUT: ReadonlySet<string> = new Set();

/** Second line of a column heading while it has no counters of its own to show */
const STAGE_CAPTION: Record<string, string> = {
    requested: 'Waiting for an invitation',
    invited: 'Waiting for an answer',
    confirmed: 'Ready for training',
    completed: 'Finished the course',
};

/** What letting go over a column does (inviting and confirming ask for the date first) */
const DROP_ACTION: Record<string, string> = {
    requested: 'move back',
    invited: 'invite',
    confirmed: 'confirm',
    completed: 'complete',
};
const dropHint = (status: string, count: number) =>
    `Drop to ${DROP_ACTION[status] ?? 'move'}${count > 1 ? ` ${count} people` : ''}`;

/** A labelled control at the end of the heading's second line */
const lineBtn = 'hit-area inline-flex items-center gap-1 h-6 px-1.5 rounded-md text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer';
const lineBtnTone = (on: boolean) => (on
    ? 'bg-brand-500/15 text-brand-600 dark:text-brand-400'
    : 'text-muted hover:text-primary hover:bg-primary/8');

/** About what the header, the filters and the column's heading take from the window's height */
const ABOVE_COLUMN_PX = 280;

/** From this column width on, a row fits course and contacts on one line: two lines instead of three */
const WIDE_ROWS_MIN_WIDTH = 460;

type VirtualRow =
    | { kind: 'header'; key: string; group: ColumnGroup }
    | { kind: 'card'; key: string; enrollment: EnrollmentRow };

/**
 * Isolated virtualized body so scroll ticks from `@tanstack/react-virtual` never re-render
 * `StatusColumn`'s header, counters, or Top-N popover.
 */
function StatusColumnVirtualList({
    status,
    virtualRows,
    wide,
    scrollContainerRef,
    renderGroupHeader,
    renderCard,
    fallbackRender,
}: {
    status: string;
    virtualRows: VirtualRow[];
    wide: boolean;
    scrollContainerRef: React.RefObject<HTMLDivElement | null>;
    renderGroupHeader: (group: ColumnGroup) => React.ReactNode;
    renderCard: (enrollment: EnrollmentRow) => React.ReactNode;
    fallbackRender: () => React.ReactNode;
}) {
    const isCompact = useIsCompactDensity();
    // @tanstack/react-virtual intentionally returns non-memoizable imperative getters
    // eslint-disable-next-line react-hooks/incompatible-library
    const rowVirtualizer = useVirtualizer({
        count: virtualRows.length,
        getScrollElement: () => scrollContainerRef.current,
        estimateSize: (index) => (virtualRows[index]?.kind === 'header' ? 32 : (wide ? 53 : 77) - (isCompact ? 6 : 0)),
        getItemKey: (index) => virtualRows[index]?.key ?? index,
        measureElement: safeMeasureElement,
        overscan: 4,
        // The column is measured once it is on the page. Without a first guess that render has no rows,
        // so the plain list below takes its place: every card is built, dropped and built again.
        initialRect: { width: 0, height: Math.max(0, window.innerHeight - ABOVE_COLUMN_PX) },
    });

    // Re-measure cached item heights whenever the density or the row layout changes
    useEffect(() => {
        rowVirtualizer.measure();
    }, [isCompact, wide, rowVirtualizer]);

    const vItems = rowVirtualizer.getVirtualItems();
    if (vItems.length === 0) {
        return <>{fallbackRender()}</>;
    }

    return (
        <div
            data-testid={`virtual-list-${status}`}
            style={{ height: `${rowVirtualizer.getTotalSize()}px`, position: 'relative', width: '100%' }}
        >
            {vItems.map(virtualItem => {
                const row = virtualRows[virtualItem.index];
                if (!row) return null;
                return (
                    <div
                        key={virtualItem.key}
                        data-index={virtualItem.index}
                        ref={rowVirtualizer.measureElement}
                        style={{
                            position: 'absolute',
                            top: 0,
                            left: 0,
                            width: '100%',
                            transform: `translateY(${virtualItem.start}px)`,
                        }}
                    >
                        {row.kind === 'header' ? renderGroupHeader(row.group) : renderCard(row.enrollment)}
                    </div>
                );
            })}
        </div>
    );
}

interface StatusColumnProps {
    status: string;
    items: EnrollmentRow[];
    selectedIds: Set<string>;
    selectAllInList: (items: EnrollmentRow[]) => void;
    handleCopyEmails: (items: EnrollmentRow[], label: string) => void;
    toggleSelect: (id: string) => void;
    /** Adds a run of cards to the selection (Shift+click) */
    selectMany?: (ids: string[]) => void;
    /** Replaces the selection with the first N picked from this queue */
    onSelectTopN?: (ids: string[]) => void;
    togglePriority: (id: string, current: boolean) => void;
    openEditNote: (enrollment: EnrollmentRow) => void;
    onUpdateNote?: (id: string, noteText: string) => Promise<boolean | void> | void;
    queuePositions: Map<string, number>;
    /** Places of students queued in several languages of a course */
    queueDetails: Map<string, string>;
    flagsByStudentId: Map<string, StudentFlag[]>;
    /** Students marked outside Cork City / approved / area unknown (migration 115) */
    areasByStudentId?: ReadonlyMap<string, StudentArea>;
    /** Students marked not eligible / with a hint to check (migration 116) */
    eligibilityByStudentId?: ReadonlyMap<string, EligibilityMark>;
    completedCoursesByStudentId: Map<string, Array<{id: string, name: string}>>;
    onFlagClick: (enrollment: EnrollmentRow) => void;
    emptyFlags: StudentFlag[];
    emptyCompletedCourses: Array<{id: string, name: string}>;
    totalCount?: number;
    onShowDetail?: (enrollment: EnrollmentRow) => void;
    onMoveStatus?: (id: string, currentStatus: string, targetStatus: EnrollmentStatus) => void;
    onEditCompletedDate?: (enrollment: EnrollmentRow) => void;
    onChangeVariant?: (enrollment: EnrollmentRow) => void;
    onCopyWhatsAppMessage?: (enrollment: EnrollmentRow) => void;
    /** Normalized emails present in email_opt_outs */
    optedOutEmails?: ReadonlySet<string>;
    /** Opens the Pending Approvals dialog from a card's completion-requested banner */
    onOpenApprovals?: () => void;
    /** Time, place and days of the course dates, keyed by courseDateKey */
    sessions: ReadonlyMap<string, CourseSession>;
    /** The board's filters and search: when they change, the column shows its new cards at once */
    filters: object;
    /** Current board sort order (controls date group dividers in Invited & Confirmed) */
    sortOrder?: SortOrder;
    /** Older enrollments of this status are still loading (the first load reads current ones first) */
    loadingOlder?: boolean;
    /** Clickable header alert counters for Invited */
    expiredCount?: number;
    dueSoonCount?: number;
    inviteFilter?: InviteFilter;
    onToggleInviteFilter?: (target: 'expired' | 'soon') => void;
    /** Clickable Priority filter toggle in Requested header */
    priorityOnly?: boolean;
    onTogglePriorityFilter?: () => void;
    /** Optional date grouping toggle on Completed column */
    groupCompletedByDate?: boolean;
    onToggleGroupCompleted?: () => void;
    /** Cohort seat fill when filtered to a single capped course date (shown in Confirmed header) */
    cohortCapacity?: { confirmed: number; max: number } | null;
    /** Suggested Top-N preset (e.g. course max_capacity) */
    suggestedTopN?: number | null;
    /** Desktop column collapse state */
    collapsed?: boolean;
    canCollapse?: boolean;
    onToggleCollapse?: (status: EnrollmentStatus) => void;
    /** True when the floating bulk action bar is open (adds bottom clearance so last cards stay reachable) */
    hasSelection?: boolean;
    /** Everyone being dragged right now, while a drag is on */
    carriedIds?: ReadonlySet<string> | null;
    /** The people just dropped into this column */
    landedIds?: ReadonlySet<string> | null;
    /** Upcoming course dates (`courseId|YYYY-MM-DD`) whose 7-day / day-before attendance reminder was sent */
    remindedWeekKeys?: ReadonlySet<string>;
    remindedDayBeforeKeys?: ReadonlySet<string>;
    /** Date-group quick actions (when a date group belongs to a single course) */
    onEditSession?: (courseId: string, courseName: string, date: string, maxCapacity?: number | null) => void;
    onCohortRemind?: (items: EnrollmentRow[]) => void;
    onCohortFollowUp?: (items: EnrollmentRow[]) => void;
    onCohortComplete?: (items: EnrollmentRow[]) => void;
    onCohortCopyLink?: (courseId: string, date: string) => void;
    onCohortAddTodo?: (courseId: string, courseName: string, date: string) => void;
    onCohortOpenDocuments?: (courseId: string, date: string, status: 'confirmed' | 'completed') => void;
}

const StatusColumn = function StatusColumn({
    status,
    items,
    selectedIds,
    selectAllInList,
    handleCopyEmails,
    toggleSelect,
    selectMany,
    onSelectTopN,
    togglePriority,
    openEditNote,
    onUpdateNote,
    queuePositions,
    queueDetails,
    flagsByStudentId,
    areasByStudentId,
    eligibilityByStudentId,
    completedCoursesByStudentId,
    onFlagClick,
    emptyFlags,
    emptyCompletedCourses,
    totalCount: _totalCount = 0,
    onShowDetail,
    onMoveStatus,
    onEditCompletedDate,
    onChangeVariant,
    onCopyWhatsAppMessage,
    optedOutEmails = EMPTY_OPTED_OUT,
    onOpenApprovals,
    sessions,
    filters,
    sortOrder = 'date-asc',
    loadingOlder = false,
    expiredCount = 0,
    dueSoonCount = 0,
    inviteFilter = 'all',
    onToggleInviteFilter,
    priorityOnly = false,
    onTogglePriorityFilter,
    groupCompletedByDate = false,
    onToggleGroupCompleted,
    cohortCapacity = null,
    suggestedTopN = null,
    collapsed = false,
    canCollapse = false,
    onToggleCollapse,
    hasSelection = false,
    carriedIds = null,
    landedIds = null,
    remindedWeekKeys,
    remindedDayBeforeKeys,
    onEditSession,
    onCohortRemind,
    onCohortFollowUp,
    onCohortComplete,
    onCohortCopyLink,
    onCohortAddTodo,
    onCohortOpenDocuments,
}: StatusColumnProps) {
    const cfg = STATUS_CONFIG[status];

    const { isOver, active, setNodeRef } = useDroppable({
        id: status
    });
    // The column the card came from is no target: dropping there changes nothing
    const isTarget = isOver && active?.data.current?.status !== status;

    // Shift+click selects every card from the one clicked before to this one, in the column's order
    const itemsRef = useRef(items);
    useEffect(() => {
        itemsRef.current = items;
    }, [items]);
    const anchorRef = useRef<string | null>(null);
    const handleToggle = useCallback((id: string, range?: boolean) => {
        const anchor = anchorRef.current;
        anchorRef.current = id;
        if (range && selectMany && anchor && anchor !== id) {
            const list = itemsRef.current;
            const from = list.findIndex(e => e.id === anchor);
            const to = list.findIndex(e => e.id === id);
            if (from !== -1 && to !== -1) {
                selectMany(list.slice(Math.min(from, to), Math.max(from, to) + 1).map(e => e.id));
                return;
            }
        }
        toggleSelect(id);
    }, [selectMany, toggleSelect]);

    // Top-N queue selection popover (Requested column only)
    const [topNOpen, setTopNOpen] = useState(false);
    const [customN, setCustomN] = useState('');
    const [skipUnreachable, setSkipUnreachable] = useState(true);
    const topNRef = useRef<HTMLDivElement | null>(null);
    useEffect(() => {
        if (!topNOpen) return;
        const onDown = (e: MouseEvent) => {
            if (!topNRef.current?.contains(e.target as Node)) setTopNOpen(false);
        };
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                setTopNOpen(false);
            }
        };
        document.addEventListener('mousedown', onDown);
        document.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('mousedown', onDown);
            document.removeEventListener('keydown', onKey);
        };
    }, [topNOpen]);

    const applyTopN = useCallback((n: number) => {
        if (n <= 0) return;
        const picked = pickTopN(itemsRef.current, n, optedOutEmails, skipUnreachable);
        if (picked.length > 0) {
            if (onSelectTopN) onSelectTopN(picked);
            else selectMany?.(picked);
        }
        setTopNOpen(false);
        setCustomN('');
    }, [optedOutEmails, skipUnreachable, onSelectTopN, selectMany]);

    const topNPresets = useMemo(() => {
        const base = [5, 10, 12, 15];
        if (suggestedTopN && suggestedTopN > 0 && !base.includes(suggestedTopN)) {
            return [...base, suggestedTopN].sort((a, b) => a - b);
        }
        return base;
    }, [suggestedTopN]);

    const [visibleCount, setVisibleCount] = useState(INITIAL_CARDS);
    const sentinelRef = useRef<HTMLDivElement | null>(null);
    const scrollContainerRef = useRef<HTMLDivElement | null>(null);
    const virtualized = !collapsed && items.length > VIRTUALIZE_THRESHOLD;
    // Cards slide into place when others leave or arrive; above a few dozen rendered cards
    // virtualization takes over so the DOM stays flat
    const animateCards = useCardsAnimation<HTMLDivElement>(!collapsed && !virtualized && Math.min(items.length, visibleCount) <= ANIMATED_CARDS_MAX, filters);
    // Cards brought in by other filters or a new search don't drop in either: only the ones that
    // arrive (moved here, new) do
    const [cardsFilters, setCardsFilters] = useState(filters);
    const refiltered = cardsFilters !== filters;
    useLayoutEffect(() => {
        if (refiltered) setCardsFilters(filters);
    }, [refiltered, filters]);
    const [wide, setWide] = useState(false);
    useLayoutEffect(() => {
        const node = scrollContainerRef.current;
        if (!node || collapsed) return;
        const measure = () => {
            // 0 while the board's tab is hidden: the layout stays as it was
            if (node.offsetWidth > 0) setWide(node.offsetWidth >= WIDE_ROWS_MIN_WIDTH);
        };
        measure();
        if (typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(measure);
        observer.observe(node);
        return () => observer.disconnect();
    }, [collapsed]);
    const cardsRef = useCallback((node: HTMLDivElement | null) => {
        scrollContainerRef.current = node;
        animateCards(node);
    }, [animateCards]);

    // Intersection Observer for short non-virtualized columns
    useEffect(() => {
        if (collapsed || virtualized) return;
        const sentinel = sentinelRef.current;
        if (!sentinel) return;

        const observer = new IntersectionObserver(
            (entries) => {
                if (entries[0].isIntersecting) {
                    setVisibleCount(prev => {
                        if (prev >= items.length) return prev;
                        return prev + MORE_CARDS;
                    });
                }
            },
            {
                root: scrollContainerRef.current,
                // Well ahead of the end, so cards are there before they scroll into view
                rootMargin: '600px',
                threshold: 0,
            }
        );

        observer.observe(sentinel);
        return () => observer.disconnect();
    }, [items.length, visibleCount, collapsed, virtualized]);

    // Reset the lazy-render window when the list changes (filters, search) — but not while the user
    // is scrolled down: realtime updates also produce a new array and would otherwise yank cards away.
    useEffect(() => {
        if ((scrollContainerRef.current?.scrollTop ?? 0) < 100) {
            setVisibleCount(INITIAL_CARDS);
        }
    }, [items]);

    const markScrolling = useScrollingMark();
    const handleScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
        markScrolling(e.currentTarget);
        if (virtualized) return;
        const el = e.currentTarget;
        if (el.scrollHeight - el.scrollTop - el.clientHeight < 600) {
            setVisibleCount(prev => {
                if (prev >= items.length) return prev;
                return prev + MORE_CARDS;
            });
        }
    }, [items.length, virtualized, markScrolling]);

    const today = todayISO();
    const groups = useMemo(
        () => computeColumnGroups(items, status, sortOrder, today, groupCompletedByDate),
        [items, status, sortOrder, today, groupCompletedByDate],
    );

    const virtualRows = useMemo<VirtualRow[]>(() => {
        if (!virtualized) return [];
        if (!groups) return items.map(enrollment => ({ kind: 'card', key: enrollment.id, enrollment }));
        const rows: VirtualRow[] = [];
        for (const group of groups) {
            rows.push({ kind: 'header', key: `hdr:${group.key}`, group });
            for (const enrollment of group.items) {
                rows.push({ kind: 'card', key: enrollment.id, enrollment });
            }
        }
        return rows;
    }, [virtualized, groups, items]);

    const { allSelected, someSelected, priorityCount, uniquePerCourse, singleCourse } = useMemo(() => {
        if (items.length === 0) {
            return { allSelected: false, someSelected: false, priorityCount: 0, uniquePerCourse: 0, singleCourse: true };
        }
        let selectedCount = 0;
        let priority = 0;
        const pairs = new Set<string>();
        const firstCourseId = items[0]?.course_id ?? '';
        let oneCourse = Boolean(firstCourseId);
        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            if (selectedIds.has(item.id)) selectedCount++;
            if (item.is_priority) priority++;
            const cid = item.course_id || '';
            if (oneCourse && cid !== firstCourseId) oneCourse = false;
            pairs.add(`${item.student_id || item.id}|${cid}`);
        }
        return {
            allSelected: selectedCount === items.length,
            someSelected: selectedCount > 0,
            priorityCount: priority,
            uniquePerCourse: pairs.size,
            singleCourse: oneCourse,
        };
    }, [items, selectedIds]);

    if (!cfg) return null;

    // The column under the pointer, in its stage's colour; always there, so it fades in and out
    const targetHighlight = (
        <div
            aria-hidden
            data-testid={`drop-target-${status}`}
            data-active={isTarget || undefined}
            className={`pointer-events-none absolute inset-0 z-20 rounded-2xl border-2 border-current ${cfg.color} ${cfg.bg} transition-opacity duration-200 ${isTarget ? 'opacity-100' : 'opacity-0'}`}
        />
    );

    // Collapsed slim vertical rail (desktop xl+): stays a valid drag-and-drop target
    if (collapsed) {
        return (
            <div
                ref={setNodeRef}
                role="region"
                aria-label={`${cfg.label} column (collapsed)`}
                className="flex-1 min-h-0 w-11 flex flex-col items-center bg-surface-elevated dark:bg-surface rounded-2xl border border-border-subtle overflow-hidden relative"
            >
                {targetHighlight}
                <button
                    type="button"
                    onClick={() => onToggleCollapse?.(status as EnrollmentStatus)}
                    aria-label={`Expand ${cfg.label} column (${items.length})`}
                    title={`Expand ${cfg.label} (${items.length})`}
                    className={`flex-1 w-full flex flex-col items-center py-3 gap-2.5 text-muted hover:text-primary hover:bg-primary/5 bg-linear-to-b ${cfg.wash} to-transparent to-40% transition-colors cursor-pointer`}
                >
                    <ChevronRight size={14} className="shrink-0" />
                    <span className={`${cfg.color} flex items-center shrink-0`}>{cfg.icon}</span>
                    <span className={`text-[11px] font-bold px-1.5 py-0.5 rounded-full tabular-nums ${cfg.pillBg}`}>
                        {items.length}
                    </span>
                    <span
                        className={`text-xs font-semibold tracking-wide whitespace-nowrap ${cfg.color}`}
                        style={{ writingMode: 'vertical-rl', transform: 'rotate(180deg)' }}
                    >
                        {cfg.label}
                    </span>
                </button>
            </div>
        );
    }

    const hasCounters = uniquePerCourse < items.length
        || (status === 'requested' && (priorityCount > 0 || priorityOnly))
        || (status === 'invited' && !!onToggleInviteFilter && (expiredCount > 0 || dueSoonCount > 0 || inviteFilter === 'expired' || inviteFilter === 'soon'))
        || (status === 'confirmed' && !!cohortCapacity);
    const canPickTopN = status === 'requested' && items.length > 0 && !!(onSelectTopN || selectMany);

    const renderCard = (enrollment: EnrollmentRow) => {
        const emailNorm = normalizeEmail(enrollment.students?.email);
        return (
            <EnrollmentCard
                key={enrollment.id}
                enrollment={enrollment}
                status={status}
                isSelected={selectedIds.has(enrollment.id)}
                toggleSelect={handleToggle}
                togglePriority={togglePriority}
                openEditNote={openEditNote}
                onUpdateNote={onUpdateNote}
                queuePosition={queuePositions.get(enrollment.id)}
                queueDetail={queueDetails.get(enrollment.id)}
                studentFlags={flagsByStudentId.get(enrollment.student_id) || emptyFlags}
                completedCourses={completedCoursesByStudentId.get(enrollment.student_id) || emptyCompletedCourses}
                onFlagClick={onFlagClick}
                onShowDetail={onShowDetail}
                onMoveStatus={onMoveStatus}
                onEditCompletedDate={onEditCompletedDate}
                onChangeVariant={onChangeVariant}
                onCopyWhatsAppMessage={onCopyWhatsAppMessage}
                emailOptedOut={!!emailNorm && optedOutEmails.has(emailNorm)}
                area={areasByStudentId?.get(enrollment.student_id)}
                eligibility={eligibilityByStudentId?.get(enrollment.student_id)}
                onOpenApprovals={onOpenApprovals}
                session={sessionForEnrollment(enrollment, sessions)}
                dropIn={!refiltered && !virtualized}
                virtualized={virtualized}
                wide={wide}
                carried={carriedIds?.has(enrollment.id)}
                landed={landedIds?.has(enrollment.id)}
            />
        );
    };

    const renderGroupHeader = (group: ColumnGroup) => {
        const groupAllSelected = group.items.every(e => selectedIds.has(e.id));
        const groupSomeSelected = group.items.some(e => selectedIds.has(e.id));
        const capText = status === 'confirmed' && group.maxCapacity != null
            ? `${group.items.length}/${group.maxCapacity}`
            : `${group.items.length}`;
        const isOverCap = status === 'confirmed' && group.maxCapacity != null && group.items.length > group.maxCapacity;
        const firstCourseId = group.items[0]?.course_id;
        const firstCourseName = group.items[0]?.courses?.name || 'Course';
        const singleCourse = Boolean(firstCourseId && group.items.every(e => e.course_id === firstCourseId));

        let remindedBadge: { days: string; title: string } | null = null;
        if (status === 'confirmed' && group.kind === 'date' && group.date && singleCourse && firstCourseId) {
            const key = `${firstCourseId}|${group.date}`;
            const sent1d = remindedDayBeforeKeys?.has(key);
            const sent7d = remindedWeekKeys?.has(key);
            if (sent1d && sent7d) remindedBadge = { days: '7d + 1d', title: '7-day and day-before reminders sent' };
            else if (sent1d) remindedBadge = { days: '1d', title: 'Day-before reminder sent' };
            else if (sent7d) remindedBadge = { days: '7d', title: '7-day reminder sent' };
        }

        const hasCohortMenu = Boolean(
            group.kind === 'date' && group.date && singleCourse && firstCourseId && (
                (status === 'confirmed' && onCohortRemind) ||
                (status === 'invited' && onCohortFollowUp) ||
                (status === 'confirmed' && onCohortComplete) ||
                ((status === 'invited' || status === 'confirmed') && onCohortCopyLink) ||
                ((status === 'confirmed' || status === 'completed') && onCohortOpenDocuments) ||
                onEditSession ||
                onCohortAddTodo
            ),
        );

        const buildCohortMenuItems = (): MenuItem[] => {
            const menuItems: MenuItem[] = [];
            if (group.kind === 'date' && group.date && singleCourse && firstCourseId) {
                if (status === 'confirmed' && onCohortRemind) {
                    menuItems.push({ label: 'Send reminder', icon: <BellRing size={13} />, onSelect: () => onCohortRemind(group.items) });
                }
                if (status === 'invited' && onCohortFollowUp) {
                    menuItems.push({ label: 'Send follow-up', icon: <MailCheck size={13} />, onSelect: () => onCohortFollowUp(group.items) });
                }
                if (status === 'confirmed' && onCohortComplete) {
                    menuItems.push({ label: 'Complete cohort', icon: <GraduationCap size={13} />, onSelect: () => onCohortComplete(group.items) });
                }
                if ((status === 'invited' || status === 'confirmed') && onCohortCopyLink) {
                    menuItems.push({ label: 'Copy /c/:token link', icon: <Link2 size={13} />, onSelect: () => onCohortCopyLink(firstCourseId, group.date!) });
                }
                if ((status === 'confirmed' || status === 'completed') && onCohortOpenDocuments) {
                    menuItems.push({
                        label: 'Open in Documents Studio',
                        icon: <FileArchive size={13} />,
                        onSelect: () => onCohortOpenDocuments(firstCourseId, group.date!, status),
                    });
                }
                if (onEditSession) {
                    menuItems.push({ label: 'Edit session schedule…', icon: <Pencil size={13} />, onSelect: () => onEditSession(firstCourseId, firstCourseName, group.date!, group.maxCapacity) });
                }
                if (onCohortAddTodo) {
                    menuItems.push({ label: 'Add To-Do for cohort', icon: <ListTodo size={13} />, onSelect: () => onCohortAddTodo(firstCourseId, firstCourseName, group.date!) });
                }
            }
            return menuItems;
        };

        return (
            <div
                data-testid={`date-group-${group.key}`}
                className={`flex items-center justify-between gap-1.5 h-8 pl-3 pr-2 bg-surface-elevated border-b border-border-subtle text-xs font-semibold ${
                    group.kind === 'priority' || group.isPast ? 'text-status-requested' : 'text-primary'
                }`}
            >
                <div className="flex items-center gap-1.5 min-w-0">
                    {group.kind === 'priority' ? (
                        <Star size={11} fill="currentColor" className="shrink-0" />
                    ) : group.isPast ? (
                        <AlertTriangle size={11} className="shrink-0" />
                    ) : (
                        <Calendar size={12} className="shrink-0 text-muted" />
                    )}
                    <span className="truncate" title={group.label}>
                        {group.isPast ? `Past · ${group.label}` : nearDayLabel(group, today)}
                    </span>
                    <span className={`text-[11px] tabular-nums px-1.5 py-px rounded-full shrink-0 ${
                        isOverCap ? 'bg-red-500/15 text-status-rejected font-bold' : 'bg-primary/8 text-muted'
                    }`}>
                        {capText}
                    </span>
                    {remindedBadge && (
                        <span
                            title={remindedBadge.title}
                            className="inline-flex items-center gap-0.5 text-[10px] font-semibold px-1.5 py-px rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 whitespace-nowrap shrink-0"
                        >
                            <BellRing size={10} aria-hidden="true" />
                            <span className="sr-only">{remindedBadge.title}</span>
                            <span aria-hidden="true">{remindedBadge.days}</span>
                        </span>
                    )}
                </div>
                <div className="flex items-center gap-0.5 shrink-0">
                    {group.kind === 'date' && group.date && singleCourse && firstCourseId && onEditSession && (
                        <button
                            type="button"
                            onClick={() => onEditSession(firstCourseId, firstCourseName, group.date!, group.maxCapacity)}
                            aria-label={`Edit schedule for ${group.label}`}
                            title="Edit time, venue & multi-day schedule"
                            className="hit-area p-1 rounded-md text-muted hover:text-primary hover:bg-primary/8 transition-colors cursor-pointer"
                        >
                            <Pencil size={12} />
                        </button>
                    )}
                    {hasCohortMenu && (
                        <Menu
                            label={`Cohort actions for ${group.label}`}
                            items={buildCohortMenuItems}
                            triggerClassName="hit-area p-1 rounded-md text-muted hover:text-primary hover:bg-primary/8 transition-colors cursor-pointer"
                        >
                            <MoreHorizontal size={14} />
                        </Menu>
                    )}
                    <button
                        type="button"
                        onClick={() => selectAllInList(group.items)}
                        aria-label={`${groupAllSelected ? 'Deselect' : 'Select'} all ${group.items.length} in ${group.label}`}
                        title={`${groupAllSelected ? 'Deselect' : 'Select'} all ${group.items.length} in ${group.label}`}
                        className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[11px] font-semibold transition-colors cursor-pointer shrink-0 ${
                            groupAllSelected
                                ? 'bg-brand-500 text-white'
                                : groupSomeSelected
                                    ? 'bg-brand-500/20 text-brand-600 dark:text-brand-400'
                                    : 'hover:bg-primary/8 text-muted hover:text-primary'
                        }`}
                    >
                        {groupAllSelected ? <Check size={10} strokeWidth={3} /> : null}
                        <span>{groupAllSelected ? 'Selected' : 'Select'}</span>
                    </button>
                </div>
            </div>
        );
    };

    const renderNonVirtualizedList = () => {
        if (!groups) {
            return items.slice(0, visibleCount).map(renderCard);
        }

        let budget = visibleCount;
        const nodes: React.ReactNode[] = [];
        for (const group of groups) {
            if (budget <= 0) break;
            const visibleInGroup = group.items.slice(0, budget);
            budget -= visibleInGroup.length;
            nodes.push(
                <div key={group.key}>
                    {renderGroupHeader(group)}
                    {visibleInGroup.map(renderCard)}
                </div>
            );
        }
        return nodes;
    };

    const renderCardsList = () => {
        if (virtualized) {
            return (
                <StatusColumnVirtualList
                    status={status}
                    virtualRows={virtualRows}
                    wide={wide}
                    scrollContainerRef={scrollContainerRef}
                    renderGroupHeader={renderGroupHeader}
                    renderCard={renderCard}
                    fallbackRender={renderNonVirtualizedList}
                />
            );
        }
        return renderNonVirtualizedList();
    };

    return (
        <div
            ref={setNodeRef}
            className="flex-1 min-h-0 flex flex-col bg-surface rounded-2xl border border-border-subtle overflow-hidden relative"
        >
            {targetHighlight}
            {/* Two lines of a fixed height in every column, so the first cards line up across the board */}
            <div className="relative z-10 shrink-0 border-b border-border-subtle bg-surface">
                <div aria-hidden className={`pointer-events-none absolute inset-0 bg-linear-to-b ${cfg.wash} to-transparent`} />
                <div className="status-column-header @container relative px-2.5 py-2 md:px-3 md:py-2.5">
                    <div className="flex items-center justify-between gap-1 h-6">
                        <div className="flex items-center gap-1.5 min-w-0">
                            <span className={`${cfg.color} flex items-center shrink-0 @max-[230px]:hidden`}>
                                {cfg.icon}
                            </span>
                            <h3 className="text-sm font-semibold text-primary tracking-tight truncate">{cfg.label}</h3>
                            <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${cfg.pillBg} tabular-nums`}>
                                {items.length.toLocaleString('en-IE')}
                            </span>
                            {loadingOlder && (
                                <span role="status" className="flex items-center text-muted" title="Loading older enrollments">
                                    <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                                    <span className="sr-only">Loading older enrollments</span>
                                </span>
                            )}
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                            {items.length > 0 && (
                                <CustomTooltip content={`Copy all ${items.length} ${cfg.label} emails`}>
                                    <button
                                        onClick={() => handleCopyEmails(items, cfg.label)}
                                        aria-label={`Copy all ${cfg.label} emails`}
                                        className="hit-area p-1.5 text-muted hover:text-primary hover:bg-primary/8 rounded-lg transition-colors"
                                    >
                                        <Copy size={14} />
                                    </button>
                                </CustomTooltip>
                            )}
                            {items.length > 0 && (
                                <CustomTooltip content={allSelected ? `Deselect all ${items.length} in column` : `Select all ${items.length} in column`}>
                                    <button
                                        onClick={() => selectAllInList(items)}
                                        aria-label={allSelected ? 'Deselect all in column' : 'Select all in column'}
                                        className={`hit-area w-5 h-5 rounded-md border-2 flex items-center justify-center transition-all ${allSelected
                                            ? 'bg-brand-500 border-brand-500 text-white shadow-xs'
                                            : someSelected
                                                ? 'bg-brand-500/20 border-brand-500/50 text-brand-500'
                                                : 'border-border-strong hover:border-brand-500/50'
                                            }`}
                                    >
                                        {(allSelected || someSelected) && <Check size={12} strokeWidth={3} />}
                                    </button>
                                </CustomTooltip>
                            )}
                            {canCollapse && onToggleCollapse && (
                                <CustomTooltip content={`Collapse ${cfg.label} column`}>
                                    <button
                                        type="button"
                                        onClick={() => onToggleCollapse(status as EnrollmentStatus)}
                                        aria-label={`Collapse ${cfg.label} column`}
                                        className="hidden xl:inline-flex items-center justify-center p-1 text-muted hover:text-primary hover:bg-primary/8 rounded-lg transition-colors"
                                    >
                                        <ChevronLeft size={14} />
                                    </button>
                                </CustomTooltip>
                            )}
                        </div>
                    </div>
                    {isTarget && (
                        <p className={`mt-1 h-6 leading-6 text-xs font-semibold truncate ${cfg.color}`}>
                            {dropHint(status, carriedIds?.size ?? 1)}
                        </p>
                    )}
                    <div className={`mt-1 items-center justify-between gap-1 h-6 ${isTarget ? 'hidden' : 'flex'}`}>
                        <div className="flex items-center gap-1.5 min-w-0">
                            {uniquePerCourse < items.length && (
                                <span
                                    data-testid={`unique-count-${status}`}
                                    className="inline-flex items-center gap-0.5 text-[11px] font-semibold px-1.5 py-0.5 rounded-full bg-surface border border-border-subtle text-muted tabular-nums whitespace-nowrap"
                                    title={singleCourse
                                        ? `${uniquePerCourse} unique ${uniquePerCourse === 1 ? 'person' : 'people'} across ${items.length} language requests (Analytics & Reports count 1 per person per course)`
                                        : `${uniquePerCourse} unique course requests across ${items.length} cards (multi-language requests for the same course count once in Analytics & Reports)`}
                                >
                                    <Users size={10} aria-hidden="true" className="shrink-0" />
                                    {uniquePerCourse.toLocaleString('en-IE')} {singleCourse ? (uniquePerCourse === 1 ? 'person' : 'people') : 'unique'}
                                </span>
                            )}
                            {status === 'requested' && (priorityCount > 0 || priorityOnly) && (
                                onTogglePriorityFilter ? (
                                    <button
                                        type="button"
                                        onClick={onTogglePriorityFilter}
                                        aria-pressed={priorityOnly}
                                        className={`flex items-center gap-0.5 text-xs font-semibold px-1.5 py-0.5 rounded-full shadow-xs transition-all cursor-pointer ${
                                            priorityOnly
                                                ? 'bg-amber-500 text-white ring-2 ring-amber-500/30'
                                                : 'priority-badge hover:brightness-95'
                                        }`}
                                        title={priorityOnly ? 'Showing priority only — click to show all' : `${priorityCount} priority — click to filter`}
                                    >
                                        <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" className="shrink-0">
                                            <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                                        </svg>
                                        {priorityCount}
                                    </button>
                                ) : (
                                    <span
                                        className="flex items-center gap-0.5 text-xs font-semibold px-1.5 py-0.5 rounded-full priority-badge shadow-xs"
                                        title={`${priorityCount} priority enrollment${priorityCount > 1 ? 's' : ''}`}
                                    >
                                        <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" className="shrink-0">
                                            <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                                        </svg>
                                        {priorityCount}
                                    </span>
                                )
                            )}
                            {status === 'invited' && (expiredCount > 0 || inviteFilter === 'expired') && onToggleInviteFilter && (
                                <button
                                    type="button"
                                    onClick={() => onToggleInviteFilter('expired')}
                                    aria-pressed={inviteFilter === 'expired'}
                                    title={inviteFilter === 'expired' ? 'Showing expired only — click to show all' : `${pluralize(expiredCount, 'expired invitation')} — click to filter`}
                                    className={`inline-flex items-center gap-0.5 text-[11px] font-bold px-1.5 py-0.5 rounded-full tabular-nums transition-all cursor-pointer ${
                                        inviteFilter === 'expired'
                                            ? 'bg-red-600 text-white shadow-xs'
                                            : 'bg-red-500/15 text-status-rejected hover:bg-red-500/25'
                                    }`}
                                >
                                    <Timer size={10} />
                                    {expiredCount} expired
                                </button>
                            )}
                            {status === 'invited' && (dueSoonCount > 0 || inviteFilter === 'soon') && onToggleInviteFilter && (
                                <button
                                    type="button"
                                    onClick={() => onToggleInviteFilter('soon')}
                                    aria-pressed={inviteFilter === 'soon'}
                                    title={inviteFilter === 'soon' ? 'Showing due within 48h — click to show all' : `${dueSoonCount} due within 48h — click to filter`}
                                    className={`inline-flex items-center gap-0.5 text-[11px] font-bold px-1.5 py-0.5 rounded-full tabular-nums transition-all cursor-pointer ${
                                        inviteFilter === 'soon'
                                            ? 'bg-amber-500 text-white shadow-xs'
                                            : 'bg-amber-500/15 text-status-requested hover:bg-amber-500/25'
                                    }`}
                                >
                                    {dueSoonCount} due soon
                                </button>
                            )}
                            {status === 'confirmed' && cohortCapacity && (
                                <span
                                    title={`${cohortCapacity.confirmed} confirmed of ${cohortCapacity.max} places`}
                                    className={`text-[11px] font-bold tabular-nums px-1.5 py-0.5 rounded-full ${
                                        cohortCapacity.confirmed > cohortCapacity.max
                                            ? 'bg-red-500/15 text-status-rejected'
                                            : cohortCapacity.confirmed === cohortCapacity.max
                                                ? 'bg-amber-500/15 text-status-requested'
                                                : 'bg-success/15 text-status-confirmed'
                                    }`}
                                >
                                    {cohortCapacity.confirmed}/{cohortCapacity.max} places
                                </span>
                            )}
                            {!hasCounters && <span className="text-xs text-muted truncate">{STAGE_CAPTION[status]}</span>}
                        </div>
                        <div className="flex items-center shrink-0">
                            {canPickTopN && (
                                <div ref={topNRef} className="relative">
                                    <CustomTooltip content="Select first N in queue">
                                        <button
                                            type="button"
                                            onClick={() => setTopNOpen(prev => !prev)}
                                            aria-label="Select top N in queue"
                                            aria-expanded={topNOpen}
                                            className={`${lineBtn} ${lineBtnTone(topNOpen)}`}
                                        >
                                            <ListChecks size={14} />
                                            Top N
                                        </button>
                                    </CustomTooltip>
                                    {topNOpen && (
                                        <div
                                            role="dialog"
                                            aria-label="Select top N from queue"
                                            className="absolute right-0 top-full mt-1.5 z-40 w-56 rounded-xl bg-surface border border-border-subtle shadow-float p-3 space-y-2.5 animate-popoverScaleIn origin-top-right"
                                        >
                                            <p className="text-xs font-bold text-primary">Select first N in queue</p>
                                            <div className="flex flex-wrap gap-1.5">
                                                {topNPresets.map(n => (
                                                    <button
                                                        key={n}
                                                        type="button"
                                                        onClick={() => applyTopN(n)}
                                                        className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                                                            suggestedTopN === n
                                                                ? 'bg-brand-500/10 border-brand-500/40 text-brand-600 dark:text-brand-400 hover:bg-brand-500/20'
                                                                : 'bg-surface-elevated border-border-subtle text-primary hover:border-brand-500'
                                                        }`}
                                                    >
                                                        Top {n}
                                                    </button>
                                                ))}
                                            </div>
                                            <form
                                                className="flex gap-1.5"
                                                onSubmit={e => {
                                                    e.preventDefault();
                                                    const n = parseInt(customN, 10);
                                                    if (n > 0) applyTopN(n);
                                                }}
                                            >
                                                <input
                                                    type="number"
                                                    min={1}
                                                    max={items.length}
                                                    value={customN}
                                                    onChange={e => setCustomN(e.target.value)}
                                                    placeholder="Custom…"
                                                    aria-label="Custom number of students"
                                                    className="w-full min-w-0 px-2.5 py-1.5 text-xs bg-surface-elevated border border-border-subtle rounded-lg text-primary focus:outline-hidden focus:border-brand-500"
                                                />
                                                <button
                                                    type="submit"
                                                    disabled={!parseInt(customN, 10)}
                                                    className="px-2.5 py-1.5 text-xs font-semibold text-white bg-brand-500 hover:bg-brand-600 disabled:opacity-40 rounded-lg transition-colors shrink-0"
                                                >
                                                    Pick
                                                </button>
                                            </form>
                                            <label className="flex items-center gap-2 text-[11px] text-muted cursor-pointer select-none">
                                                <input
                                                    type="checkbox"
                                                    checked={skipUnreachable}
                                                    onChange={e => setSkipUnreachable(e.target.checked)}
                                                    className="rounded-sm accent-brand-500"
                                                />
                                                <span>Skip unsubscribed &amp; no email</span>
                                            </label>
                                        </div>
                                    )}
                                </div>
                            )}
                            {status === 'completed' && onToggleGroupCompleted && items.length > 0 && (
                                <CustomTooltip content={groupCompletedByDate ? 'Ungroup by date' : 'Group by completion date'}>
                                    <button
                                        type="button"
                                        onClick={onToggleGroupCompleted}
                                        aria-pressed={groupCompletedByDate}
                                        aria-label={groupCompletedByDate ? 'Ungroup completed by date' : 'Group completed by date'}
                                        className={`${lineBtn} ${lineBtnTone(groupCompletedByDate)}`}
                                    >
                                        <Calendar size={13} />
                                        By date
                                    </button>
                                </CustomTooltip>
                            )}
                        </div>
                    </div>
                </div>
            </div>

            <div className="flex-1 min-h-0 relative" style={{ minHeight: 0 }}>
                <div
                    ref={cardsRef}
                    className={`status-column-cards overflow-y-auto overscroll-y-contain touch-pan-y ${hasSelection ? 'pb-24' : ''}`}
                    style={{ height: '100%' }}
                    onScroll={handleScroll}
                >
                    {items.length === 0 && (
                        <div className="flex flex-col items-center justify-center py-10 m-3 rounded-xl border-2 border-dashed border-border-strong/40">
                            <div className={`w-10 h-10 rounded-full ${cfg.bg} flex items-center justify-center mb-2.5 ${cfg.color} opacity-40`}>
                                {cfg.icon}
                            </div>
                            <p className="text-xs font-semibold uppercase tracking-wider text-muted">
                                {loadingOlder ? 'Loading…' : 'No enrollments'}
                            </p>
                        </div>
                    )}
                    {renderCardsList()}
                    {/* Sentinel for IntersectionObserver lazy load (short non-virtualized columns) */}
                    {!virtualized && visibleCount < items.length && (
                        <div ref={sentinelRef} className="py-3 flex items-center justify-center">
                            <div className="flex gap-1">
                                <div className="w-1.5 h-1.5 rounded-full bg-brand-400/50" />
                                <div className="w-1.5 h-1.5 rounded-full bg-brand-400/50" />
                                <div className="w-1.5 h-1.5 rounded-full bg-brand-400/50" />
                            </div>
                        </div>
                    )}
                </div>
                {items.length > 0 && (
                    <div className="pointer-events-none absolute bottom-0 left-0 right-0 h-10 bg-linear-to-t from-surface to-transparent" />
                )}
            </div>
        </div>
    );
};

/** "Today" / "Tomorrow" (the date is on every card and in the tooltip), else the group's own label. */
function nearDayLabel(group: ColumnGroup, today: string): string {
    const away = group.date ? daysBetween(today, group.date) : -1;
    if (!group.date || away < 0 || away > 1) return group.label;
    return away === 0 ? 'Today' : 'Tomorrow';
}

export default memo(StatusColumn, (prev, next) => {
    if (prev.status !== next.status) return false;
    if (prev.toggleSelect !== next.toggleSelect) return false;
    if (prev.selectMany !== next.selectMany) return false;
    if (prev.onSelectTopN !== next.onSelectTopN) return false;
    if (prev.togglePriority !== next.togglePriority) return false;
    if (prev.openEditNote !== next.openEditNote) return false;
    if (prev.onUpdateNote !== next.onUpdateNote) return false;
    if (prev.selectAllInList !== next.selectAllInList) return false;
    if (prev.handleCopyEmails !== next.handleCopyEmails) return false;
    if (prev.onFlagClick !== next.onFlagClick) return false;
    if (prev.totalCount !== next.totalCount) return false;
    if (prev.onShowDetail !== next.onShowDetail) return false;
    if (prev.onMoveStatus !== next.onMoveStatus) return false;
    if (prev.optedOutEmails !== next.optedOutEmails) return false;
    if (prev.areasByStudentId !== next.areasByStudentId) return false;
    if (prev.eligibilityByStudentId !== next.eligibilityByStudentId) return false;
    if (prev.onOpenApprovals !== next.onOpenApprovals) return false;
    if (prev.sessions !== next.sessions) return false;
    if (prev.filters !== next.filters) return false;
    if (prev.sortOrder !== next.sortOrder) return false;
    if (prev.loadingOlder !== next.loadingOlder) return false;
    if (prev.expiredCount !== next.expiredCount) return false;
    if (prev.dueSoonCount !== next.dueSoonCount) return false;
    if (prev.inviteFilter !== next.inviteFilter) return false;
    if (prev.onToggleInviteFilter !== next.onToggleInviteFilter) return false;
    if (prev.priorityOnly !== next.priorityOnly) return false;
    if (prev.onTogglePriorityFilter !== next.onTogglePriorityFilter) return false;
    if (prev.cohortCapacity?.confirmed !== next.cohortCapacity?.confirmed || prev.cohortCapacity?.max !== next.cohortCapacity?.max) return false;
    if (prev.suggestedTopN !== next.suggestedTopN) return false;
    if (prev.collapsed !== next.collapsed) return false;
    if (prev.canCollapse !== next.canCollapse) return false;
    if (prev.onToggleCollapse !== next.onToggleCollapse) return false;
    if (prev.hasSelection !== next.hasSelection) return false;
    if (prev.carriedIds !== next.carriedIds) return false;
    if (prev.landedIds !== next.landedIds) return false;
    if (prev.remindedWeekKeys !== next.remindedWeekKeys) return false;
    if (prev.remindedDayBeforeKeys !== next.remindedDayBeforeKeys) return false;
    if (prev.groupCompletedByDate !== next.groupCompletedByDate) return false;
    if (prev.onEditCompletedDate !== next.onEditCompletedDate) return false;
    if (prev.onChangeVariant !== next.onChangeVariant) return false;
    if (prev.onCopyWhatsAppMessage !== next.onCopyWhatsAppMessage) return false;
    if (prev.onEditSession !== next.onEditSession) return false;
    if (prev.onCohortRemind !== next.onCohortRemind) return false;
    if (prev.onCohortFollowUp !== next.onCohortFollowUp) return false;
    if (prev.onCohortComplete !== next.onCohortComplete) return false;
    if (prev.onCohortCopyLink !== next.onCohortCopyLink) return false;
    if (prev.onCohortAddTodo !== next.onCohortAddTodo) return false;
    if (prev.onCohortOpenDocuments !== next.onCohortOpenDocuments) return false;

    if (prev.items === next.items &&
        prev.selectedIds === next.selectedIds &&
        prev.queuePositions === next.queuePositions &&
        prev.queueDetails === next.queueDetails &&
        prev.flagsByStudentId === next.flagsByStudentId &&
        prev.completedCoursesByStudentId === next.completedCoursesByStudentId) {
        return true;
    }

    if (prev.items.length !== next.items.length) return false;
    // A changed row is a new object in the cached list (unchanged ones keep theirs), whatever
    // changed in it: the student's phone or name, a note, a date, a completion request
    for (let i = 0; i < prev.items.length; i++) {
        if (prev.items[i] !== next.items[i]) return false;
    }

    for (const item of prev.items) {
        if (prev.selectedIds.has(item.id) !== next.selectedIds.has(item.id)) return false;
    }
    for (const item of next.items) {
        if (prev.selectedIds.has(item.id) !== next.selectedIds.has(item.id)) return false;
    }

    for (const item of prev.items) {
        if (prev.queuePositions.get(item.id) !== next.queuePositions.get(item.id)) return false;
        if (prev.queueDetails.get(item.id) !== next.queueDetails.get(item.id)) return false;
    }

    // Compare flags and completed courses count for students in this column
    for (const item of prev.items) {
        const prevFlags = prev.flagsByStudentId.get(item.student_id);
        const nextFlags = next.flagsByStudentId.get(item.student_id);
        if ((prevFlags?.length || 0) !== (nextFlags?.length || 0)) return false;

        const prevCourses = prev.completedCoursesByStudentId.get(item.student_id);
        const nextCourses = next.completedCoursesByStudentId.get(item.student_id);
        if ((prevCourses?.length || 0) !== (nextCourses?.length || 0)) return false;
    }

    return true;
});
