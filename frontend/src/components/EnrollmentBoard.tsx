import { Suspense, useState, useMemo, useEffect, useCallback, useRef, startTransition } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, Calendar, Globe, GraduationCap, Mail, RotateCcw, X } from 'lucide-react';
import { DndContext, DragEndEvent, DragStartEvent, DragOverlay, type DropAnimation, closestCenter, pointerWithin, rectIntersection, type CollisionDetection, KeyboardSensor, MouseSensor, useSensor, useSensors, MeasuringStrategy, defaultDropAnimationSideEffects } from '@dnd-kit/core';
import { supabase } from '../lib/supabase';
import { lazyWithRetry } from '../lib/lazyWithRetry';
import { usePersistentState } from '../hooks/usePersistentState';

import { useEnrollments, type EnrollmentRow } from '../hooks/useEnrollments';
import { isAnyModalOpen } from '../hooks/useModalBehavior';
import { useDialogMount, useLastPresent } from '../hooks/usePresence';
import { useBulkActions } from '../hooks/useBulkActions';
import { sendRescheduleNoticeEmail, useInviteFlow } from '../hooks/useInviteFlow';
import { COURSE_SESSIONS_QUERY_KEY, useCourseSessions } from '../hooks/useCourseSessions';
import { courseDateKey, sessionForEnrollment, sessionHasSchedule, sessionToRow } from '../lib/courseSessions';
import { useSentReminders } from '../lib/reminders';
import { triggerBoardUndo } from '../lib/statusUndo';
import { useStudentFlags } from '../hooks/useStudentFlags';
import { useStudentAreas } from '../hooks/useStudentAreas';
import { useStudentEligibility } from '../hooks/useStudentEligibility';
import { cleanVariant, fullName, getCoursePill, isEnrollmentStatus, PIPELINE_STATUSES, SECONDARY_STATUSES, Student, type EnrollmentStatus } from '../lib/types';
import { formatDayDateShort, todayISO } from '../lib/dateUtils';
import { STATUS_CONFIG } from '../lib/statusConfig';
import { listEmailOptOutsSafe, normalizeEmail } from '../lib/emailOptOut';
import { formatWhatsAppInviteMessage, formatWhatsAppReminderMessage } from '../lib/contactUtils';
import type { NavigateFn, NavState } from '../lib/navigation';
import type { TodoDraftSeed } from './Todos/TodoQuickAdd';

import FilterBar from './EnrollmentBoard/FilterBar';
import StatusColumn from './EnrollmentBoard/StatusColumn';
import DragPreview from './EnrollmentBoard/DragPreview';
import { keepUnderPointer } from './EnrollmentBoard/dragPosition';
import SecondaryPanel from './EnrollmentBoard/SecondaryPanel';
import BulkActionBar from './EnrollmentBoard/BulkActionBar';
import InviteDateModal from './EnrollmentBoard/InviteDateModal';
import ConfirmDateModal from './EnrollmentBoard/ConfirmDateModal';
import EditNoteModal from './EnrollmentBoard/EditNoteModal';
import StudentFlagModal from './EnrollmentBoard/StudentFlagModal';
import SessionManagerModal from './EnrollmentBoard/SessionManagerModal';
import { outsideInviteQuestion, type OutsideInviteQuestion } from './EnrollmentBoard/dialogPeople';
import ConfirmDialog from './ConfirmDialog';
import Modal from './ui/Modal';

const StudentDetail = lazyWithRetry(() => import('./StudentDetail'));
const EnrollmentModal = lazyWithRetry(() => import('./EnrollmentModal'));
const GenerateDocsModal = lazyWithRetry(() => import('./EnrollmentBoard/GenerateDocsModal'));
import { Button } from './ui/Button';
import { DateInput } from './ui/DatePicker';
import { showToast } from '../lib/toast';
import type { InviteFilter } from '../lib/inviteDeadline';
import { computeQueuePositions } from '../lib/queuePositions';
import { useBoardFilters } from './EnrollmentBoard/useBoardFilters';
import { pluralize } from '../lib/plural';

const EMPTY_FLAGS: import('../lib/types').StudentFlag[] = [];
const EMPTY_ITEMS: EnrollmentRow[] = [];

/** Prefer the column directly under the pointer so narrow w-11 collapsed columns never steal drops. */
const boardCollisionDetection: CollisionDetection = (args) => {
    const pointerCollisions = pointerWithin(args);
    if (pointerCollisions.length > 0) return pointerCollisions;
    const intersecting = rectIntersection(args);
    if (intersecting.length > 0) return intersecting;
    return closestCenter(args);
};
const isPipelineList = (v: unknown): v is EnrollmentStatus[] =>
    Array.isArray(v) && v.every(item => (PIPELINE_STATUSES as readonly unknown[]).includes(item));
const EMPTY_COMPLETED_COURSES: Array<{id: string, name: string}> = [];

// dnd-kit config (module-level so the objects are stable)
const MOUSE_SENSOR_OPTS = { activationConstraint: { distance: 5 } };
const MEASURING_CONFIG = { droppable: { strategy: MeasuringStrategy.BeforeDragging } };
// As large as the preview, not as the card it came from
const PREVIEW_STYLE = { width: 'auto', height: 'auto' };
const PREVIEW_MODIFIERS = [keepUnderPointer];
const EASE_OUT = 'cubic-bezier(0.16, 1, 0.3, 1)';
/** Let go outside a new column: the preview returns to its card */
const RETURN_ANIMATION: DropAnimation = {
    duration: 220,
    easing: EASE_OUT,
    sideEffects: defaultDropAnimationSideEffects({ styles: { active: { opacity: '0.4' } } }),
};
/** Dropped on a new column: the preview fades out right there instead of flying back first */
const LAND_ANIMATION: DropAnimation = {
    duration: 160,
    easing: EASE_OUT,
    sideEffects: null,
    keyframes: ({ transform: { initial } }) => [
        { opacity: 1, transform: `translate3d(${initial.x}px, ${initial.y}px, 0)` },
        { opacity: 0, transform: `translate3d(${initial.x}px, ${initial.y}px, 0) scale(0.95)` },
    ],
};

/** Empty columns with card shapes, while the first enrollments load. */
function BoardSkeleton() {
    return (
        <div role="status" aria-label="Loading enrollments" className="flex-1 min-h-0 flex overflow-hidden gap-2 md:gap-4 pb-2">
            {PIPELINE_STATUSES.map(status => (
                <div
                    key={status}
                    className="w-[calc(100vw-2.5rem)] sm:w-[350px] md:w-[360px] shrink-0 xl:flex-1 xl:min-w-0 xl:w-auto xl:shrink flex flex-col rounded-2xl bg-surface border border-border-subtle overflow-hidden"
                >
                    <div className={`h-[73px] shrink-0 px-3 py-2.5 border-b border-border-subtle bg-linear-to-b ${STATUS_CONFIG[status].wash} to-transparent`}>
                        <span className="flex items-center gap-1.5 h-6 text-sm font-semibold text-primary">
                            <span className={STATUS_CONFIG[status].color}>{STATUS_CONFIG[status].icon}</span>
                            {STATUS_CONFIG[status].label}
                        </span>
                    </div>
                    <div className="animate-pulse">
                        {Array.from({ length: 6 }, (_, i) => (
                            <div key={i} className="flex gap-2.5 px-3 py-2 h-[77px] border-b border-border-subtle">
                                <div className="w-8 h-8 rounded-lg bg-primary/8 shrink-0" />
                                <div className="flex-1 space-y-2.5 pt-1">
                                    <div className="h-3 w-1/2 rounded-sm bg-primary/8" />
                                    <div className="h-2.5 w-2/3 rounded-sm bg-primary/8" />
                                    <div className="h-2.5 w-1/3 rounded-sm bg-primary/8" />
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            ))}
        </div>
    );
}

export default function EnrollmentBoard({
    initialCourseFilter,
    initialCourseDate,
    initialInviteFilter,
    initialStatus,
    navKey,
    onOpenApprovals,
    onNavigate,
    onOpenStudentDetail,
    onQuickTodo,
}: {
    initialCourseFilter?: string;
    initialCourseDate?: string;
    initialInviteFilter?: InviteFilter;
    /** Status to bring into view (dashboard status links) */
    initialStatus?: EnrollmentStatus;
    /** Bumped by App when navigating with fresh navState while Board is kept mounted */
    navKey?: string | number;
    /** Opens the app-wide Pending Approvals modal when clicking a card's completion-requested banner */
    onOpenApprovals?: () => void;
    /** App-wide navigator (used by StudentDetail when jumping to another page) */
    onNavigate?: NavigateFn;
    /** Opens the app-wide URL-driven StudentDetail drawer when provided */
    onOpenStudentDetail?: (studentId: string) => void;
    /** Opens the global Quick To-Do modal seeded with course/date context */
    onQuickTodo?: (seed?: Omit<TodoDraftSeed, 'key'>) => void;
}) {
    const queryClient = useQueryClient();

    // Modals
    const [enrollModalOpen, setEnrollModalOpen] = useState(false);
    // Time, place and days of the course dates, shown on the cards
    const courseSessions = useCourseSessions();
    const { weekSet: remindedWeekKeys, dayBeforeSet: remindedDayBeforeKeys } = useSentReminders();
    const [detailStudent, setDetailStudent] = useState<Student | null>(null);
    const [enrollStudentId, setEnrollStudentId] = useState<string | undefined>();

    const openEnrollFromDetail = useCallback(() => {
        if (detailStudent) {
            setEnrollStudentId(detailStudent.id);
            setEnrollModalOpen(true);
        }
    }, [detailStudent]);

    const [deleteTarget, setDeleteTarget] = useState<EnrollmentRow | null>(null);
    const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
    // The selection "Generate Docs" was opened for (kept while the dialog is open)
    const [docsFor, setDocsFor] = useState<EnrollmentRow[] | null>(null);
    const [confirmMoveTarget, setConfirmMoveTarget] = useState<{ enrollmentId: string; oldStatus: string; newStatus: EnrollmentStatus } | null>(null);
    const [bulkConfirmMoveTarget, setBulkConfirmMoveTarget] = useState<{ newStatus: EnrollmentStatus; confirmedCount: number; totalCount: number } | null>(null);
    const [confirmDateTarget, setConfirmDateTarget] = useState<{ ids: string[]; bulk: boolean; people: EnrollmentRow[] } | null>(null);
    const [confirmDate, setConfirmDate] = useState(todayISO());
    const [carrySchedule, setCarrySchedule] = useState(true);
    const [confirmingDate, setConfirmingDate] = useState(false);
    const [editNoteTarget, setEditNoteTarget] = useState<{ id: string; note: string } | null>(null);
    const [editNoteText, setEditNoteText] = useState('');
    const [sessionManagerTarget, setSessionManagerTarget] = useState<{ courseId: string; courseName: string; date: string; maxCapacity?: number | null } | null>(null);
    const [editCompletedTarget, setEditCompletedTarget] = useState<EnrollmentRow | null>(null);
    const [editCompletedDateVal, setEditCompletedDateVal] = useState(todayISO());
    const [savingCompletedDate, setSavingCompletedDate] = useState(false);
    const [changeVariantTarget, setChangeVariantTarget] = useState<EnrollmentRow | null>(null);
    const [changeVariantVal, setChangeVariantVal] = useState('');
    const [savingVariant, setSavingVariant] = useState(false);
    const [groupCompletedByDate, setGroupCompletedByDate] = usePersistentState<boolean>('board.groupCompletedByDate', false, {
        storage: 'local',
        validate: (v): v is boolean => typeof v === 'boolean',
    });
    const [activeId, setActiveId] = useState<string | null>(null);
    /** Everyone who travels with the dragged card (it alone, or the whole selection) */
    const [carriedIds, setCarriedIds] = useState<ReadonlySet<string> | null>(null);
    /** The last people dropped on a new column, lit up when they arrive there */
    const [landed, setLanded] = useState<{ ids: ReadonlySet<string>; status: EnrollmentStatus } | null>(null);
    const columnRefs = useRef<Record<string, HTMLDivElement | null>>({});

    // Student Flags
    const [flagModalTarget, setFlagModalTarget] = useState<{ studentId: string; studentName: string; initialCourseId?: string } | null>(null);

    // Email opt-outs (shared cache with Outcomes & Settings)
    const { data: optOuts = [] } = useQuery({
        queryKey: ['email_opt_outs'],
        queryFn: listEmailOptOutsSafe,
    });
    const optedOutEmails = useMemo(
        () => new Set(optOuts.map(o => normalizeEmail(o.email))),
        [optOuts],
    );

    // Withdrawn & Rejected open in a dialog of their own
    const [showSecondary, setShowSecondary] = useState(false);
    const [collapsedColumns, setCollapsedColumns] = usePersistentState<EnrollmentStatus[]>('board.collapsedColumns', [], {
        storage: 'local',
        validate: isPipelineList,
    });
    const collapsedSet = useMemo(() => {
        // Always keep at least one pipeline column expanded
        const valid = collapsedColumns.filter(s => (PIPELINE_STATUSES as readonly EnrollmentStatus[]).includes(s));
        return new Set(valid.length >= PIPELINE_STATUSES.length ? valid.slice(0, PIPELINE_STATUSES.length - 1) : valid);
    }, [collapsedColumns]);

    const toggleCollapseColumn = useCallback((status: EnrollmentStatus) => {
        setCollapsedColumns(prev => {
            if (prev.includes(status)) return prev.filter(s => s !== status);
            // Keep at least one column open
            if (prev.length >= PIPELINE_STATUSES.length - 1) return prev;
            return [...prev, status];
        });
    }, [setCollapsedColumns]);

    const inviteFlowRef = useRef<ReturnType<typeof useInviteFlow> | null>(null);
    const enrollmentsRef = useRef<EnrollmentRow[]>([]);

    // Who lives outside Cork City (migration 115): marked on the cards, filterable, and asked
    // about before a bulk invite
    const studentAreas = useStudentAreas();
    const studentAreasRef = useRef(studentAreas);
    useEffect(() => {
        studentAreasRef.current = studentAreas;
    }, [studentAreas]);
    // Who is marked not eligible or has a hint to check (migration 116): the same marks, filters and question
    const studentEligibility = useStudentEligibility();
    const studentEligibilityRef = useRef(studentEligibility);
    useEffect(() => {
        studentEligibilityRef.current = studentEligibility;
    }, [studentEligibility]);
    const [outsideInvite, setOutsideInvite] = useState<{ ids: string[]; bulk: boolean; question: OutsideInviteQuestion } | null>(null);
    const shownOutsideInvite = useLastPresent(outsideInvite);

    const openInviteModalProxy = useCallback((ids: string[], bulk: boolean) => {
        // Only bulk invites are asked about: one card is invited knowingly
        const question = bulk
            ? outsideInviteQuestion(ids, enrollmentsRef.current, studentAreasRef.current, studentEligibilityRef.current)
            : null;
        if (question) {
            setOutsideInvite({ ids, bulk, question });
            return;
        }
        inviteFlowRef.current?.openInviteModal(ids, bulk);
    }, []);

    /** After the "outside Cork City" question: invite everyone, or everyone but them. */
    const continueOutsideInvite = useCallback((withOutside: boolean) => {
        const pending = outsideInvite;
        setOutsideInvite(null);
        if (!pending) return;
        const ids = withOutside ? pending.ids : pending.question.withoutIds;
        if (ids.length > 0) inviteFlowRef.current?.openInviteModal(ids, pending.bulk);
    }, [outsideInvite]);

    const openConfirmModal = useCallback((ids: string[], defDate: string, bulk: boolean) => {
        const people = enrollmentsRef.current.filter(e => ids.includes(e.id));
        setConfirmDateTarget({ ids, bulk, people });
        setConfirmDate(defDate);
        setCarrySchedule(true);
        const first = people[0];
        if (first?.course_id) {
            inviteFlowRef.current?.fetchCourseDates(first.course_id);
        }
    }, []);
    const openConfirmModalSingle = useCallback((id: string, defDate: string) => openConfirmModal([id], defDate, false), [openConfirmModal]);
    const openConfirmModalBulk = useCallback((ids: string[], defDate: string) => openConfirmModal(ids, defDate, true), [openConfirmModal]);

    const enrollmentsHook = useEnrollments({
        showToast,
        openInviteModal: openInviteModalProxy,
        openConfirmModal: openConfirmModalSingle,
        sessions: courseSessions,
    });

    const bulkActions = useBulkActions({
        enrollments: enrollmentsHook.enrollments,
        setEnrollments: enrollmentsHook.setEnrollments,
        showToast,
        openInviteModal: openInviteModalProxy,
        openConfirmModal: openConfirmModalBulk,
        sessions: courseSessions,
    });

    const inviteFlow = useInviteFlow({
        enrollments: enrollmentsHook.enrollments,
        setEnrollments: enrollmentsHook.setEnrollments,
        clearSelection: bulkActions.clearSelection,
        showToast
    });

    useEffect(() => {
        inviteFlowRef.current = inviteFlow;
    }, [inviteFlow]);

    const studentFlagsHook = useStudentFlags(showToast);

    const enrollments = enrollmentsHook.enrollments;
    // The hook returns a new object on every render, but these callbacks are stable: depend on them,
    // not on the object, or every card and column re-renders whenever the board does
    const { updateNote, updateStatus, updateCompletedDate, updateVariant } = enrollmentsHook;

    useEffect(() => {
        enrollmentsRef.current = enrollments;
    }, [enrollments]);

    const {
        selectedCourse,
        setSelectedCourse,
        selectedVariant,
        setSelectedVariant,
        selectedCourseDate,
        setSelectedCourseDate,
        searchQuery,
        setSearchQuery,
        inviteFilter,
        setInviteFilter,
        dateFrom,
        setDateFrom,
        dateTo,
        setDateTo,
        courseDateFrom,
        setCourseDateFrom,
        courseDateTo,
        setCourseDateTo,
        priorityOnly,
        setPriorityOnly,
        flagFilter,
        setFlagFilter,
        pendingApprovalOnly,
        setPendingApprovalOnly,
        hasNoteOnly,
        setHasNoteOnly,
        emailFilter,
        setEmailFilter,
        areaFilter,
        setAreaFilter,
        sortOrder,
        setSortOrder,
        shownFilters,
        filtersPending,
        availableCourseDates,
        courseDatesTotal,
        courseActiveCounts,
        courseActivePeopleCounts,
        uniqueCourses,
        uniqueVariants,
        selectedCourseMaxCapacity,
        confirmedCohortCapacity,
        attributeCounts,
        inviteCounts,
        filteredEnrollments,
        byStatus,
        secondaryCount,
        totalPipelineCount,
        onlySecondaryMatches,
        hasActiveFilters,
        resetFilters,
        handleToggleInviteFilter,
        handleTogglePriorityFilter,
    } = useBoardFilters({
        enrollments,
        flagsByStudentId: studentFlagsHook.flagsByStudentId,
        optedOutEmails,
        areasByStudentId: studentAreas,
        eligibilityByStudentId: studentEligibility,
        initialCourseFilter,
        initialCourseDate,
        initialInviteFilter,
        initialStatus,
        navKey,
    });

    // The selection never holds a card the filters hide (or one that is gone): the bulk bar acts on
    // what is selected, so it must be what the user can see
    const keepSelectedOnly = bulkActions.keepOnly;
    useEffect(() => {
        keepSelectedOnly(new Set(filteredEnrollments.map(e => e.id)));
    }, [filteredEnrollments, keepSelectedOnly]);

    const { positions: queuePositions, details: queueDetails } = useMemo(() => computeQueuePositions(enrollments), [enrollments]);

    const completedCoursesByStudentId = useMemo(() => {
        const map = new Map<string, Array<{id: string, name: string}>>();
        enrollments.forEach(e => {
            if (e.status === 'completed' && e.courses?.name) {
                const studentId = e.student_id;
                const courses = map.get(studentId) || [];
                if (!courses.some(c => c.id === e.course_id)) {
                    courses.push({ id: e.course_id, name: e.courses.name });
                }
                map.set(studentId, courses);
            }
        });
        return map;
    }, [enrollments]);

    const openSecondary = useCallback(() => setShowSecondary(true), []);

    // Handlers
    const openEditNote = useCallback((enrollment: EnrollmentRow) => {
        setEditNoteTarget({ id: enrollment.id, note: enrollment.notes || '' });
        setEditNoteText(enrollment.notes || '');
    }, []);

    const handleUpdateNote = updateNote;

    const handleShowDetail = useCallback((enrollment: EnrollmentRow) => {
        if (enrollment.students) {
            if (onOpenStudentDetail) {
                onOpenStudentDetail(enrollment.students.id);
            } else {
                setDetailStudent(enrollment.students);
            }
        }
    }, [onOpenStudentDetail]);

    const handleStudentDetailNavigate: NavigateFn = useCallback((tab: string, state?: NavState) => {
        if (tab === 'enrollments' && state?.courseId) {
            setSelectedCourse(state.courseId);
            setSelectedVariant('all');
            setSelectedCourseDate(state.courseDate || 'all');
            setDetailStudent(null);
            return;
        }
        onNavigate?.(tab, state);
    }, [setSelectedCourse, setSelectedVariant, setSelectedCourseDate, onNavigate]);

    const openFlagModal = useCallback((enrollment: EnrollmentRow) => {
        const name = fullName(enrollment.students);
        setFlagModalTarget({ studentId: enrollment.student_id, studentName: name, initialCourseId: enrollment.course_id });
    }, []);

    const confirmSourceDate = useMemo(() => {
        if (!confirmDateTarget) return null;
        const people = confirmDateTarget.people;
        if (people.length === 0 || !people.every(e => e.status === 'confirmed')) return null;
        const dates = [...new Set(people.map(e => e.confirmed_date?.slice(0, 10)).filter((d): d is string => !!d))];
        return dates.length === 1 ? dates[0] : null;
    }, [confirmDateTarget]);

    const canCarryConfirmSchedule = useMemo(() => {
        if (!confirmDateTarget || !confirmSourceDate || !confirmDate) return false;
        const cleanNew = confirmDate.slice(0, 10);
        if (cleanNew === confirmSourceDate) return false;
        const courseId = confirmDateTarget.people[0]?.course_id;
        if (!courseId) return false;
        const sourceSession = courseSessions.get(courseDateKey(courseId, confirmSourceDate));
        const targetSession = courseSessions.get(courseDateKey(courseId, cleanNew));
        return sessionHasSchedule(sourceSession) && !sessionHasSchedule(targetSession);
    }, [confirmDateTarget, confirmSourceDate, confirmDate, courseSessions]);

    async function handleConfirmWithDate() {
        if (!confirmDateTarget || !confirmDate || confirmingDate) return;
        setConfirmingDate(true);
        try {
            const targetPeople = confirmDateTarget.people;
            const isReschedule = targetPeople.length > 0 && targetPeople.every(e => e.status === 'confirmed');
            const first = targetPeople[0] ?? enrollments.find(e => e.id === confirmDateTarget.ids[0]);
            const cleanNew = confirmDate.slice(0, 10);

            if (first?.course_id) {
                if (isReschedule && canCarryConfirmSchedule && carrySchedule && confirmSourceDate) {
                    // Carry over schedule via migration 106 RPC with client fallback
                    const { error: rpcErr } = await supabase.rpc('reschedule_cohort_session', {
                        p_course_id: first.course_id,
                        p_from_date: confirmSourceDate,
                        p_to_date: cleanNew,
                    });
                    if (rpcErr) {
                        const sourceSession = courseSessions.get(courseDateKey(first.course_id, confirmSourceDate));
                        if (sourceSession) {
                            const carried = { ...sourceSession, date: cleanNew, days: null };
                            await supabase.from('invite_dates').upsert(
                                sessionToRow(first.course_id, carried),
                                { onConflict: 'course_id,invite_date' },
                            );
                        }
                    }
                    queryClient.invalidateQueries({ queryKey: COURSE_SESSIONS_QUERY_KEY });
                } else {
                    // Remember the date for this course (non-critical — don't block confirmation on failure)
                    const { error } = await supabase.from('invite_dates').upsert(
                        { course_id: first.course_id, invite_date: cleanNew },
                        { onConflict: 'course_id,invite_date' }
                    );
                    if (error) console.warn('Failed to save course date:', error.message);
                }
            }

            if (confirmDateTarget.bulk) {
                await bulkActions.bulkUpdateStatus('confirmed', cleanNew);
            } else {
                await enrollmentsHook.updateStatus(confirmDateTarget.ids[0], 'confirmed', cleanNew);
            }
            const oldDateSnap = confirmSourceDate;
            setConfirmDateTarget(null);

            if (isReschedule && oldDateSnap && oldDateSnap !== cleanNew) {
                showToast(`Rescheduled ${targetPeople.length === 1 ? (fullName(targetPeople[0].students) || '1 student') : `${targetPeople.length} students`} to ${formatDayDateShort(cleanNew)}`, 'success', {
                    duration: 9000,
                    action: {
                        label: 'Email reschedule notice',
                        kind: 'default',
                        onClick: () => { void sendRescheduleNoticeEmail(targetPeople, oldDateSnap, cleanNew, showToast); },
                    },
                });
            }
        } finally {
            setConfirmingDate(false);
        }
    }

    const openEditCompletedDate = useCallback((enrollment: EnrollmentRow) => {
        setEditCompletedTarget(enrollment);
        setEditCompletedDateVal((enrollment.completed_date || enrollment.confirmed_date || todayISO()).slice(0, 10));
    }, []);

    const handleSaveCompletedDate = async () => {
        if (!editCompletedTarget || !editCompletedDateVal || savingCompletedDate) return;
        setSavingCompletedDate(true);
        try {
            const ok = await updateCompletedDate(editCompletedTarget.id, editCompletedDateVal.slice(0, 10));
            if (ok) setEditCompletedTarget(null);
        } finally {
            setSavingCompletedDate(false);
        }
    };

    const openChangeVariant = useCallback((enrollment: EnrollmentRow) => {
        setChangeVariantTarget(enrollment);
        setChangeVariantVal(cleanVariant(enrollment.courses?.name || '', enrollment.course_variant));
    }, []);

    const changeVariantSuggestions = useMemo(() => {
        if (!changeVariantTarget?.course_id) return [];
        const courseName = changeVariantTarget.courses?.name || '';
        const seen = new Map<string, string>();
        for (const e of enrollments) {
            if (e.course_id !== changeVariantTarget.course_id) continue;
            const v = cleanVariant(courseName, e.course_variant);
            if (v && !seen.has(v.toLowerCase())) seen.set(v.toLowerCase(), v);
        }
        return Array.from(seen.values()).sort((a, b) => a.localeCompare(b));
    }, [changeVariantTarget, enrollments]);

    const handleSaveVariant = async () => {
        if (!changeVariantTarget || savingVariant) return;
        setSavingVariant(true);
        try {
            const cleaned = changeVariantVal.trim() || null;
            const ok = await updateVariant(changeVariantTarget.id, cleaned);
            if (ok) setChangeVariantTarget(null);
        } finally {
            setSavingVariant(false);
        }
    };

    const handleCopyCardWhatsApp = useCallback(async (enrollment: EnrollmentRow) => {
        const courseLabel = getCoursePill(enrollment);
        const sess = sessionForEnrollment(enrollment, courseSessions);
        try {
            if (enrollment.status === 'invited') {
                const dates = enrollment.invited_dates?.length
                    ? enrollment.invited_dates.map(d => d.slice(0, 10))
                    : enrollment.invited_date
                        ? [enrollment.invited_date.slice(0, 10)]
                        : [];
                let confirmLink: string | null = null;
                if (enrollment.course_id && dates.length > 0) {
                    const { data: token } = dates.length > 1
                        ? await supabase.rpc('create_confirmation_token_multi', { p_course_id: enrollment.course_id, p_course_dates: dates })
                        : await supabase.rpc('create_confirmation_token', { p_course_id: enrollment.course_id, p_course_date: dates[0] });
                    if (token) confirmLink = `${window.location.origin}/c/${token}`;
                }
                const msg = formatWhatsAppInviteMessage({
                    courseName: courseLabel,
                    dates,
                    sessions: sess ? [sess] : null,
                    responseDays: enrollment.response_days,
                    confirmLink,
                    isFollowUp: true,
                });
                await navigator.clipboard.writeText(msg);
                showToast('WhatsApp/SMS invitation message copied!', 'success');
            } else {
                const msg = formatWhatsAppReminderMessage({
                    courseName: courseLabel,
                    date: enrollment.confirmed_date || enrollment.invited_date,
                    session: sess,
                });
                await navigator.clipboard.writeText(msg);
                showToast('WhatsApp/SMS reminder message copied!', 'success');
            }
        } catch {
            showToast('Could not copy WhatsApp message', 'error');
        }
    }, [courseSessions]);

    const handleEditSession = useCallback((courseId: string, courseName: string, date: string, maxCapacity?: number | null) => {
        setSessionManagerTarget({ courseId, courseName, date, maxCapacity });
    }, []);

    const handleCohortRemind = useCallback((items: EnrollmentRow[]) => {
        void inviteFlowRef.current?.handleSendReminder(items.map(e => e.id));
    }, []);

    const handleCohortFollowUp = useCallback((items: EnrollmentRow[]) => {
        void inviteFlowRef.current?.handleSendFollowUp(items.map(e => e.id));
    }, []);

    const {
        selectedIds,
        busy: bulkBusy,
        clearSelection,
        bulkCompleteIds,
        bulkUpdateStatus: bulkUpdateStatusAction,
        bulkSetPriority,
        bulkAddNote,
        handleCopySelectedEmails,
        handleCopySelectedPhones,
        handleExportRosterXlsx,
        toggleSelect,
        deselect,
    } = bulkActions;

    const handleCohortComplete = useCallback((items: EnrollmentRow[]) => {
        bulkCompleteIds(items.map(e => e.id));
    }, [bulkCompleteIds]);

    const handleCohortCopyLink = useCallback((courseId: string, date: string) => {
        void inviteFlowRef.current?.handleCopyCohortConfirmLink(courseId, [date]);
    }, []);

    const handleCohortAddTodo = useCallback((courseId: string, courseName: string, date: string) => {
        onQuickTodo?.({
            title: `${courseName} (${formatDayDateShort(date)})`,
            courseId,
            courseDate: date,
        });
    }, [onQuickTodo]);

    const handleCohortOpenDocuments = useCallback((courseId: string, date: string, status: 'confirmed' | 'completed') => {
        onNavigate?.('documents', { courseId, courseDate: date, status, docTab: 'generate' });
    }, [onNavigate]);

    const handleToggleGroupCompleted = useCallback(() => {
        setGroupCompletedByDate(prev => !prev);
    }, [setGroupCompletedByDate]);

    async function handleSaveNote() {
        if (!editNoteTarget) return;
        // Keep the editor (and the typed text) open if the save fails
        if (await enrollmentsHook.updateNote(editNoteTarget.id, editNoteText.trim())) setEditNoteTarget(null);
    }

    async function handleDeleteEnrollment() {
        if (!deleteTarget) return;
        const { id } = deleteTarget;
        setDeleteTarget(null);
        if (await enrollmentsHook.deleteEnrollment(id)) {
            // Drop it from the selection if it was selected (toggleSelect would *add* unselected ids)
            deselect(id);
        }
    }

    // The flag dialog is mounted per opening (fresh form) and kept while it animates out
    const flagMount = useDialogMount(!!flagModalTarget);
    const flagTarget = useLastPresent(flagModalTarget);
    // The others keep what they showed while they animate out
    const enrollModalMount = useDialogMount(enrollModalOpen);
    const docsMount = useDialogMount(docsFor !== null);
    const shownDocsFor = useLastPresent(docsFor);
    const secondaryPanelMount = useDialogMount(showSecondary);
    const sessionManagerMount = useDialogMount(!!sessionManagerTarget);
    const shownSessionManager = useLastPresent(sessionManagerTarget);
    const shownDetail = useLastPresent(detailStudent);
    const shownMove = useLastPresent(confirmMoveTarget);
    const shownBulkMove = useLastPresent(bulkConfirmMoveTarget);

    // Escape clears the bulk selection when nothing else is open
    const hasSelection = selectedIds.size > 0;
    useEffect(() => {
        if (!hasSelection) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key !== 'Escape' || e.defaultPrevented || isAnyModalOpen()) return;
            const tag = (e.target as HTMLElement | null)?.tagName;
            if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
            clearSelection();
        };
        document.addEventListener('keydown', onKeyDown);
        return () => document.removeEventListener('keydown', onKeyDown);
    }, [hasSelection, clearSelection]);

    // Ctrl/Cmd+Z triggers the active 7-second board status Undo when no modal or input is focused
    useEffect(() => {
        const onUndoKey = (e: KeyboardEvent) => {
            if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'z') return;
            if (e.defaultPrevented || isAnyModalOpen()) return;
            const target = e.target as HTMLElement | null;
            if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) {
                return;
            }
            if (triggerBoardUndo()) {
                e.preventDefault();
            }
        };
        document.addEventListener('keydown', onUndoKey);
        return () => document.removeEventListener('keydown', onUndoKey);
    }, []);

    const mouseSensor = useSensor(MouseSensor, MOUSE_SENSOR_OPTS);
    const keyboardSensor = useSensor(KeyboardSensor);
    const sensors = useSensors(mouseSensor, keyboardSensor);

    const handleBulkUpdateStatus = useCallback((newStatus: EnrollmentStatus) => {
        const selected = enrollments.filter(e => selectedIds.has(e.id));
        const confirmedCount = selected.filter(e => e.status === 'confirmed').length;

        if (confirmedCount > 0 && newStatus !== 'confirmed' && newStatus !== 'completed' && newStatus !== 'rejected') {
            setBulkConfirmMoveTarget({
                newStatus,
                confirmedCount,
                totalCount: selected.length
            });
            return;
        }

        bulkUpdateStatusAction(newStatus);
    }, [enrollments, selectedIds, bulkUpdateStatusAction]);

    const handleDragEnd = useCallback((event: DragEndEvent) => {
        const { active, over } = event;
        const enrollmentId = active.id as string;
        const oldStatus = active.data.current?.status;
        const newStatus = over?.id;
        const moves = Boolean(oldStatus && isEnrollmentStatus(newStatus) && oldStatus !== newStatus);

        // At once, so the preview lets go with the mouse button
        setActiveId(null);
        setLanded(moves && carriedIds ? { ids: carriedIds, status: newStatus as EnrollmentStatus } : null);

        startTransition(() => {
            // Together with the move, so the cards don't light up in the old column first
            setCarriedIds(null);

            if (oldStatus && isEnrollmentStatus(newStatus) && oldStatus !== newStatus) {
                // A selected card carries the whole selection with it, like the bulk bar's buttons
                if (selectedIds.size > 1 && selectedIds.has(enrollmentId)) {
                    handleBulkUpdateStatus(newStatus);
                    return;
                }

                // Moving from confirmed to anything other than completed requires confirmation
                if (oldStatus === 'confirmed' && newStatus !== 'completed') {
                    setConfirmMoveTarget({ enrollmentId, oldStatus, newStatus });
                    return;
                }

                // Opens the invite / confirm dialog where a date is needed; every move offers Undo
                updateStatus(enrollmentId, newStatus);
            }
        });
    }, [updateStatus, selectedIds, carriedIds, handleBulkUpdateStatus]);

    const handleConfirmMove = useCallback(() => {
        if (!confirmMoveTarget) return;
        const { enrollmentId, newStatus } = confirmMoveTarget;
        setConfirmMoveTarget(null);
        updateStatus(enrollmentId, newStatus);
    }, [confirmMoveTarget, updateStatus]);

    const handleCardMoveStatus = useCallback((enrollmentId: string, oldStatus: string, newStatus: EnrollmentStatus) => {
        if (oldStatus === newStatus) {
            // Re-invite / change invite date
            if (newStatus === 'invited') openInviteModalProxy([enrollmentId], false);
            // Reschedule confirmed student to a new course date
            if (newStatus === 'confirmed') {
                const current = enrollmentsRef.current.find(e => e.id === enrollmentId);
                openConfirmModalSingle(enrollmentId, current?.confirmed_date || current?.invited_date || todayISO());
            }
            return;
        }
        if (oldStatus === 'confirmed' && newStatus !== 'completed') {
            setConfirmMoveTarget({ enrollmentId, oldStatus, newStatus });
            return;
        }
        // The same path as a drag: the confirm dialog starts from the date the person was invited
        // for (not today), the invite dialog opens for 'invited'
        updateStatus(enrollmentId, newStatus);
    }, [updateStatus, openInviteModalProxy, openConfirmModalSingle]);

    const [activeMobileColumn, setActiveMobileColumn] = useState<string>('requested');

    const handleConfirmBulkMove = useCallback(() => {
        if (!bulkConfirmMoveTarget) return;
        const { newStatus } = bulkConfirmMoveTarget;
        setBulkConfirmMoveTarget(null);
        bulkUpdateStatusAction(newStatus);
    }, [bulkConfirmMoveTarget, bulkUpdateStatusAction]);

    const handleDragStart = useCallback((event: DragStartEvent) => {
        const id = event.active.id as string;
        setActiveId(id);
        setCarriedIds(selectedIds.has(id) ? new Set(selectedIds) : new Set([id]));
        setLanded(null);
    }, [selectedIds]);

    const handleDragCancel = useCallback(() => {
        setActiveId(null);
        setCarriedIds(null);
    }, []);

    // Inviting and confirming ask for a date first, so the people can arrive long after the drop
    useEffect(() => {
        if (!landed || enrollments.some(e => landed.ids.has(e.id) && e.status !== landed.status)) return;
        const timer = setTimeout(() => setLanded(null), 1200);
        return () => clearTimeout(timer);
    }, [landed, enrollments]);

    const bulkActionBar = useMemo(() => {
        if (selectedIds.size === 0) return null;
        const selectedEnrollments = enrollments.filter(e => selectedIds.has(e.id));
        const firstCourseId = selectedEnrollments[0]?.course_id;
        const singleCourse = Boolean(firstCourseId && selectedEnrollments.every(e => e.course_id === firstCourseId));
        const sharedDate = singleCourse
            ? (selectedEnrollments[0]?.confirmed_date || selectedEnrollments[0]?.invited_date || '').slice(0, 10) || undefined
            : undefined;
        return (
            <BulkActionBar
                selectedCount={selectedIds.size}
                selectedEnrollments={selectedEnrollments}
                busy={bulkBusy}
                reminding={inviteFlow.reminding}
                followingUp={inviteFlow.followingUp}
                handleCopySelectedEmails={() => handleCopySelectedEmails(filteredEnrollments)}
                handleCopySelectedPhones={() => handleCopySelectedPhones(filteredEnrollments)}
                bulkUpdateStatus={handleBulkUpdateStatus}
                bulkSetPriority={bulkSetPriority}
                bulkAddNote={bulkAddNote}
                handleExportRoster={() => void handleExportRosterXlsx(selectedEnrollments)}
                onAddTodo={onQuickTodo ? () => {
                    const courseName = selectedEnrollments[0]?.courses?.name;
                    onQuickTodo({
                        title: singleCourse && courseName
                            ? `${courseName}${sharedDate ? ` (${formatDayDateShort(sharedDate)})` : ''} — ${selectedEnrollments.length} student${selectedEnrollments.length === 1 ? '' : 's'}`
                            : undefined,
                        courseId: singleCourse ? firstCourseId : undefined,
                        courseDate: sharedDate,
                        student: selectedEnrollments.length === 1 && selectedEnrollments[0].students
                            ? {
                                id: selectedEnrollments[0].student_id,
                                first_name: selectedEnrollments[0].students.first_name || '',
                                last_name: selectedEnrollments[0].students.last_name || '',
                            }
                            : undefined,
                    });
                } : undefined}
                handleGenerateDocuments={() => setDocsFor(selectedEnrollments)}
                sendReminder={() => inviteFlowRef.current?.handleSendReminder(Array.from(selectedIds))}
                sendFollowUp={() => inviteFlowRef.current?.handleSendFollowUp(Array.from(selectedIds))}
                setBulkDeleteOpen={setBulkDeleteOpen}
                clearSelection={clearSelection}
                toggleSelect={toggleSelect}
            />
        );
    }, [
        selectedIds,
        bulkBusy,
        enrollments,
        filteredEnrollments,
        inviteFlow.reminding,
        inviteFlow.followingUp,
        handleCopySelectedEmails,
        handleCopySelectedPhones,
        handleBulkUpdateStatus,
        bulkSetPriority,
        bulkAddNote,
        handleExportRosterXlsx,
        onQuickTodo,
        clearSelection,
        toggleSelect,
    ]);

    const activeEnrollment = activeId ? enrollments.find(e => e.id === activeId) : undefined;
    const boardContainerRef = useRef<HTMLDivElement | null>(null);
    // Where in a column a card is dropped makes no difference, so the lists stay still during a
    // drag; only the board itself scrolls sideways when its columns don't fit
    const autoScroll = useMemo(() => ({
        canScroll: (element: Element) => element === boardContainerRef.current,
        threshold: { x: 0.15, y: 0 },
    }), []);
    // Pressing on a card's text starts a text selection, and the browser then scrolls the card's own
    // list while the card is dragged past its edge. A double click still selects a word to copy.
    useEffect(() => {
        let presses = 0;
        const onDown = (e: MouseEvent) => { presses = e.detail; };
        const onUp = () => { presses = 0; };
        const onSelectStart = (e: Event) => {
            const element = e.target instanceof Element ? e.target : (e.target as Node | null)?.parentElement;
            if (presses === 1 && element?.closest('.enrollment-card') && !element.closest('input, textarea, .select-text')) {
                e.preventDefault();
            }
        };
        document.addEventListener('mousedown', onDown, true);
        document.addEventListener('mouseup', onUp, true);
        document.addEventListener('selectstart', onSelectStart);
        return () => {
            document.removeEventListener('mousedown', onDown, true);
            document.removeEventListener('mouseup', onUp, true);
            document.removeEventListener('selectstart', onSelectStart);
        };
    }, []);
    // The columns are there only while something matches: listeners on them follow that
    const hasCards = filteredEnrollments.length > 0;
    // The first load: nothing is known yet, which is not "No enrollments found"
    const firstLoad = enrollments.length === 0 && !enrollmentsHook.complete;

    // Synchronize activeMobileColumn with currently scrolled column on mobile & tablet (< xl)
    useEffect(() => {
        const container = boardContainerRef.current;
        if (!container || !hasCards) return;

        let timer: ReturnType<typeof setTimeout> | null = null;
        const handleScroll = () => {
            if (window.innerWidth >= 1280) return;
            if (timer) clearTimeout(timer);
            timer = setTimeout(() => {
                const scrollLeft = container.scrollLeft;
                const width = container.clientWidth;
                let bestStatus: string = PIPELINE_STATUSES[0];
                let minDiff = Infinity;
                PIPELINE_STATUSES.forEach(st => {
                    const el = columnRefs.current[st];
                    if (el) {
                        const elCenter = el.offsetLeft + el.offsetWidth / 2;
                        const viewCenter = scrollLeft + width / 2;
                        const diff = Math.abs(elCenter - viewCenter);
                        if (diff < minDiff) {
                            minDiff = diff;
                            bestStatus = st;
                        }
                    }
                });
                setActiveMobileColumn(bestStatus);
            }, 60);
        };

        container.addEventListener('scroll', handleScroll, { passive: true });
        return () => {
            container.removeEventListener('scroll', handleScroll);
            if (timer) clearTimeout(timer);
        };
    }, [hasCards]);

    // п.9: scroll-to-column handler
    const handleStatusBadgeClick = useCallback((status: string) => {
        setActiveMobileColumn(status);
        const el = columnRefs.current[status];
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
    }, []);

    const [pointedColumn, setPointedColumn] = useState<EnrollmentStatus | null>(null);

    // Dashboard status links: show that status — its column, or the opened "Withdrawn & Rejected" section
    useEffect(() => {
        if (!initialStatus) return;
        if ((SECONDARY_STATUSES as readonly EnrollmentStatus[]).includes(initialStatus)) {
            setShowSecondary(true);
            return;
        }
        // Expand the target column if it was collapsed
        setCollapsedColumns(prev => prev.includes(initialStatus) ? prev.filter(s => s !== initialStatus) : prev);
        handleStatusBadgeClick(initialStatus);
        // On a wide screen every column is already in view: outline the one that was asked for
        setPointedColumn(initialStatus);
        const timer = setTimeout(() => setPointedColumn(null), 1800);
        return () => clearTimeout(timer);
    }, [initialStatus, navKey, handleStatusBadgeClick, setCollapsedColumns]);

    const handleSetEnrollModalOpen = useCallback((open: boolean) => {
        if (open) setEnrollStudentId(undefined);
        setEnrollModalOpen(open);
    }, []);

    const expandedCount = PIPELINE_STATUSES.length - collapsedSet.size;

    return (
        <div className="flex-1 min-h-0 flex flex-col gap-2 md:gap-4 overflow-hidden">
            <FilterBar
                enrollments={enrollments}
                enrollmentCount={enrollments.length}
                countLoading={!enrollmentsHook.complete}
                filteredCount={filteredEnrollments.length}
                searchQuery={searchQuery}
                setSearchQuery={setSearchQuery}
                setEnrollModalOpen={handleSetEnrollModalOpen}
                selectedCourse={selectedCourse}
                setSelectedCourse={setSelectedCourse}
                uniqueCourses={uniqueCourses}
                courseActiveCounts={courseActiveCounts}
                courseActivePeopleCounts={courseActivePeopleCounts}
                selectedVariant={selectedVariant}
                setSelectedVariant={setSelectedVariant}
                uniqueVariants={uniqueVariants}
                selectedCourseDate={selectedCourseDate}
                setSelectedCourseDate={setSelectedCourseDate}
                availableCourseDates={availableCourseDates}
                courseDatesTotal={courseDatesTotal}
                dateFrom={dateFrom}
                setDateFrom={setDateFrom}
                dateTo={dateTo}
                setDateTo={setDateTo}
                courseDateFrom={courseDateFrom}
                setCourseDateFrom={setCourseDateFrom}
                courseDateTo={courseDateTo}
                setCourseDateTo={setCourseDateTo}
                sortOrder={sortOrder}
                setSortOrder={setSortOrder}
                inviteFilter={inviteFilter}
                setInviteFilter={setInviteFilter}
                inviteCounts={inviteCounts}
                priorityOnly={priorityOnly}
                setPriorityOnly={setPriorityOnly}
                flagFilter={flagFilter}
                setFlagFilter={setFlagFilter}
                pendingApprovalOnly={pendingApprovalOnly}
                setPendingApprovalOnly={setPendingApprovalOnly}
                hasNoteOnly={hasNoteOnly}
                setHasNoteOnly={setHasNoteOnly}
                emailFilter={emailFilter}
                setEmailFilter={setEmailFilter}
                areaFilter={areaFilter}
                setAreaFilter={setAreaFilter}
                attributeCounts={attributeCounts}
                secondaryCount={secondaryCount}
                onOpenSecondary={openSecondary}
            />

            {/* Mobile & Tablet (< xl): the four columns as tabs, all in view */}
            {hasCards && (
                <div className="xl:hidden shrink-0 flex items-stretch gap-1.5">
                    <div role="group" aria-label="Go to a column" className="flex-1 min-w-0 grid grid-cols-4 gap-1 p-1 rounded-2xl bg-surface border border-border-subtle">
                        {PIPELINE_STATUSES.map(s => {
                            const c = STATUS_CONFIG[s];
                            const isActive = activeMobileColumn === s;
                            return (
                                <button
                                    key={s}
                                    type="button"
                                    aria-pressed={isActive}
                                    onClick={() => handleStatusBadgeClick(s)}
                                    className={`min-w-0 flex flex-col items-center justify-center gap-0.5 h-11 px-0.5 rounded-xl transition-colors ${
                                        isActive ? c.pillBg : 'border border-transparent text-muted hover:text-primary hover:bg-surface-elevated'
                                    }`}
                                >
                                    <span className="text-sm leading-none font-bold tabular-nums">{(byStatus[s]?.length || 0).toLocaleString('en-IE')}</span>
                                    <span className="text-[11px] leading-none font-medium truncate max-w-full">{c.label}</span>
                                </button>
                            );
                        })}
                    </div>
                    {secondaryCount > 0 && (
                        <button
                            type="button"
                            onClick={openSecondary}
                            aria-label={`Withdrawn & Rejected (${secondaryCount})`}
                            title="Withdrawn & Rejected"
                            className="md:hidden shrink-0 w-13 flex flex-col items-center justify-center gap-1 rounded-2xl border bg-surface border-border-subtle text-muted"
                        >
                            <Archive size={14} />
                            <span className="text-[11px] leading-none font-bold tabular-nums">{secondaryCount}</span>
                        </button>
                    )}
                </div>
            )}

            {/* Post-invite quick re-copy banner (does not re-mutate invited_at) */}
            {inviteFlow.lastInviteEmail && (
                <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 rounded-xl bg-info/10 border border-info/25 text-xs">
                    <div className="flex items-center gap-2 min-w-0 text-primary">
                        <Mail size={14} className="text-status-invited shrink-0" />
                        <span className="truncate">
                            Last invite draft ready: <strong>{inviteFlow.lastInviteEmail.courseName}</strong> ({inviteFlow.lastInviteEmail.emails.filter(Boolean).length} recipients)
                        </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                        <button
                            type="button"
                            onClick={() => void inviteFlow.reopenLastInviteEmail()}
                            className="px-2.5 py-1 rounded-lg bg-brand-500 hover:bg-brand-600 text-white font-semibold transition-colors cursor-pointer"
                        >
                            Re-copy HTML &amp; open draft
                        </button>
                        <button
                            type="button"
                            onClick={inviteFlow.dismissLastInviteEmail}
                            aria-label="Dismiss last invite email banner"
                            className="p-1 rounded-lg text-muted hover:text-primary hover:bg-surface transition-colors cursor-pointer"
                        >
                            <X size={13} />
                        </button>
                    </div>
                </div>
            )}

            {/* When matches exist ONLY in Withdrawn & Rejected, point the user right there instead of showing 4 silent empty columns */}
            {onlySecondaryMatches && (
                <div className="shrink-0 flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-2xl bg-brand-500/10 border border-brand-500/25 text-sm">
                    <div className="flex items-center gap-2.5 min-w-0">
                        <Archive size={18} className="text-brand-600 dark:text-brand-400 shrink-0" />
                        <p className="text-primary font-medium">
                            No active pipeline matches — <strong className="font-bold">{secondaryCount}</strong> {secondaryCount === 1 ? 'enrollment matches' : 'enrollments match'} in Withdrawn &amp; Rejected.
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={openSecondary}
                        className="px-3.5 py-1.5 rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-xs font-semibold transition-colors shadow-xs cursor-pointer shrink-0"
                    >
                        Open Withdrawn &amp; Rejected
                    </button>
                </div>
            )}

            {firstLoad ? (
                <BoardSkeleton />
            ) : !hasCards ? (
                <div className="flex-1 flex flex-col items-center justify-center text-center py-12 px-4">
                    <div className="w-16 h-16 bg-surface-elevated border border-border-subtle rounded-full flex items-center justify-center mx-auto mb-4 shadow-xs">
                        <GraduationCap size={28} className="text-muted" />
                    </div>
                    <p className="text-lg font-semibold text-primary">No enrollments found</p>
                    <p className="text-sm text-muted mt-1">Try adjusting your filters or add a new enrollment</p>
                    {hasActiveFilters && (
                        <button
                            onClick={resetFilters}
                            className="mt-4 px-4 py-2 text-sm font-semibold text-primary bg-surface-elevated hover:bg-surface border border-border-subtle rounded-xl transition-all active:scale-[0.98] inline-flex items-center gap-2 cursor-pointer"
                        >
                            <RotateCcw size={14} /> Reset filters
                        </button>
                    )}
                </div>
            ) : (
                <DndContext
                    sensors={sensors}
                    collisionDetection={boardCollisionDetection}
                    onDragStart={handleDragStart}
                    onDragEnd={handleDragEnd}
                    onDragCancel={handleDragCancel}
                    measuring={MEASURING_CONFIG}
                    autoScroll={autoScroll}
                >
                    <div
                        ref={boardContainerRef}
                        aria-busy={filtersPending || undefined}
                        className={`flex-1 min-h-0 flex overflow-x-auto overflow-y-hidden xl:overflow-hidden gap-2 md:gap-4 snap-x snap-mandatory xl:snap-none scrollbar-none pb-2 overscroll-x-contain touch-pan-x touch-pan-y transition-opacity duration-150 ${filtersPending ? 'opacity-60 delay-150' : ''}`}
                        style={{ WebkitOverflowScrolling: 'touch' }}
                    >
                        {PIPELINE_STATUSES.map(status => {
                            const isCollapsed = collapsedSet.has(status);
                            return (
                                <div
                                    key={status}
                                    ref={el => { columnRefs.current[status] = el; }}
                                    className={`relative min-h-0 flex flex-col snap-center md:snap-align-none ${
                                        isCollapsed
                                            ? 'w-[calc(100vw-2.5rem)] sm:w-[350px] md:w-[360px] shrink-0 xl:w-11'
                                            : 'w-[calc(100vw-2.5rem)] sm:w-[350px] md:w-[360px] shrink-0 xl:flex-1 xl:min-w-0 xl:w-auto xl:shrink'
                                    }`}
                                >
                                    <span
                                        aria-hidden
                                        className={`pointer-events-none absolute inset-0 z-20 rounded-2xl border-2 border-brand-500 transition-opacity duration-500 ${pointedColumn === status ? 'opacity-100' : 'opacity-0'}`}
                                    />
                                    <StatusColumn
                                        status={status}
                                        items={byStatus[status] || EMPTY_ITEMS}
                                        selectedIds={selectedIds}
                                        selectAllInList={bulkActions.selectAllInList}
                                        handleCopyEmails={bulkActions.handleCopyEmails}
                                        toggleSelect={toggleSelect}
                                        selectMany={bulkActions.selectMany}
                                        onSelectTopN={status === 'requested' ? bulkActions.replaceSelection : undefined}
                                        togglePriority={enrollmentsHook.togglePriority}
                                        openEditNote={openEditNote}
                                        onUpdateNote={handleUpdateNote}
                                        queuePositions={queuePositions}
                                        queueDetails={queueDetails}
                                        flagsByStudentId={studentFlagsHook.flagsByStudentId}
                                        areasByStudentId={studentAreas}
                                        eligibilityByStudentId={studentEligibility}
                                        completedCoursesByStudentId={completedCoursesByStudentId}
                                        onFlagClick={openFlagModal}
                                        emptyFlags={EMPTY_FLAGS}
                                        emptyCompletedCourses={EMPTY_COMPLETED_COURSES}
                                        totalCount={totalPipelineCount}
                                        onShowDetail={handleShowDetail}
                                        onMoveStatus={handleCardMoveStatus}
                                        onEditCompletedDate={status === 'completed' ? openEditCompletedDate : undefined}
                                        onChangeVariant={openChangeVariant}
                                        onCopyWhatsAppMessage={status === 'invited' || status === 'confirmed' ? handleCopyCardWhatsApp : undefined}
                                        optedOutEmails={optedOutEmails}
                                        onOpenApprovals={onOpenApprovals}
                                        sessions={courseSessions}
                                        filters={shownFilters}
                                        sortOrder={shownFilters.sortOrder}
                                        loadingOlder={status === 'completed' && !enrollmentsHook.complete}
                                        expiredCount={status === 'invited' ? inviteCounts.expired : 0}
                                        dueSoonCount={status === 'invited' ? inviteCounts.soon : 0}
                                        inviteFilter={status === 'invited' ? inviteFilter : 'all'}
                                        onToggleInviteFilter={status === 'invited' ? handleToggleInviteFilter : undefined}
                                        priorityOnly={status === 'requested' ? priorityOnly : false}
                                        onTogglePriorityFilter={status === 'requested' ? handleTogglePriorityFilter : undefined}
                                        groupCompletedByDate={status === 'completed' ? groupCompletedByDate : false}
                                        onToggleGroupCompleted={status === 'completed' ? handleToggleGroupCompleted : undefined}
                                        cohortCapacity={status === 'confirmed' ? confirmedCohortCapacity : null}
                                        suggestedTopN={status === 'requested' ? selectedCourseMaxCapacity : null}
                                        collapsed={isCollapsed}
                                        canCollapse={expandedCount > 1 || isCollapsed}
                                        onToggleCollapse={toggleCollapseColumn}
                                        hasSelection={hasSelection}
                                        carriedIds={carriedIds}
                                        landedIds={landed?.status === status ? landed.ids : null}
                                        remindedWeekKeys={status === 'confirmed' ? remindedWeekKeys : undefined}
                                        remindedDayBeforeKeys={status === 'confirmed' ? remindedDayBeforeKeys : undefined}
                                        onEditSession={status === 'invited' || status === 'confirmed' ? handleEditSession : undefined}
                                        onCohortRemind={status === 'confirmed' ? handleCohortRemind : undefined}
                                        onCohortFollowUp={status === 'invited' ? handleCohortFollowUp : undefined}
                                        onCohortComplete={status === 'confirmed' ? handleCohortComplete : undefined}
                                        onCohortCopyLink={status === 'invited' || status === 'confirmed' ? handleCohortCopyLink : undefined}
                                        onCohortAddTodo={onQuickTodo ? handleCohortAddTodo : undefined}
                                        onCohortOpenDocuments={onNavigate && (status === 'confirmed' || status === 'completed') ? handleCohortOpenDocuments : undefined}
                                    />
                                </div>
                            );
                        })}
                    </div>

                    <DragOverlay
                        dropAnimation={landed ? LAND_ANIMATION : RETURN_ANIMATION}
                        modifiers={PREVIEW_MODIFIERS}
                        style={PREVIEW_STYLE}
                    >
                        {activeEnrollment && <DragPreview enrollment={activeEnrollment} count={carriedIds?.size} />}
                    </DragOverlay>
                </DndContext>
            )}

            {bulkActionBar}

            {secondaryPanelMount.mounted && (
                <SecondaryPanel
                    key={`secondary-${secondaryPanelMount.key}`}
                    open={showSecondary}
                    onClose={() => setShowSecondary(false)}
                    byStatus={byStatus}
                    loading={!enrollmentsHook.complete}
                    optedOutEmails={optedOutEmails}
                    // Back to the queue; the toast that follows offers Undo
                    onRestore={e => updateStatus(e.id, 'requested')}
                    onDelete={setDeleteTarget}
                    onShowDetail={handleShowDetail}
                    onCopyEmails={bulkActions.handleCopyEmails}
                    onUpdateNote={handleUpdateNote}
                    onRestoreMany={items => bulkActions.bulkRestoreIds(items.map(e => e.id))}
                    onDeleteMany={items => bulkActions.bulkDeleteIds(items.map(e => e.id))}
                />
            )}

            {/* Modals go here */}
            <InviteDateModal inviteFlow={inviteFlow} optedOutEmails={optedOutEmails} />

            <ConfirmDateModal
                target={confirmDateTarget}
                date={confirmDate}
                onDateChange={setConfirmDate}
                busy={confirmingDate}
                onConfirm={handleConfirmWithDate}
                onClose={() => setConfirmDateTarget(null)}
                savedDates={inviteFlow.savedInviteDates}
                getDateStats={inviteFlow.getDateStats}
                canCarrySchedule={canCarryConfirmSchedule}
                carrySchedule={carrySchedule}
                onCarryScheduleChange={setCarrySchedule}
            />

            {enrollModalMount.mounted && (
                <Suspense fallback={null}>
                    <EnrollmentModal
                        key={`enroll-${enrollModalMount.key}`}
                        open={enrollModalOpen}
                        preselectedStudentId={enrollStudentId}
                        // "Add" on a board filtered to a course starts with that course (and language/date)
                        preselectedCourseId={!enrollStudentId && selectedCourse !== 'all' ? selectedCourse : undefined}
                        preselectedVariant={!enrollStudentId && selectedCourse !== 'all' && selectedVariant !== 'all' ? selectedVariant : undefined}
                        preselectedCourseDate={!enrollStudentId && selectedCourseDate !== 'all' ? selectedCourseDate : undefined}
                        onSave={() => {
                            // The modal itself reads the new enrollment into the cached list
                            showToast('Enrollment created', 'success');
                            if (detailStudent) setDetailStudent({ ...detailStudent });
                        }}
                        onClose={() => {
                            setEnrollModalOpen(false);
                            setEnrollStudentId(undefined);
                        }}
                    />
                </Suspense>
            )}

            {sessionManagerMount.mounted && (
                <SessionManagerModal
                    key={`session-${sessionManagerMount.key}`}
                    open={!!sessionManagerTarget}
                    courseId={shownSessionManager?.courseId ?? null}
                    courseName={shownSessionManager?.courseName ?? ''}
                    maxCapacity={shownSessionManager?.maxCapacity ?? null}
                    initialDate={shownSessionManager?.date ?? null}
                    enrollments={enrollments}
                    onClose={() => setSessionManagerTarget(null)}
                />
            )}

            <Modal
                open={!!editCompletedTarget}
                onClose={() => !savingCompletedDate && setEditCompletedTarget(null)}
                title="Edit completion date"
                subtitle={editCompletedTarget ? `${fullName(editCompletedTarget.students)} · ${getCoursePill(editCompletedTarget)}` : undefined}
                icon={Calendar}
                tone="completed"
                size="sm"
                labelId="edit-completed-date-title"
                footer={
                    <>
                        <Button variant="ghost" onClick={() => setEditCompletedTarget(null)} disabled={savingCompletedDate}>Cancel</Button>
                        <Button variant="primary" loading={savingCompletedDate} disabled={!editCompletedDateVal} onClick={() => void handleSaveCompletedDate()}>
                            Save date
                        </Button>
                    </>
                }
            >
                <div className="space-y-2">
                    <label htmlFor="board-edit-completed-date" className="block text-xs font-semibold text-muted">
                        Completion date
                    </label>
                    <DateInput
                        id="board-edit-completed-date"
                        value={editCompletedDateVal}
                        onChange={setEditCompletedDateVal}
                        className="w-full px-3.5 py-2.5 bg-surface border border-border-subtle rounded-xl text-sm text-primary"
                    />
                </div>
            </Modal>

            <Modal
                open={!!changeVariantTarget}
                onClose={() => !savingVariant && setChangeVariantTarget(null)}
                title="Change language"
                subtitle={changeVariantTarget ? `${fullName(changeVariantTarget.students)} · ${changeVariantTarget.courses?.name || 'Course'}` : undefined}
                icon={Globe}
                tone="info"
                size="sm"
                labelId="change-variant-title"
                footer={
                    <>
                        <Button variant="ghost" onClick={() => setChangeVariantTarget(null)} disabled={savingVariant}>Cancel</Button>
                        <Button variant="primary" loading={savingVariant} onClick={() => void handleSaveVariant()}>
                            Save language
                        </Button>
                    </>
                }
            >
                <div className="space-y-3">
                    {changeVariantSuggestions.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                            {changeVariantSuggestions.map(v => {
                                const active = changeVariantVal.trim().toLowerCase() === v.toLowerCase();
                                return (
                                    <button
                                        key={v}
                                        type="button"
                                        onClick={() => setChangeVariantVal(v)}
                                        className={`px-2.5 py-1 rounded-full text-xs font-semibold border transition-colors cursor-pointer ${
                                            active
                                                ? 'bg-violet-500 text-white border-violet-500'
                                                : 'bg-surface-elevated text-muted border-border-strong hover:border-violet-500 hover:text-violet-500'
                                        }`}
                                    >
                                        {v}
                                    </button>
                                );
                            })}
                        </div>
                    )}
                    <div>
                        <label htmlFor="board-change-variant" className="block text-xs font-semibold text-muted mb-1">
                            Course language / variant
                        </label>
                        <input
                            id="board-change-variant"
                            type="text"
                            value={changeVariantVal}
                            onChange={e => setChangeVariantVal(e.target.value)}
                            placeholder="e.g. English, Ukrainian"
                            className="w-full px-3.5 py-2.5 bg-surface border border-border-subtle rounded-xl text-sm text-primary focus:outline-hidden focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500"
                        />
                    </div>
                    <p className="text-xs text-muted">
                        Updates the language in place without resetting the original registration date or queue position.
                    </p>
                </div>
            </Modal>

            <ConfirmDialog
                open={!!deleteTarget}
                title="Delete Enrollment"
                message={`Remove ${deleteTarget?.students?.first_name || ''} ${deleteTarget?.students?.last_name || ''} from ${deleteTarget?.courses?.name || 'this course'}?`}
                confirmLabel="Remove"
                onConfirm={handleDeleteEnrollment}
                onCancel={() => setDeleteTarget(null)}
            />

            {docsMount.mounted && (
                <Suspense fallback={null}>
                    <GenerateDocsModal
                        key={`docs-${docsMount.key}`}
                        open={docsFor !== null}
                        selected={shownDocsFor ?? []}
                        onClose={done => {
                            setDocsFor(null);
                            if (done) bulkActions.clearSelection();
                        }}
                        onOpenStudio={onNavigate ? () => {
                            const list = docsFor ?? [];
                            const courseIds = [...new Set(list.map(e => e.course_id).filter(Boolean))];
                            const singleCourseId = courseIds.length === 1 ? courseIds[0] : undefined;
                            const dates = [...new Set(
                                list.map(e => (e.completed_date || e.confirmed_date || e.invited_date || '').slice(0, 10)).filter(Boolean),
                            )];
                            const singleDate = dates.length === 1 ? dates[0] : undefined;
                            const allCompleted = list.length > 0 && list.every(e => e.status === 'completed');
                            setDocsFor(null);
                            onNavigate('documents', {
                                courseId: singleCourseId,
                                courseDate: singleDate,
                                status: allCompleted ? 'completed' : 'confirmed',
                                docTab: 'generate',
                            });
                        } : undefined}
                    />
                </Suspense>
            )}
            {shownOutsideInvite && (
                <ConfirmDialog
                    open={!!outsideInvite}
                    title={shownOutsideInvite.question.title}
                    message={shownOutsideInvite.question.message}
                    confirmLabel={shownOutsideInvite.question.confirmLabel}
                    variant="warning"
                    secondaryLabel={shownOutsideInvite.question.secondaryLabel}
                    onSecondary={shownOutsideInvite.question.secondaryLabel ? () => continueOutsideInvite(false) : undefined}
                    onConfirm={() => continueOutsideInvite(true)}
                    onCancel={() => setOutsideInvite(null)}
                />
            )}

            <ConfirmDialog
                open={bulkDeleteOpen}
                title="Delete Selected Enrollments"
                message={`Delete ${pluralize(bulkActions.selectedIds.size, 'selected enrollment')}? This cannot be undone.`}
                confirmLabel="Delete All"
                onConfirm={() => { bulkActions.handleBulkDelete(); setBulkDeleteOpen(false); }}
                onCancel={() => setBulkDeleteOpen(false)}
            />

            {shownMove && (() => {
                const enrollment = enrollments.find(e => e.id === shownMove.enrollmentId);
                const name = fullName(enrollment?.students) || 'this student';
                const targetLabel = STATUS_CONFIG[shownMove.newStatus]?.label || shownMove.newStatus;
                return (
                    <ConfirmDialog
                        open={!!confirmMoveTarget}
                        title="Move from Confirmed"
                        message={`Are you sure you want to move ${name} from Confirmed to ${targetLabel}?`}
                        confirmLabel="Move"
                        variant="warning"
                        onConfirm={handleConfirmMove}
                        onCancel={() => setConfirmMoveTarget(null)}
                    />
                );
            })()}

            {shownBulkMove && (() => {
                const targetLabel = STATUS_CONFIG[shownBulkMove.newStatus]?.label || shownBulkMove.newStatus;
                const isAllConfirmed = shownBulkMove.confirmedCount === shownBulkMove.totalCount;
                const message = isAllConfirmed
                    ? `Are you sure you want to move ${pluralize(shownBulkMove.totalCount, 'confirmed enrollment')} to ${targetLabel}?`
                    : `Are you sure you want to move ${pluralize(shownBulkMove.totalCount, 'enrollment')} (${shownBulkMove.confirmedCount} currently confirmed) to ${targetLabel}?`;
                return (
                    <ConfirmDialog
                        open={!!bulkConfirmMoveTarget}
                        title="Move Confirmed Enrollments"
                        message={message}
                        confirmLabel="Move"
                        variant="warning"
                        onConfirm={handleConfirmBulkMove}
                        onCancel={() => setBulkConfirmMoveTarget(null)}
                    />
                );
            })()}

            <EditNoteModal open={!!editNoteTarget} text={editNoteText} onTextChange={setEditNoteText} onSave={handleSaveNote} onClose={() => setEditNoteTarget(null)} />

            {/* Student Flag Modal */}
            {flagMount.mounted && flagTarget && (
                <StudentFlagModal key={`flag-${flagMount.key}`} open={!!flagModalTarget} target={flagTarget} flags={studentFlagsHook.flagsByStudentId.get(flagTarget.studentId) ?? EMPTY_FLAGS} courses={uniqueCourses} onAddFlag={(courseId, comment) => studentFlagsHook.addFlag(flagTarget.studentId, courseId, comment)} onRemoveFlag={studentFlagsHook.removeFlag} onClose={() => setFlagModalTarget(null)} />
            )}

            {/* Student Detail Drawer (standalone fallback; App mounts a single URL-driven drawer) */}
            {!onOpenStudentDetail && shownDetail && (
                <Suspense fallback={null}>
                    <StudentDetail
                        open={!!detailStudent}
                        student={shownDetail}
                        onClose={() => setDetailStudent(null)}
                        onEnroll={openEnrollFromDetail}
                        onStudentUpdated={setDetailStudent}
                        onNavigate={handleStudentDetailNavigate}
                    />
                </Suspense>
            )}
        </div>
    );
}
