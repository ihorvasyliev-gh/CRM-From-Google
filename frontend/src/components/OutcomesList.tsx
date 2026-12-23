import { memo, useCallback, useState, useMemo, useRef, useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';
import { useSearchParams } from 'react-router-dom';
import { Briefcase, Calendar, Check, Copy, Download, Loader2, StickyNote, X, Pencil, GraduationCap, Users, MailCheck, Clock } from 'lucide-react';
import StatTile from './ui/StatTile';
import { UnderlineTabs } from './ui/Tabs';
import { Button } from './ui/Button';
import { filterPillCls } from './ui/styles';
import { DateInput } from './ui/DatePicker';
import { buildStatusEmailBodyHtml, buildStatusEmailSubject } from '../lib/emailTemplates';
import { fetchOptedOutEmails, listEmailOptOutsSafe, normalizeEmail } from '../lib/emailOptOut';
import { TrackingBadge, EmploymentBadge, CallMarkButton, CallClaimBadge, CallingToggleButton, PhoneLink, EmailStatusBadges } from './OutcomeBadges';
import OutcomeBulkBar from './OutcomeBulkBar';
import OutcomeCallBar from './OutcomeCallBar';
import { formatActiveColleaguesLabel } from '../lib/callClaims';
import OutcomeCallModeModal, { type CallModePerson } from './OutcomeCallModeModal';
import ConfirmDialog from './ConfirmDialog';
import { useOutcomeCallSession } from '../hooks/useOutcomeCallSession';
import { setGraduateCallMark, callMarkErrorMessage } from '../lib/callMark';
import { copyEligibleEmails, copySurveyAndOpenMailto } from '../lib/surveyEmail';
import {
    computeOutcomeStats,
    EMPLOYMENT_TYPES,
    formatAllSkippedMessage,
    formatSkippedSummary,
    isNotWorkingOutcome,
    isWorkingOutcome,
    partitionForSurvey,
} from '../lib/employmentTypes';
import { matchesOutcomeSearch, toggleOutcomeSelection } from '../lib/outcomeSelection';
import { OUTCOME_UNDO_MS, restoreGraduatesFromPending, snapshotGraduatesForPending } from '../lib/outcomeUndo';
import { daysBetween, formatLocalDate, formatDisplayDate, todayISO } from '../lib/dateUtils';
import { exportGraduatesToExcel } from '../lib/outreachExport';
import {
    RECENT_COMPLETION_OPTIONS,
    OLDER_COMPLETION_OPTIONS,
    isCompletionDateFilter,
    isIsoDateOrEmpty,
    effectiveCompletionDate,
    matchesCompletionDate,
    completionDateRangeHint,
    formatCourseDatesTooltip,
    formatCompletionFilterChipValue,
    type CompletionDateFilter,
} from '../lib/outcomeCompletionDate';
import { getAvatarGradient } from '../lib/types';
import { showToast } from '../lib/toast';
import OutcomeEditModal, { type OutcomeValues } from './OutcomeEditModal';
import { useDialogMount, useLastPresent } from '../hooks/usePresence';
import { useIsPhone } from '../hooks/useScreenSize';
import { usePageVirtualizer } from '../hooks/usePageVirtualizer';
import { usePersistentState } from '../hooks/usePersistentState';
import { useDebounce } from '../hooks/useDebounce';
import SearchInput from './ui/SearchInput';
import { ErrorState } from './ui/States';
import OutreachLists from './OutreachLists';

export { type GraduateRow } from '../hooks/useOutcomes';
import { fetchGraduatesFn, type GraduateRow } from '../hooks/useOutcomes';
import { SortHeader } from './OutcomeTableSort';
import { sortOutcomeRows, type OutcomeSort } from '../lib/outcomeSort';
import {
    MobileFiltersButton,
    MobileQuickFilterStrip,
    MobileRowActions,
    MobileSortSelect,
    OutcomeFiltersSheet,
    type ActiveOutcomeFilter,
} from './OutcomeMobileControls';
import { pluralize } from '../lib/plural';

export interface OutcomesListProps {
    onOpenStudentDetail?: (studentId: string) => void;
    onOpenStudentByEmail?: (email: string) => void;
}

type OutcomeFilter = 'all' | 'not_contacted' | 'pending' | 'responded';
type EmploymentFilter = 'all' | 'working' | 'not_working';
/** "Called, no answer" mark (only people who haven't responded can carry it) */
type CallFilter = 'all' | 'called' | 'not_called';
type PendingAgeFilter = 'all' | '14d' | '30d';
type ContactabilityFilter = 'all' | 'has_phone' | 'call_only' | 'email_eligible';
type EmpTypeFilter = 'all' | 'full_time' | 'part_time' | 'self_employed' | 'ce_tus';

const VALID_STATUS_FILTERS = new Set<string>(['all', 'not_contacted', 'pending', 'responded']);
const VALID_EMPLOYMENT_FILTERS = new Set<string>(['all', 'working', 'not_working']);
const VALID_CALL_FILTERS = new Set<string>(['all', 'called', 'not_called']);
const VALID_PENDING_AGE_FILTERS = new Set<string>(['all', '14d', '30d']);
const VALID_CONTACTABILITY_FILTERS = new Set<string>(['all', 'has_phone', 'call_only', 'email_eligible']);
const VALID_EMP_TYPE_FILTERS = new Set<string>(['all', 'full_time', 'part_time', 'self_employed', 'ce_tus']);
const VALID_SORT_KEYS = new Set<string>(['name', 'courses', 'completed', 'tracking', 'employment', 'updated']);

const isOutcomeFilter = (v: unknown): v is OutcomeFilter => typeof v === 'string' && VALID_STATUS_FILTERS.has(v);
const isEmploymentFilter = (v: unknown): v is EmploymentFilter => typeof v === 'string' && VALID_EMPLOYMENT_FILTERS.has(v);
const isCallFilter = (v: unknown): v is CallFilter => typeof v === 'string' && VALID_CALL_FILTERS.has(v);
const isPendingAgeFilter = (v: unknown): v is PendingAgeFilter => typeof v === 'string' && VALID_PENDING_AGE_FILTERS.has(v);
const isContactabilityFilter = (v: unknown): v is ContactabilityFilter => typeof v === 'string' && VALID_CONTACTABILITY_FILTERS.has(v);
const isEmpTypeFilter = (v: unknown): v is EmpTypeFilter => typeof v === 'string' && VALID_EMP_TYPE_FILTERS.has(v);
const isBoolean = (v: unknown): v is boolean => typeof v === 'boolean';
const isString = (v: unknown): v is string => typeof v === 'string';
const isOutcomeSort = (v: unknown): v is OutcomeSort =>
    typeof v === 'object' && v !== null
    && typeof (v as { key?: unknown }).key === 'string'
    && VALID_SORT_KEYS.has((v as { key: string }).key)
    && ((v as { dir?: unknown }).dir === 'asc' || (v as { dir?: unknown }).dir === 'desc');

const CALL_FILTERS: { value: CallFilter; label: string }[] = [
    { value: 'all', label: 'All calls' },
    { value: 'not_called', label: 'Not called yet' },
    { value: 'called', label: 'Called, no answer' },
];

const EMPLOYMENT_FILTERS: { value: EmploymentFilter; label: string }[] = [
    { value: 'all', label: 'All' },
    { value: 'working', label: 'Working' },
    { value: 'not_working', label: 'Not working' },
];

function sentAgeDays(sentAt: string | null | undefined, todayIso: string): number | null {
    if (!sentAt) return null;
    const d = daysBetween(sentAt.slice(0, 10), todayIso);
    return Number.isFinite(d) && d >= 0 ? d : null;
}

function isMissingColumnError(err: { code?: string; message?: string } | null | undefined): boolean {
    if (!err) return false;
    return err.code === '42703' || err.code === 'PGRST204' || /column .* does not exist/i.test(err.message || '');
}

/** Outcomes page: CRM graduates, or external lists such as Action 11 (from IRIS). */
export default function OutcomesList({ onOpenStudentDetail, onOpenStudentByEmail }: OutcomesListProps = {}) {
    const [searchParams, setSearchParams] = useSearchParams();
    // Kept in <Activity>: persist the active tab instead of deriving it reactively from
    // searchParams (which clear when another route is shown).
    const [view, setView] = usePersistentState<'graduates' | 'lists'>(
        'outcomes.view',
        () => (new URLSearchParams(window.location.search).get('view') === 'lists' ? 'lists' : 'graduates'),
        { validate: (v): v is 'graduates' | 'lists' => v === 'graduates' || v === 'lists' },
    );
    // A link straight to the lists (Ctrl+K) switches to them, whichever tab was open last
    const linkedView = searchParams.get('view');
    useEffect(() => {
        if (linkedView === 'lists') setView('lists');
    }, [linkedView, setView]);

    return (
        <div className="space-y-4">
            <UnderlineTabs<'graduates' | 'lists'>
                ariaLabel="Outcomes source"
                value={view}
                onChange={value => {
                    setView(value);
                    setSearchParams(value === 'lists' ? { view: 'lists' } : {}, { replace: true });
                }}
                tabs={[
                    { value: 'graduates', label: 'CRM Graduates', icon: GraduationCap },
                    { value: 'lists', label: 'External Lists (Action 11…)', icon: Users },
                ]}
            />
            {view === 'lists'
                ? <OutreachLists onOpenStudentByEmail={onOpenStudentByEmail} />
                : <GraduateOutcomes onOpenStudentDetail={onOpenStudentDetail} />}
        </div>
    );
}

function GraduateOutcomes({ onOpenStudentDetail }: { onOpenStudentDetail?: (studentId: string) => void }) {
    const queryClient = useQueryClient();
    const { data: graduates = [], isLoading: loading, error: loadError, refetch: fetchGraduates } = useQuery({
        queryKey: ['outcomes_graduates'],
        queryFn: fetchGraduatesFn,
    });
    const { data: optOuts = [] } = useQuery({
        queryKey: ['email_opt_outs'],
        queryFn: listEmailOptOutsSafe,
    });
    const optedOutSet = useMemo(
        () => new Set(optOuts.map(o => normalizeEmail(o.email))),
        [optOuts],
    );

    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
    const lastClickedIdRef = useRef<string | null>(null);
    const callHistorySnapshotsRef = useRef<Map<string, GraduateRow>>(new Map());
    const [searchQuery, setSearchQuery] = useState('');
    const debouncedSearchQuery = useDebounce(searchQuery, 300);

    const [filterStatus, setFilterStatus] = usePersistentState<OutcomeFilter>('outcomes.grad.status', 'all', { validate: isOutcomeFilter });
    const [filterEmployment, setFilterEmployment] = usePersistentState<EmploymentFilter>('outcomes.grad.employment', 'all', { validate: isEmploymentFilter });
    const [filterCall, setFilterCall] = usePersistentState<CallFilter>('outcomes.grad.call', 'all', { validate: isCallFilter });
    const [filterCourse, setFilterCourse] = usePersistentState<string>('outcomes.grad.course', 'all', { validate: isString });
    const [filterCompleted, setFilterCompleted] = usePersistentState<CompletionDateFilter>('outcomes.grad.completed', 'all', { validate: isCompletionDateFilter });
    const [completedFrom, setCompletedFrom] = usePersistentState<string>('outcomes.grad.completedFrom', '', { validate: isIsoDateOrEmpty });
    const [completedTo, setCompletedTo] = usePersistentState<string>('outcomes.grad.completedTo', '', { validate: isIsoDateOrEmpty });
    const [filterPendingAge, setFilterPendingAge] = usePersistentState<PendingAgeFilter>('outcomes.grad.pendingAge', 'all', { validate: isPendingAgeFilter });
    const [filterFollowUpDue, setFilterFollowUpDue] = usePersistentState<boolean>('outcomes.grad.followUpDue', false, { validate: isBoolean });
    const [filterContactability, setFilterContactability] = usePersistentState<ContactabilityFilter>('outcomes.grad.contactability', 'all', { validate: isContactabilityFilter });
    const [filterEmpType, setFilterEmpType] = usePersistentState<EmpTypeFilter>('outcomes.grad.empType', 'all', { validate: isEmpTypeFilter });
    const [sort, setSort] = usePersistentState<OutcomeSort>('outcomes.grad.sort', { key: 'name', dir: 'asc' }, { validate: isOutcomeSort });

    const isPhone = useIsPhone();
    const today = todayISO();

    const [callBusy, setCallBusy] = useState<Set<string>>(new Set());
    const [busyMode, setBusyMode] = useState<'sending' | 'marking' | 'clearing' | 'resetting' | null>(null);
    const [exporting, setExporting] = useState(false);
    const [copiedEmailId, setCopiedEmailId] = useState<string | null>(null);
    const [confirmResetOpen, setConfirmResetOpen] = useState(false);
    const [editingGrad, setEditingGrad] = useState<GraduateRow | null>(null);
    const [filterSheetOpen, setFilterSheetOpen] = useState(false);
    // Highlights the row just dialed on a phone so it's easy to spot when returning from the dialer
    const [lastDialedId, setLastDialedId] = useState<string | null>(null);
    // Kept while the editor animates out; a fresh editor for every opening
    const editMount = useDialogMount(!!editingGrad);
    const shownGrad = useLastPresent(editingGrad);
    const filterSheetMount = useDialogMount(filterSheetOpen);
    const confirmResetMount = useDialogMount(confirmResetOpen);

    // Unique courses for filter
    const uniqueCourses = useMemo(() => {
        const courseSet = new Set<string>();
        graduates.forEach(g => g.courses.forEach(c => courseSet.add(c)));
        return Array.from(courseSet).sort();
    }, [graduates]);

    // Guard against a stale persisted course name that no longer appears in the data
    const effectiveCourse = filterCourse !== 'all' && (uniqueCourses.length === 0 || uniqueCourses.includes(filterCourse))
        ? filterCourse
        : 'all';

    // Calls filter only applies to people awaiting a reply (not Responded or already Working)
    const callsApplicable = filterStatus !== 'responded' && filterEmployment !== 'working';
    const isToCallActive = callsApplicable && filterCall === 'not_called';

    function handleSelectStatus(next: OutcomeFilter) {
        setFilterStatus(next);
        if (next === 'responded') {
            setFilterCall('all');
        } else if (next === 'not_contacted' && filterEmployment !== 'all') {
            setFilterEmployment('all');
        }
    }

    function handleSelectEmployment(next: EmploymentFilter) {
        setFilterEmployment(next);
        if (next === 'working') {
            setFilterCall('all');
        }
        if (next !== 'all' && filterStatus === 'not_contacted') {
            setFilterStatus('all');
        }
    }

    function handleToggleToCall() {
        if (isToCallActive) {
            setFilterCall('all');
            return;
        }
        if (filterStatus === 'responded') setFilterStatus('all');
        if (filterEmployment === 'working') setFilterEmployment('all');
        setFilterCall('not_called');
    }

    function handleCompletionDateChange(next: CompletionDateFilter) {
        setFilterCompleted(next);
        if (next !== 'custom') {
            setCompletedFrom('');
            setCompletedTo('');
        }
    }

    function handleCompletedFromChange(next: string) {
        setCompletedFrom(next);
        if (next && completedTo && next > completedTo) {
            setCompletedTo(next);
        }
    }

    function handleCompletedToChange(next: string) {
        setCompletedTo(next);
        if (next && completedFrom && next < completedFrom) {
            setCompletedFrom(next);
        }
    }

    // Filtered graduates
    const filtered = useMemo(() => {
        let result = graduates;
        if (filterStatus !== 'all') {
            result = result.filter(g => g.tracking_status === filterStatus);
        }
        if (filterEmployment === 'working') {
            result = result.filter(isWorkingOutcome);
        } else if (filterEmployment === 'not_working') {
            result = result.filter(isNotWorkingOutcome);
        }
        if (effectiveCourse !== 'all') {
            result = result.filter(g => g.courses.includes(effectiveCourse));
        }
        if (filterCompleted !== 'all') {
            result = result.filter(g => matchesCompletionDate(
                effectiveCompletionDate(g, effectiveCourse),
                filterCompleted,
                completedFrom,
                completedTo,
                today,
            ));
        }
        if (callsApplicable && filterCall !== 'all') {
            // Responded people are left out: there is no one to call back
            result = result.filter(g => g.tracking_status !== 'responded' && !!g.called_no_answer_at === (filterCall === 'called'));
        }
        if (filterPendingAge !== 'all') {
            const minDays = filterPendingAge === '30d' ? 30 : 14;
            result = result.filter(g => {
                if (g.tracking_status !== 'pending') return false;
                const age = sentAgeDays(g.last_sent_at, today);
                return age !== null && age >= minDays;
            });
        }
        if (filterFollowUpDue) {
            result = result.filter(g => {
                if (!isNotWorkingOutcome(g)) return false;
                const refDate = g.status_updated_at || effectiveCompletionDate(g, effectiveCourse);
                if (!refDate) return false;
                return daysBetween(refDate.slice(0, 10), today) >= 90;
            });
        }
        if (filterContactability !== 'all') {
            result = result.filter(g => {
                const hasPhone = !!g.phone?.trim();
                const hasEmail = !!g.email?.trim();
                const isOptedOut = hasEmail && optedOutSet.has(normalizeEmail(g.email));
                if (filterContactability === 'has_phone') return hasPhone;
                if (filterContactability === 'call_only') return hasPhone && (!hasEmail || isOptedOut);
                return hasEmail && !isOptedOut && !isWorkingOutcome(g);
            });
        }
        if (filterEmpType !== 'all') {
            result = result.filter(g => isWorkingOutcome(g) && g.employment_type === filterEmpType);
        }
        if (debouncedSearchQuery.trim()) {
            result = result.filter(g => matchesOutcomeSearch({
                firstName: g.first_name,
                lastName: g.last_name,
                email: g.email,
                phone: g.phone,
                fieldOfWork: g.field_of_work,
                extra: [...g.courses, g.notes ?? null],
            }, debouncedSearchQuery));
        }
        return sortOutcomeRows(result, sort, g => ({
            ...g,
            completed_date: effectiveCompletionDate(g, effectiveCourse),
            sent_at: g.last_sent_at,
            updated_at: g.status_updated_at,
        }));
    }, [
        graduates, filterStatus, filterEmployment, effectiveCourse, filterCompleted, completedFrom, completedTo,
        today, callsApplicable, filterCall, filterPendingAge, filterFollowUpDue, filterContactability, filterEmpType,
        optedOutSet, debouncedSearchQuery, sort,
    ]);

    const orderedIds = useMemo(() => filtered.map(g => g.student_id), [filtered]);

    const callQueueCandidates = useMemo(
        () => filtered.map(g => ({
            id: g.student_id,
            phone: g.phone,
            tracking_status: g.tracking_status,
            called_no_answer_at: g.called_no_answer_at,
        })),
        [filtered],
    );
    const retryNoAnswerMode = callsApplicable && filterCall === 'called';
    const callSession = useOutcomeCallSession({
        targetType: 'graduate',
        candidates: callQueueCandidates,
        retryNoAnswer: retryNoAnswerMode,
        todayIso: today,
    });
    const callModeMount = useDialogMount(callSession.callModeOpen);
    const conflictMount = useDialogMount(!!callSession.conflictPrompt);

    const orderedIdsRef = useRef(orderedIds);
    const filteredRef = useRef(filtered);
    const callSessionRef = useRef(callSession);
    useEffect(() => {
        orderedIdsRef.current = orderedIds;
        filteredRef.current = filtered;
        callSessionRef.current = callSession;
    }, [orderedIds, filtered, callSession]);

    // Esc clears selection when no dialog is open
    useEffect(() => {
        if (selectedIds.size === 0 || editingGrad || callSession.callModeOpen || confirmResetOpen || filterSheetOpen) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            const target = e.target as HTMLElement | null;
            if (target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.tagName === 'SELECT') return;
            setSelectedIds(new Set());
            lastClickedIdRef.current = null;
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [selectedIds.size, editingGrad, callSession.callModeOpen, confirmResetOpen, filterSheetOpen]);

    const currentCallGrad = useMemo(
        () => (callSession.currentCallId ? graduates.find(g => g.student_id === callSession.currentCallId) ?? null : null),
        [graduates, callSession.currentCallId],
    );
    const currentCallPerson = useMemo<CallModePerson | null>(() => {
        if (!currentCallGrad) return null;
        return {
            id: currentCallGrad.student_id,
            first_name: currentCallGrad.first_name,
            last_name: currentCallGrad.last_name,
            email: currentCallGrad.email,
            phone: currentCallGrad.phone,
            tracking_status: currentCallGrad.tracking_status,
            is_working: currentCallGrad.is_working,
            started_month: currentCallGrad.started_month,
            field_of_work: currentCallGrad.field_of_work,
            employment_type: currentCallGrad.employment_type,
            last_sent_at: currentCallGrad.last_sent_at,
            called_no_answer_at: currentCallGrad.called_no_answer_at,
            call_attempts: currentCallGrad.call_attempts,
            notes: currentCallGrad.notes,
            courses: currentCallGrad.courses,
            completed_date: effectiveCompletionDate(currentCallGrad, effectiveCourse),
        };
    }, [currentCallGrad, effectiveCourse]);

    const completionHint = useMemo(
        () => completionDateRangeHint(filterCompleted, completedFrom, completedTo, today),
        [filterCompleted, completedFrom, completedTo, today],
    );

    // KPIs and pill counts
    const stats = useMemo(() => computeOutcomeStats(graduates), [graduates]);
    const filteredStats = useMemo(() => computeOutcomeStats(filtered), [filtered]);

    const statusCounts = useMemo(() => ({
        all: stats.total,
        not_contacted: stats.notContacted,
        pending: stats.pending,
        responded: stats.responded,
    }), [stats]);

    const callCounts = useMemo(() => {
        const counts = { all: 0, called: 0, not_called: 0 };
        graduates.forEach(g => {
            if (g.tracking_status === 'responded') return;
            counts.all++;
            counts[g.called_no_answer_at ? 'called' : 'not_called']++;
        });
        return counts;
    }, [graduates]);

    const activeMobileFilters: ActiveOutcomeFilter[] = [];
    if (filterStatus !== 'all') {
        activeMobileFilters.push({
            id: 'status',
            label: 'Status',
            value: filterStatus === 'not_contacted' ? 'Not contacted' : filterStatus === 'pending' ? 'Pending' : 'Responded',
            onRemove: () => handleSelectStatus('all'),
        });
    }
    if (filterEmployment !== 'all') {
        activeMobileFilters.push({
            id: 'employment',
            label: 'Employment',
            value: filterEmployment === 'working' ? 'Working' : 'Not working',
            onRemove: () => handleSelectEmployment('all'),
        });
    }
    if (effectiveCourse !== 'all') {
        activeMobileFilters.push({
            id: 'course',
            label: 'Course',
            value: effectiveCourse,
            onRemove: () => setFilterCourse('all'),
        });
    }
    if (filterCompleted !== 'all') {
        activeMobileFilters.push({
            id: 'completed',
            label: 'Completed',
            value: formatCompletionFilterChipValue(filterCompleted, completedFrom, completedTo),
            onRemove: () => handleCompletionDateChange('all'),
        });
    }
    if (callsApplicable && filterCall !== 'all') {
        activeMobileFilters.push({
            id: 'call',
            label: 'Calls',
            value: filterCall === 'called' ? 'No answer' : 'Not called yet',
            onRemove: () => setFilterCall('all'),
        });
    }
    if (filterPendingAge !== 'all') {
        activeMobileFilters.push({
            id: 'pendingAge',
            label: 'Pending age',
            value: filterPendingAge === '30d' ? '> 30 days' : '> 14 days',
            onRemove: () => setFilterPendingAge('all'),
        });
    }
    if (filterFollowUpDue) {
        activeMobileFilters.push({
            id: 'followUpDue',
            label: 'Follow-up',
            value: 'Not working > 3m',
            onRemove: () => setFilterFollowUpDue(false),
        });
    }
    if (filterContactability !== 'all') {
        activeMobileFilters.push({
            id: 'contactability',
            label: 'Contact',
            value: filterContactability === 'has_phone' ? 'Has phone' : filterContactability === 'call_only' ? 'Call-only' : 'Email eligible',
            onRemove: () => setFilterContactability('all'),
        });
    }
    if (filterEmpType !== 'all') {
        activeMobileFilters.push({
            id: 'empType',
            label: 'Work type',
            value: EMPLOYMENT_TYPES.find(t => t.value === filterEmpType)?.label ?? filterEmpType,
            onRemove: () => setFilterEmpType('all'),
        });
    }

    const hasActiveFilters = activeMobileFilters.length > 0 || searchQuery.trim() !== '';
    const displayStats = hasActiveFilters ? filteredStats : stats;

    function clearSheetFilters() {
        setFilterStatus('all');
        setFilterEmployment('all');
        setFilterCourse('all');
        setFilterCompleted('all');
        setCompletedFrom('');
        setCompletedTo('');
        setFilterCall('all');
        setFilterPendingAge('all');
        setFilterFollowUpDue(false);
        setFilterContactability('all');
        setFilterEmpType('all');
    }

    function clearAllFilters() {
        clearSheetFilters();
        setSearchQuery('');
    }

    /** Sets or clears "called, no answer"; the list shows it at once and goes back if saving fails. */
    const toggleCallMark = useCallback(async (grad: GraduateRow) => {
        setLastDialedId(prev => (prev === grad.student_id ? null : prev));
        const calledAt = grad.called_no_answer_at ? null : new Date().toISOString();
        const nextAttempts = calledAt ? (grad.call_attempts ?? 0) + 1 : (grad.call_attempts ?? 0);
        const patch = (value: string | null, attempts: number) => queryClient.setQueryData<GraduateRow[]>(['outcomes_graduates'], old =>
            old?.map(g => g.student_id === grad.student_id ? { ...g, called_no_answer_at: value, call_attempts: attempts } : g));
        setCallBusy(prev => new Set(prev).add(grad.student_id));
        patch(calledAt, nextAttempts);
        try {
            await setGraduateCallMark(grad, calledAt);
            if (calledAt) callSessionRef.current.releaseOnComplete(grad.student_id);
        } catch (err) {
            console.error(err);
            patch(grad.called_no_answer_at, grad.call_attempts ?? 0);
            showToast(callMarkErrorMessage(err as { code?: string; message?: string }), 'error');
        } finally {
            setCallBusy(prev => { const next = new Set(prev); next.delete(grad.student_id); return next; });
        }
    }, [queryClient]);

    async function handleMarkNoAnswerInCallMode(person: CallModePerson, notes?: string | null) {
        const grad = graduates.find(g => g.student_id === person.id);
        if (!grad) return;
        callHistorySnapshotsRef.current.set(grad.student_id, { ...grad });
        const calledAt = new Date().toISOString();
        const nextAttempts = (grad.call_attempts ?? 0) + 1;
        const nextNotes = notes !== undefined ? notes : grad.notes;
        const patch = (value: string | null, attempts: number, patchNotes: string | null | undefined) =>
            queryClient.setQueryData<GraduateRow[]>(['outcomes_graduates'], old =>
                old?.map(g => g.student_id === grad.student_id
                    ? { ...g, called_no_answer_at: value, call_attempts: attempts, notes: patchNotes ?? null }
                    : g));
        patch(calledAt, nextAttempts, nextNotes);
        try {
            await setGraduateCallMark(grad, calledAt, notes !== undefined ? { notes } : {});
            await callSession.advanceAfterAction(grad.student_id, 'noAnswer');
        } catch (err) {
            patch(grad.called_no_answer_at, grad.call_attempts ?? 0, grad.notes);
            throw err;
        }
    }

    async function handleSaveOutcomeInCallMode(person: CallModePerson, values: OutcomeValues) {
        const grad = graduates.find(g => g.student_id === person.id);
        if (!grad) return;
        callHistorySnapshotsRef.current.set(grad.student_id, { ...grad });
        const previous = queryClient.getQueryData<GraduateRow[]>(['outcomes_graduates']);
        const nowIso = new Date().toISOString();
        queryClient.setQueryData<GraduateRow[]>(['outcomes_graduates'], old =>
            old?.map(g => g.student_id === grad.student_id
                ? {
                    ...g,
                    tracking_status: values.tracking_status,
                    is_working: values.tracking_status === 'responded' ? values.is_working : null,
                    started_month: values.tracking_status === 'responded' && values.is_working ? values.started_month : null,
                    field_of_work: values.tracking_status === 'responded' && values.is_working ? values.field_of_work : null,
                    employment_type: values.tracking_status === 'responded' && values.is_working ? values.employment_type : null,
                    called_no_answer_at: values.tracking_status === 'responded' ? null : g.called_no_answer_at,
                    notes: values.notes ?? null,
                    status_updated_at: values.tracking_status === 'responded' ? nowIso : g.status_updated_at,
                }
                : g));
        try {
            await saveGraduateOutcome(grad, values);
            queryClient.invalidateQueries({ queryKey: ['analytics_employment_statuses_v1'] });
            showToast('Student status has been updated.', 'success');
            await callSession.advanceAfterAction(grad.student_id, 'answered');
        } catch (err) {
            if (previous) queryClient.setQueryData(['outcomes_graduates'], previous);
            throw err;
        }
    }

    async function handleGoBackInCallMode() {
        await callSession.goBack(async entry => {
            if (entry.kind === 'skipped') return;
            const snap = callHistorySnapshotsRef.current.get(entry.id);
            if (!snap) return;
            if (snap.tracking_status === 'not_contacted' && !snap.called_no_answer_at && !snap.notes) {
                const { error: delErr } = await supabase.from('employment_status').delete().eq('student_id', snap.student_id);
                if (delErr) throw delErr;
            } else {
                const fullPayload = {
                    student_id: snap.student_id,
                    email: snap.email,
                    status: snap.tracking_status,
                    is_working: snap.is_working,
                    started_month: snap.started_month,
                    field_of_work: snap.field_of_work,
                    employment_type: snap.employment_type,
                    last_invited_at: snap.last_sent_at,
                    last_responded_at: snap.status_updated_at,
                    called_no_answer_at: snap.called_no_answer_at,
                    call_attempts: snap.call_attempts ?? 0,
                    notes: snap.notes ?? null,
                };
                const { error: upsertErr } = await supabase
                    .from('employment_status')
                    .upsert(fullPayload, { onConflict: 'student_id' });
                if (upsertErr && isMissingColumnError(upsertErr)) {
                    const { call_attempts: _a, notes: _n, ...legacyPayload } = fullPayload;
                    const { error: retryErr } = await supabase
                        .from('employment_status')
                        .upsert(legacyPayload, { onConflict: 'student_id' });
                    if (retryErr) throw retryErr;
                } else if (upsertErr) {
                    throw upsertErr;
                }
            }
            queryClient.setQueryData<GraduateRow[]>(['outcomes_graduates'], old =>
                old?.map(g => g.student_id === snap.student_id ? snap : g));
            queryClient.invalidateQueries({ queryKey: ['analytics_employment_statuses_v1'] });
            showToast('Last call action undone', 'info');
        });
    }

    async function handleUpdatePhoneInCallMode(person: CallModePerson, nextPhone: string) {
        const { error } = await supabase.from('students').update({ phone: nextPhone }).eq('id', person.id);
        if (error) throw error;
        queryClient.setQueryData<GraduateRow[]>(['outcomes_graduates'], old =>
            old?.map(g => g.student_id === person.id ? { ...g, phone: nextPhone } : g));
        queryClient.invalidateQueries({ queryKey: ['students'] });
        showToast('Phone number updated', 'success');
    }

    function handleEmailSurveyInCallMode(person: CallModePerson) {
        if (!person.email?.trim()) return;
        void copySurveyAndOpenMailto({
            html: buildStatusEmailBodyHtml(`${window.location.origin}/status`),
            subject: buildStatusEmailSubject(),
            emails: [person.email],
            noun: 'graduate',
            showToast,
        });
    }

    const handleCopyRowEmail = useCallback(async (e: React.MouseEvent, id: string, email: string) => {
        e.stopPropagation();
        try {
            await navigator.clipboard?.writeText(email);
            setCopiedEmailId(id);
            setTimeout(() => setCopiedEmailId(prev => prev === id ? null : prev), 1500);
        } catch {
            showToast('Could not copy email', 'error');
        }
    }, []);

    async function handleExportExcel() {
        setExporting(true);
        try {
            await exportGraduatesToExcel(filtered, {
                courseFilter: effectiveCourse,
                getCompletedDate: g => effectiveCompletionDate(g, effectiveCourse),
            });
        } catch (err) {
            console.error(err);
            showToast('Export failed', 'error');
        } finally {
            setExporting(false);
        }
    }

    const toggleSelect = useCallback((id: string, shiftKey = false) => {
        const anchor = lastClickedIdRef.current;
        lastClickedIdRef.current = id;
        setSelectedIds(prev => toggleOutcomeSelection(prev, id, orderedIdsRef.current, anchor, shiftKey));
    }, []);

    function deselectOne(id: string) {
        setSelectedIds(prev => {
            const next = new Set(prev);
            next.delete(id);
            return next;
        });
    }

    const selectAll = useCallback(() => {
        const list = filteredRef.current;
        lastClickedIdRef.current = null;
        setSelectedIds(prev => {
            const allSelected = list.length > 0 && list.every(g => prev.has(g.student_id));
            const next = new Set(prev);
            list.forEach(g => {
                if (allSelected) next.delete(g.student_id);
                else next.add(g.student_id);
            });
            return next;
        });
    }, []);

    const handleReleaseRowClaim = useCallback((id: string) => {
        void callSessionRef.current.claims.release(id);
    }, []);

    const handleRequestRowClaim = useCallback((id: string, name: string) => {
        void callSessionRef.current.requestRowClaim(id, name);
    }, []);

    const handleToggleRowCalling = useCallback((id: string, name: string) => {
        void callSessionRef.current.toggleRowCalling(id, name);
    }, []);

    const handleDialGrad = useCallback((grad: GraduateRow, name: string, blockedByColleague: boolean) => {
        if (blockedByColleague) {
            void callSessionRef.current.requestRowClaim(grad.student_id, name, {
                onProceed: () => setLastDialedId(grad.student_id),
            });
            return;
        }
        setLastDialedId(grad.student_id);
        if (grad.tracking_status !== 'responded') {
            void callSessionRef.current.requestRowClaim(grad.student_id, name);
        }
    }, []);

    const handleEditGrad = useCallback((grad: GraduateRow, name: string) => {
        setLastDialedId(prev => (prev === grad.student_id ? null : prev));
        if (grad.tracking_status !== 'responded') {
            void callSessionRef.current.requestRowClaim(grad.student_id, name, {
                trackAsEditClaim: true,
                onProceed: () => setEditingGrad(grad),
            });
        } else {
            setEditingGrad(grad);
        }
    }, []);

    const selectedGraduates = useMemo(
        () => graduates.filter(g => selectedIds.has(g.student_id)),
        [graduates, selectedIds],
    );
    const selectedBulkItems = useMemo(
        () => selectedGraduates.map(g => ({
            id: g.student_id,
            name: `${g.first_name} ${g.last_name}`.trim() || g.email,
            subtitle: g.email || undefined,
        })),
        [selectedGraduates],
    );

    const bulkSurveyPreview = useMemo(() => {
        if (selectedGraduates.length === 0) return undefined;
        const { allowed, skippedWorking, skippedOptedOut, skippedNoEmail } = partitionForSurvey(
            selectedGraduates,
            g => g,
            optedOutSet,
            { skipWorking: true },
        );
        const parts: string[] = [];
        if (skippedWorking.length > 0) parts.push(`${skippedWorking.length} working`);
        if (skippedOptedOut.length > 0) parts.push(`${skippedOptedOut.length} unsubscribed`);
        if (skippedNoEmail.length > 0) parts.push(`${skippedNoEmail.length} no email`);
        return {
            eligible: allowed.length,
            tooltip: parts.length > 0
                ? `${allowed.length} eligible for survey (${parts.join(', ')} will be skipped)`
                : `All ${allowed.length} eligible for survey`,
        };
    }, [selectedGraduates, optedOutSet]);

    const selectedCallableIds = useMemo(
        () => selectedGraduates
            .filter(g => g.tracking_status !== 'responded' && !!g.phone?.trim())
            .map(g => g.student_id),
        [selectedGraduates],
    );

    const hasNoAnswerSelected = useMemo(
        () => selectedGraduates.some(g => !!g.called_no_answer_at),
        [selectedGraduates],
    );

    async function handleBulkClearNoAnswer() {
        const targets = selectedGraduates.filter(g => !!g.called_no_answer_at);
        if (targets.length === 0) return;
        const targetIds = new Set(targets.map(g => g.student_id));
        const previous = queryClient.getQueryData<GraduateRow[]>(['outcomes_graduates']);
        queryClient.setQueryData<GraduateRow[]>(['outcomes_graduates'], old =>
            old?.map(g => targetIds.has(g.student_id) ? { ...g, called_no_answer_at: null } : g));
        setBusyMode('clearing');
        try {
            const { error } = await supabase
                .from('employment_status')
                .update({ called_no_answer_at: null })
                .in('student_id', targets.map(g => g.student_id));
            if (error) throw error;
            showToast(`Cleared no-answer mark on ${targets.length} graduate${targets.length === 1 ? '' : 's'}`, 'success');
            setSelectedIds(new Set());
        } catch (err) {
            if (previous) queryClient.setQueryData(['outcomes_graduates'], previous);
            console.error(err);
            showToast('Could not clear no-answer marks', 'error');
        } finally {
            setBusyMode(null);
        }
    }

    async function handleBulkResetNotContacted() {
        if (selectedGraduates.length === 0) return;
        setConfirmResetOpen(false);
        const ids = selectedGraduates.map(g => g.student_id);
        const idSet = new Set(ids);
        const previous = queryClient.getQueryData<GraduateRow[]>(['outcomes_graduates']);
        queryClient.setQueryData<GraduateRow[]>(['outcomes_graduates'], old =>
            old?.map(g => idSet.has(g.student_id)
                ? {
                    ...g,
                    tracking_status: 'not_contacted',
                    is_working: null,
                    started_month: null,
                    field_of_work: null,
                    employment_type: null,
                    last_sent_at: null,
                    status_updated_at: null,
                    called_no_answer_at: null,
                }
                : g));
        setBusyMode('resetting');
        try {
            const { error } = await supabase
                .from('employment_status')
                .delete()
                .in('student_id', ids);
            if (error) throw error;
            queryClient.invalidateQueries({ queryKey: ['analytics_employment_statuses_v1'] });
            showToast(`Reset ${ids.length} graduate${ids.length === 1 ? '' : 's'} to Not contacted`, 'success');
            setSelectedIds(new Set());
        } catch (err) {
            if (previous) queryClient.setQueryData(['outcomes_graduates'], previous);
            console.error(err);
            showToast('Could not reset graduates', 'error');
        } finally {
            setBusyMode(null);
        }
    }

    async function handleCopyEmails() {
        if (selectedGraduates.length === 0) return;
        try {
            const optedOut = await fetchOptedOutEmails(selectedGraduates.map(g => g.email));
            const { allowed, skippedOptedOut, skippedNoEmail } = partitionForSurvey(
                selectedGraduates,
                g => g,
                optedOut,
                { skipWorking: false },
            );
            if (allowed.length === 0) {
                showToast(
                    formatAllSkippedMessage({
                        optedOut: skippedOptedOut.length,
                        noEmail: skippedNoEmail.length,
                    }, 'copied'),
                    'error',
                );
                return;
            }
            const note = formatSkippedSummary({
                optedOut: skippedOptedOut.length,
                noEmail: skippedNoEmail.length,
            });
            await copyEligibleEmails(allowed.map(g => g.email), showToast, note);
        } catch (err) {
            console.error(err);
            showToast('Could not copy the emails', 'error');
        }
    }

    async function moveSelectedToPending(openMailto: boolean) {
        if (selectedGraduates.length === 0) return;
        setBusyMode(openMailto ? 'sending' : 'marking');
        let previousForRollback: GraduateRow[] | undefined;

        try {
            // Working, unsubscribed, and email-less graduates are skipped automatically
            const optedOut = await fetchOptedOutEmails(selectedGraduates.map(g => g.email));
            const { allowed, skippedWorking, skippedOptedOut, skippedNoEmail } = partitionForSurvey(
                selectedGraduates,
                g => g,
                optedOut,
                { skipWorking: true },
            );

            const skippedCounts = {
                working: skippedWorking.length,
                optedOut: skippedOptedOut.length,
                noEmail: skippedNoEmail.length,
            };

            if (allowed.length === 0) {
                showToast(formatAllSkippedMessage(skippedCounts, openMailto ? 'sent' : 'updated'), 'error');
                return;
            }

            const snapshots = snapshotGraduatesForPending(allowed);
            const ids = allowed.map(g => g.student_id);
            const idSet = new Set(ids);
            previousForRollback = queryClient.getQueryData<GraduateRow[]>(['outcomes_graduates']);
            const sentAt = new Date().toISOString();
            queryClient.setQueryData<GraduateRow[]>(['outcomes_graduates'], old =>
                old?.map(g => idSet.has(g.student_id)
                    ? { ...g, tracking_status: 'pending', last_sent_at: sentAt }
                    : g));

            const { error: rpcError } = await supabase.rpc('mark_students_outcomes_pending', {
                p_student_ids: ids,
            });
            if (rpcError) throw rpcError;

            const undoAction = {
                label: 'Undo',
                onClick: () => {
                    void (async () => {
                        try {
                            await restoreGraduatesFromPending(snapshots);
                            await fetchGraduates();
                            queryClient.invalidateQueries({ queryKey: ['analytics_employment_statuses_v1'] });
                            showToast('Pending status undone', 'info');
                        } catch (undoErr) {
                            console.error(undoErr);
                            showToast('Could not undo pending status.', 'error');
                        }
                    })();
                },
            };

            const skippedText = formatSkippedSummary(skippedCounts);

            if (openMailto) {
                await copySurveyAndOpenMailto({
                    html: buildStatusEmailBodyHtml(`${window.location.origin}/status`),
                    subject: buildStatusEmailSubject(),
                    emails: allowed.map(g => g.email),
                    noun: 'graduate',
                    skippedNoteText: skippedText,
                    showToast,
                    toastOptions: { action: undoAction, duration: OUTCOME_UNDO_MS },
                });
            } else {
                showToast(
                    `Marked ${pluralize(allowed.length, 'graduate')} as pending${skippedText}`,
                    'success',
                    { action: undoAction, duration: OUTCOME_UNDO_MS },
                );
            }

            queryClient.invalidateQueries({ queryKey: ['analytics_employment_statuses_v1'] });
            setSelectedIds(new Set());
        } catch (err) {
            if (previousForRollback) queryClient.setQueryData(['outcomes_graduates'], previousForRollback);
            console.error(err);
            showToast(
                openMailto ? 'Failed to send status requests.' : 'Failed to mark graduates as pending.',
                'error',
            );
        } finally {
            setBusyMode(null);
        }
    }

    async function saveGraduateOutcome(grad: GraduateRow, values: OutcomeValues) {
        if (values.tracking_status === 'not_contacted') {
            if (grad.called_no_answer_at || values.notes) {
                // Keep the row so the "called, no answer" timestamp or note is preserved
                const payload: Record<string, unknown> = {
                    status: 'not_contacted',
                    is_working: null,
                    started_month: null,
                    field_of_work: null,
                    employment_type: null,
                    last_invited_at: null,
                    last_responded_at: null,
                    ...(values.notes !== undefined ? { notes: values.notes } : {}),
                };
                const { error: updErr } = await supabase
                    .from('employment_status')
                    .update(payload)
                    .eq('student_id', grad.student_id);
                if (updErr && values.notes !== undefined && isMissingColumnError(updErr)) {
                    const { notes: _ignored, ...legacyPayload } = payload;
                    const { error: retryErr } = await supabase
                        .from('employment_status')
                        .update(legacyPayload)
                        .eq('student_id', grad.student_id);
                    if (retryErr) throw retryErr;
                    return;
                }
                if (updErr) throw updErr;
                return;
            }
            // Remove the employment_status record completely
            const { error: delErr } = await supabase
                .from('employment_status')
                .delete()
                .eq('student_id', grad.student_id);
            if (delErr) throw delErr;
            return;
        }

        const responded = values.tracking_status === 'responded';
        const payload: Record<string, unknown> = {
            student_id: grad.student_id,
            email: grad.email,
            status: responded ? 'responded' : 'pending',
            is_working: values.is_working,
            started_month: values.started_month,
            field_of_work: values.field_of_work,
            employment_type: values.employment_type,
            // If marking as responded, record timestamp and clear any pending call mark
            ...(responded ? { last_responded_at: new Date().toISOString(), called_no_answer_at: null } : {}),
            ...(values.notes !== undefined ? { notes: values.notes } : {}),
        };
        const { error: upsertErr } = await supabase
            .from('employment_status')
            .upsert(payload, { onConflict: 'student_id' });
        if (upsertErr && values.notes !== undefined && isMissingColumnError(upsertErr)) {
            const { notes: _ignored, ...legacyPayload } = payload;
            const { error: retryErr } = await supabase
                .from('employment_status')
                .upsert(legacyPayload, { onConflict: 'student_id' });
            if (retryErr) throw retryErr;
            return;
        }
        if (upsertErr) throw upsertErr;
    }

    if (loading) {
        return (
            <div className="w-full h-full flex items-center justify-center min-h-[50vh]">
                <div className="flex flex-col items-center gap-3">
                    <Loader2 size={28} className="animate-spin text-brand-500" />
                    <p className="text-sm text-muted">Loading outcomes...</p>
                </div>
            </div>
        );
    }

    if (loadError && graduates.length === 0) {
        return <ErrorState title="Could not load the graduates" error={loadError} onRetry={() => fetchGraduates()} />;
    }

    return (
        <div className={`space-y-3 md:space-y-4 ${selectedIds.size > 0 ? 'pb-24' : 'pb-8'}`}>
            {/* Clickable KPI Row: compact horizontal swipe strip on phones, 2x2 / 4-col grid on md+ */}
            <div className="flex overflow-x-auto scrollbar-none snap-x snap-mandatory gap-2.5 -mx-1 px-1 pb-0.5 md:mx-0 md:px-0 md:pb-0 md:grid md:grid-cols-2 lg:grid-cols-4 md:gap-4 md:overflow-visible">
                <StatTile
                    label="Total graduates"
                    icon={GraduationCap}
                    tone="brand"
                    value={displayStats.total}
                    hint={
                        hasActiveFilters
                            ? `of ${stats.total} total${displayStats.notContacted > 0 ? ` · ${displayStats.notContacted} not contacted` : ''}`
                            : (stats.notContacted > 0 ? `${stats.notContacted} not contacted` : 'Everyone contacted')
                    }
                    compactMobile
                    className="shrink-0 w-[148px] snap-start md:w-auto"
                    onClick={() => {
                        setFilterStatus('all');
                        setFilterEmployment('all');
                        setFilterCall('all');
                    }}
                />
                <StatTile
                    label="Response rate"
                    icon={MailCheck}
                    tone="completed"
                    value={displayStats.responseRate !== null ? `${displayStats.responseRate}%` : '—'}
                    hint={displayStats.asked > 0 ? `${displayStats.answered} of ${displayStats.asked} contacted` : 'No surveys sent yet'}
                    compactMobile
                    className="shrink-0 w-[148px] snap-start md:w-auto"
                    onClick={() => {
                        setFilterStatus('responded');
                        setFilterEmployment('all');
                        setFilterCall('all');
                    }}
                />
                <StatTile
                    label="Currently working"
                    icon={Briefcase}
                    tone="success"
                    value={displayStats.working}
                    hint={displayStats.employmentRate !== null ? `${displayStats.employmentRate}% of answered` : 'No answers yet'}
                    compactMobile
                    className="shrink-0 w-[148px] snap-start md:w-auto"
                    onClick={() => {
                        setFilterStatus('all');
                        setFilterEmployment('working');
                        setFilterCall('all');
                    }}
                />
                <StatTile
                    label="Pending responses"
                    icon={Clock}
                    tone="warning"
                    value={displayStats.pending}
                    hint={
                        displayStats.resentNotWorking > 0
                            ? `incl. ${displayStats.resentNotWorking} follow-up${displayStats.resentNotWorking === 1 ? '' : 's'}`
                            : 'Emailed, no answer yet'
                    }
                    compactMobile
                    className="shrink-0 w-[148px] snap-start md:w-auto"
                    onClick={() => {
                        setFilterStatus('pending');
                        setFilterEmployment('all');
                    }}
                />
            </div>

            {/* Toolbar: compact Search + Filters sheet on phones, always-visible full bar on md+ */}
            <div className="bg-transparent md:bg-surface rounded-none md:rounded-2xl border-0 md:border md:border-border-subtle shadow-none md:shadow-card p-0 md:p-3.5 space-y-2 md:space-y-3">
                <div className="flex items-center md:flex-wrap gap-2 md:gap-3">
                    <SearchInput
                        wrapperClassName="flex-1 min-w-0 md:min-w-[200px]"
                        value={searchQuery}
                        onChange={setSearchQuery}
                        placeholder="Name, email, phone, course or field…"
                        aria-label="Search graduates"
                    />

                    <div className="md:hidden shrink-0">
                        <OutcomeCallBar
                            compact
                            eligibleCount={callSession.eligibleIds.length}
                            retryNoAnswer={retryNoAnswerMode}
                            activeColleagues={callSession.claims.activeColleagues}
                            starting={callSession.startingCallMode}
                            onStart={() => { void callSession.startCallMode(); }}
                        />
                    </div>

                    <MobileFiltersButton
                        activeCount={activeMobileFilters.length}
                        onClick={() => setFilterSheetOpen(true)}
                    />

                    {uniqueCourses.length > 1 && (
                        <select
                            aria-label="Filter by course"
                            value={effectiveCourse}
                            onChange={e => setFilterCourse(e.target.value)}
                            className="hidden md:block text-xs sm:text-sm bg-background border border-border-strong rounded-xl px-2.5 py-2 text-primary focus:outline-hidden focus:ring-2 focus:ring-brand-500/20 max-w-[200px]"
                        >
                            <option value="all">All courses</option>
                            {uniqueCourses.map(c => (
                                <option key={c} value={c}>{c}</option>
                            ))}
                        </select>
                    )}

                    <select
                        aria-label="Filter by completion date"
                        value={filterCompleted}
                        title={completionHint ?? undefined}
                        onChange={e => handleCompletionDateChange(e.target.value as CompletionDateFilter)}
                        className="hidden md:block text-xs sm:text-sm bg-background border border-border-strong rounded-xl px-2.5 py-2 text-primary focus:outline-hidden focus:ring-2 focus:ring-brand-500/20 max-w-[210px]"
                    >
                        <option value="all">Completed: Any time</option>
                        <optgroup label="Recently">
                            {RECENT_COMPLETION_OPTIONS.map(o => (
                                <option key={o.value} value={o.value}>{o.label}</option>
                            ))}
                        </optgroup>
                        <optgroup label="A while ago">
                            {OLDER_COMPLETION_OPTIONS.map(o => (
                                <option key={o.value} value={o.value}>{o.label}</option>
                            ))}
                        </optgroup>
                        <optgroup label="Custom">
                            <option value="custom">Custom date range…</option>
                        </optgroup>
                    </select>

                    <span className="hidden md:inline text-xs text-muted font-medium whitespace-nowrap">
                        {filtered.length} of {graduates.length} graduate{graduates.length !== 1 ? 's' : ''}
                    </span>

                    {filterCompleted !== 'all' && filterCompleted !== 'custom' && completionHint && (
                        <span className="hidden md:inline text-xs text-muted whitespace-nowrap">
                            ({completionHint})
                        </span>
                    )}

                    {hasActiveFilters && (
                        <button
                            type="button"
                            onClick={clearAllFilters}
                            className="hidden md:flex text-xs font-medium text-muted hover:text-primary items-center gap-1 px-2 py-1 rounded-lg hover:bg-surface-elevated transition-colors"
                        >
                            <X size={12} /> Clear filters
                        </button>
                    )}

                    <div className="hidden md:flex items-center gap-2 ml-auto">
                        <button
                            type="button"
                            onClick={() => { void handleExportExcel(); }}
                            disabled={exporting || filtered.length === 0}
                            title="Export current filtered graduates to Excel"
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-muted hover:text-primary bg-surface-elevated border border-border-subtle rounded-xl transition-colors disabled:opacity-50 cursor-pointer"
                        >
                            {exporting ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />}
                            <span>Export to Excel</span>
                        </button>
                        <OutcomeCallBar
                            eligibleCount={callSession.eligibleIds.length}
                            retryNoAnswer={retryNoAnswerMode}
                            activeColleagues={callSession.claims.activeColleagues}
                            starting={callSession.startingCallMode}
                            onStart={() => { void callSession.startCallMode(); }}
                        />
                    </div>
                </div>

                {callSession.claims.activeColleagues.length > 0 && (
                    <div className="md:hidden flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-xl bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/35">
                        <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0" aria-hidden />
                        <span>{formatActiveColleaguesLabel(callSession.claims.activeColleagues)}</span>
                    </div>
                )}

                {/* Mobile quick "To call" toggle + active filter chips */}
                <MobileQuickFilterStrip
                    showToCall={callCounts.not_called > 0 || isToCallActive}
                    toCallActive={isToCallActive}
                    toCallCount={callCounts.not_called}
                    onToggleToCall={handleToggleToCall}
                    activeFilters={activeMobileFilters}
                    onClearAll={clearSheetFilters}
                />

                {filterCompleted === 'custom' && (
                    <div
                        className="hidden md:flex flex-wrap items-center gap-2 pt-2.5 border-t border-border-subtle"
                        role="group"
                        aria-label="Custom completion date range"
                    >
                        <span className="text-xs font-medium text-muted flex items-center gap-1.5">
                            <Calendar size={13} aria-hidden />
                            Completed:
                        </span>
                        <div className="flex items-center gap-1.5">
                            <label htmlFor="outcomes-completed-from" className="text-xs text-muted">From</label>
                            <DateInput
                                id="outcomes-completed-from"
                                value={completedFrom}
                                max={today}
                                placeholder="Any date"
                                onChange={handleCompletedFromChange}
                                className="text-xs bg-background border border-border-strong rounded-xl px-2.5 py-1.5 min-w-[132px] font-medium focus:outline-hidden focus:ring-2 focus:ring-brand-500/20"
                            />
                        </div>
                        <div className="flex items-center gap-1.5">
                            <label htmlFor="outcomes-completed-to" className="text-xs text-muted">To</label>
                            <DateInput
                                id="outcomes-completed-to"
                                value={completedTo}
                                max={today}
                                placeholder="Any date"
                                onChange={handleCompletedToChange}
                                className="text-xs bg-background border border-border-strong rounded-xl px-2.5 py-1.5 min-w-[132px] font-medium focus:outline-hidden focus:ring-2 focus:ring-brand-500/20"
                            />
                        </div>
                        {(completedFrom || completedTo) && (
                            <button
                                type="button"
                                onClick={() => {
                                    setCompletedFrom('');
                                    setCompletedTo('');
                                }}
                                className="text-xs font-medium text-muted hover:text-primary px-2 py-1 rounded-lg hover:bg-surface-elevated transition-colors"
                            >
                                Reset dates
                            </button>
                        )}
                    </div>
                )}

                {/* Desktop compact always-visible filter pills */}
                <div className="hidden md:flex flex-wrap items-center gap-x-4 gap-y-2 pt-2.5 border-t border-border-subtle">
                    {/* Status Filter */}
                    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by status">
                        <span className="text-xs font-medium text-muted mr-0.5">Status:</span>
                        {(['all', 'not_contacted', 'pending', 'responded'] as const).map(s => (
                            <button
                                key={s}
                                type="button"
                                aria-pressed={filterStatus === s}
                                onClick={() => handleSelectStatus(s)}
                                className={filterPillCls(filterStatus === s)}
                            >
                                {s === 'all' ? 'All' : s === 'not_contacted' ? 'Not contacted' : s === 'pending' ? 'Pending' : 'Responded'}
                                {' '}({statusCounts[s]})
                            </button>
                        ))}
                    </div>

                    {/* Employment Filter */}
                    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by employment">
                        <span className="text-xs font-medium text-muted mr-0.5">Employment:</span>
                        {EMPLOYMENT_FILTERS.map(({ value, label }) => {
                            const count = value === 'working' ? stats.working : value === 'not_working' ? stats.notWorking : null;
                            return (
                                <button
                                    key={value}
                                    type="button"
                                    aria-pressed={filterEmployment === value}
                                    onClick={() => handleSelectEmployment(value)}
                                    className={filterPillCls(filterEmployment === value)}
                                >
                                    {label}{count !== null ? ` (${count})` : ''}
                                </button>
                            );
                        })}
                    </div>

                    {/* Calls Filter (hidden when Responded or Working is active) */}
                    {callsApplicable && callCounts.all > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by calls">
                            <span className="text-xs font-medium text-muted mr-0.5">Calls:</span>
                            {CALL_FILTERS.map(({ value, label }) => (
                                <button
                                    key={value}
                                    type="button"
                                    aria-pressed={filterCall === value}
                                    onClick={() => setFilterCall(value)}
                                    className={filterPillCls(filterCall === value)}
                                >
                                    {label}{value !== 'all' ? ` (${callCounts[value]})` : ''}
                                </button>
                            ))}
                        </div>
                    )}

                    {/* Smart follow-up & contactability filters */}
                    <div className="flex flex-wrap items-center gap-1.5">
                        <select
                            aria-label="Filter by pending age"
                            value={filterPendingAge}
                            onChange={e => setFilterPendingAge(e.target.value as PendingAgeFilter)}
                            className="text-xs bg-background border border-border-subtle rounded-lg px-2 py-1 text-primary focus:outline-hidden focus:ring-2 focus:ring-brand-500/20"
                        >
                            <option value="all">Pending age: Any</option>
                            <option value="14d">Pending &gt; 14d</option>
                            <option value="30d">Pending &gt; 30d</option>
                        </select>
                        <button
                            type="button"
                            aria-pressed={filterFollowUpDue}
                            onClick={() => setFilterFollowUpDue(v => !v)}
                            className={filterPillCls(filterFollowUpDue)}
                            title="Not working graduates last updated over 3 months ago"
                        >
                            Follow-up due (&gt;3m)
                        </button>
                        <select
                            aria-label="Filter by contactability"
                            value={filterContactability}
                            onChange={e => setFilterContactability(e.target.value as ContactabilityFilter)}
                            className="text-xs bg-background border border-border-subtle rounded-lg px-2 py-1 text-primary focus:outline-hidden focus:ring-2 focus:ring-brand-500/20"
                        >
                            <option value="all">Contact: Any</option>
                            <option value="has_phone">Has phone</option>
                            <option value="call_only">Call-only (no email)</option>
                            <option value="email_eligible">Email eligible</option>
                        </select>
                        <select
                            aria-label="Filter by work type"
                            value={filterEmpType}
                            onChange={e => setFilterEmpType(e.target.value as EmpTypeFilter)}
                            className="text-xs bg-background border border-border-subtle rounded-lg px-2 py-1 text-primary focus:outline-hidden focus:ring-2 focus:ring-brand-500/20"
                        >
                            <option value="all">Work type: Any</option>
                            {EMPLOYMENT_TYPES.map(t => (
                                <option key={t.value} value={t.value}>{t.label}</option>
                            ))}
                        </select>
                    </div>
                </div>
            </div>

            {/* Table */}
            <div className="bg-surface rounded-2xl border border-border-subtle shadow-card overflow-hidden">
                {filtered.length === 0 ? (
                    <div className="text-center py-16 px-4">
                        <div className="w-16 h-16 bg-surface-elevated rounded-full flex items-center justify-center mx-auto mb-4">
                            <Briefcase size={28} className="text-muted" />
                        </div>
                        <p className="text-lg font-semibold text-primary">No graduates found</p>
                        <p className="text-sm text-muted mt-1">
                            {graduates.length === 0 ? 'Students appear here once they complete a course' : 'Nobody matches the search and filters'}
                        </p>
                        {graduates.length > 0 && (
                            <Button variant="secondary" onClick={clearAllFilters} className="mt-4">Show all graduates</Button>
                        )}
                    </div>
                ) : (
                    <GraduatesTable
                        filtered={filtered}
                        totalCount={graduates.length}
                        isPhone={isPhone}
                        sort={sort}
                        onSort={setSort}
                        selectedIds={selectedIds}
                        callBusy={callBusy}
                        copiedEmailId={copiedEmailId}
                        lastDialedId={lastDialedId}
                        optedOutSet={optedOutSet}
                        effectiveCourse={effectiveCourse}
                        today={today}
                        getTargetClaim={callSession.claims.getTargetClaim}
                        claimsNowMs={callSession.claims.nowMs}
                        claimBusyId={callSession.claimBusyId}
                        onOpenStudentDetail={onOpenStudentDetail}
                        onSelectAll={selectAll}
                        onToggleSelect={toggleSelect}
                        onCopyRowEmail={handleCopyRowEmail}
                        onToggleCallMark={toggleCallMark}
                        onDialGrad={handleDialGrad}
                        onEditGrad={handleEditGrad}
                        onReleaseClaim={handleReleaseRowClaim}
                        onRequestRowClaim={handleRequestRowClaim}
                        onToggleRowCalling={handleToggleRowCalling}
                    />
                )}
            </div>

            {filterSheetMount.mounted && (
                <OutcomeFiltersSheet
                    key={`filters-${filterSheetMount.key}`}
                    open={filterSheetOpen}
                    onClose={() => setFilterSheetOpen(false)}
                    filteredCount={filtered.length}
                    totalCount={graduates.length}
                    noun="graduate"
                    activeFilterCount={activeMobileFilters.length}
                    onClearAll={clearSheetFilters}
                    filterStatus={filterStatus}
                    onSelectStatus={handleSelectStatus}
                    statusCounts={statusCounts}
                    filterEmployment={filterEmployment}
                    onSelectEmployment={handleSelectEmployment}
                    workingCount={stats.working}
                    notWorkingCount={stats.notWorking}
                    callsApplicable={callsApplicable}
                    filterCall={filterCall}
                    onSelectCall={setFilterCall}
                    callCounts={callCounts}
                    courseFilter={{
                        courses: uniqueCourses,
                        value: effectiveCourse,
                        onChange: setFilterCourse,
                    }}
                    completionFilter={{
                        value: filterCompleted,
                        onChange: handleCompletionDateChange,
                        from: completedFrom,
                        to: completedTo,
                        today,
                        hint: completionHint,
                        onFromChange: handleCompletedFromChange,
                        onToChange: handleCompletedToChange,
                        onResetDates: () => {
                            setCompletedFrom('');
                            setCompletedTo('');
                        },
                    }}
                />
            )}

            <OutcomeBulkBar
                selectedItems={selectedBulkItems}
                busy={busyMode !== null}
                busyLabel={
                    busyMode === 'marking'
                        ? 'Marking…'
                        : busyMode === 'clearing'
                            ? 'Clearing…'
                            : busyMode === 'resetting'
                                ? 'Resetting…'
                                : 'Moving…'
                }
                eligibleSummary={bulkSurveyPreview}
                callableCount={selectedCallableIds.length}
                hasNoAnswerSelected={hasNoAnswerSelected}
                onCopyEmails={() => { void handleCopyEmails(); }}
                onMarkPending={() => { void moveSelectedToPending(false); }}
                onSendSurvey={() => { void moveSelectedToPending(true); }}
                onCallSelected={() => { void callSession.startCallModeForIds(selectedCallableIds); }}
                onClearNoAnswer={() => { void handleBulkClearNoAnswer(); }}
                onResetNotContacted={() => setConfirmResetOpen(true)}
                onDeselect={deselectOne}
                onClear={() => setSelectedIds(new Set())}
            />

            {editMount.mounted && shownGrad && (
                <OutcomeEditModal
                    key={`edit-${editMount.key}`}
                    isOpen={!!editingGrad}
                    person={shownGrad}
                    onSave={values => saveGraduateOutcome(shownGrad, values)}
                    onClose={() => {
                        callSession.releaseIfEditClaim(editingGrad?.student_id);
                        setEditingGrad(null);
                    }}
                    onSaved={() => {
                        callSession.releaseOnComplete(shownGrad.student_id);
                        queryClient.invalidateQueries({ queryKey: ['analytics_employment_statuses_v1'] });
                        queryClient.invalidateQueries({ queryKey: ['outcomes_graduates'] });
                        showToast('Student status has been updated.', 'success');
                    }}
                />
            )}

            {callModeMount.mounted && (
                <OutcomeCallModeModal
                    key={`call-${callModeMount.key}`}
                    open={callSession.callModeOpen}
                    person={currentCallPerson}
                    loadingNext={callSession.loadingNext}
                    remainingCount={callSession.eligibleIds.length}
                    stats={callSession.sessionStats}
                    retryNoAnswer={retryNoAnswerMode}
                    claimsAvailable={callSession.claims.available}
                    activeColleagues={callSession.claims.activeColleagues}
                    skippedCount={callSession.skippedIds.size}
                    canGoBack={callSession.canGoBack}
                    includeCalledToday={callSession.includeCalledToday}
                    surveyUrl={`${window.location.origin}/status`}
                    onOpenProfile={onOpenStudentDetail}
                    onSaveOutcome={handleSaveOutcomeInCallMode}
                    onMarkNoAnswer={handleMarkNoAnswerInCallMode}
                    onSkip={person => callSession.advanceAfterAction(person.id, 'skipped')}
                    onGoBack={handleGoBackInCallMode}
                    onToggleIncludeCalledToday={callSession.toggleIncludeCalledToday}
                    onEmailSurvey={handleEmailSurveyInCallMode}
                    onUpdatePhone={handleUpdatePhoneInCallMode}
                    onCallSkipped={callSession.callSkippedContacts}
                    onClose={callSession.closeCallMode}
                />
            )}

            {confirmResetMount.mounted && (
                <ConfirmDialog
                    key={`reset-${confirmResetMount.key}`}
                    open={confirmResetOpen}
                    title="Reset to Not contacted?"
                    message={`Reset ${selectedGraduates.length} selected graduate${selectedGraduates.length === 1 ? '' : 's'} back to Not contacted? Their recorded employment outcome and survey timestamps will be cleared.`}
                    confirmLabel="Reset"
                    variant="danger"
                    onConfirm={() => { void handleBulkResetNotContacted(); }}
                    onCancel={() => setConfirmResetOpen(false)}
                />
            )}

            {conflictMount.mounted && (
                <ConfirmDialog
                    key={`conflict-${conflictMount.key}`}
                    open={!!callSession.conflictPrompt}
                    title={callSession.conflictDialogTitle}
                    message={callSession.conflictDialogMessage}
                    confirmLabel="Take over"
                    variant="warning"
                    onConfirm={callSession.confirmTakeOver}
                    onCancel={callSession.cancelTakeOver}
                />
            )}
        </div>
    );
}

type TargetClaimGetter = ReturnType<typeof useOutcomeCallSession>['claims']['getTargetClaim'];
type TargetClaimState = ReturnType<TargetClaimGetter>;

interface GraduatesTableProps {
    filtered: GraduateRow[];
    totalCount: number;
    isPhone: boolean;
    sort: OutcomeSort;
    onSort: (next: OutcomeSort) => void;
    selectedIds: Set<string>;
    callBusy: Set<string>;
    copiedEmailId: string | null;
    lastDialedId: string | null;
    optedOutSet: Set<string>;
    effectiveCourse: string;
    today: string;
    getTargetClaim: TargetClaimGetter;
    claimsNowMs: number;
    claimBusyId: string | null;
    onOpenStudentDetail?: (studentId: string) => void;
    onSelectAll: () => void;
    onToggleSelect: (id: string, shiftKey?: boolean) => void;
    onCopyRowEmail: (e: React.MouseEvent, id: string, email: string) => Promise<void>;
    onToggleCallMark: (grad: GraduateRow) => Promise<void>;
    onDialGrad: (grad: GraduateRow, name: string, blockedByColleague: boolean) => void;
    onEditGrad: (grad: GraduateRow, name: string) => void;
    onReleaseClaim: (id: string) => void;
    onRequestRowClaim: (id: string, name: string) => void;
    onToggleRowCalling: (id: string, name: string) => void;
}

const GraduatesTable = memo(function GraduatesTable({
    filtered,
    totalCount,
    isPhone,
    sort,
    onSort,
    selectedIds,
    callBusy,
    copiedEmailId,
    lastDialedId,
    optedOutSet,
    effectiveCourse,
    today,
    getTargetClaim,
    claimsNowMs,
    claimBusyId,
    onOpenStudentDetail,
    onSelectAll,
    onToggleSelect,
    onCopyRowEmail,
    onToggleCallMark,
    onDialGrad,
    onEditGrad,
    onReleaseClaim,
    onRequestRowClaim,
    onToggleRowCalling,
}: GraduatesTableProps) {
    const getItemKey = useCallback((index: number) => filtered[index]?.student_id ?? index, [filtered]);
    const estimateSize = useCallback(() => (isPhone ? 156 : 78), [isPhone]);
    const { listRef, virtualized, virtualItems, paddingTop, paddingBottom, measureElement } = usePageVirtualizer({
        count: filtered.length,
        estimateSize,
        getItemKey,
        overscan: 6,
    });

    const allSelected = useMemo(
        () => filtered.length > 0 && filtered.every(g => selectedIds.has(g.student_id)),
        [filtered, selectedIds],
    );
    const colSpan = isPhone ? 2 : 8;

    const renderRow = (grad: GraduateRow, index?: number) => {
        const claimState = getTargetClaim(grad.student_id);
        return (
            <GraduateTableRow
                key={grad.student_id}
                grad={grad}
                isPhone={isPhone}
                sortKey={sort.key}
                isSelected={selectedIds.has(grad.student_id)}
                isJustDialed={lastDialedId === grad.student_id}
                isOptedOut={optedOutSet.has(normalizeEmail(grad.email))}
                isCopiedEmail={copiedEmailId === grad.student_id}
                isCallBusy={callBusy.has(grad.student_id)}
                isClaimBusy={claimBusyId === grad.student_id}
                claimState={claimState}
                claimsNowMs={claimState.claim ? claimsNowMs : 0}
                effectiveCourse={effectiveCourse}
                today={today}
                onOpenStudentDetail={onOpenStudentDetail}
                onToggleSelect={onToggleSelect}
                onCopyRowEmail={onCopyRowEmail}
                onToggleCallMark={onToggleCallMark}
                onDialGrad={onDialGrad}
                onEditGrad={onEditGrad}
                onReleaseClaim={onReleaseClaim}
                onRequestRowClaim={onRequestRowClaim}
                onToggleRowCalling={onToggleRowCalling}
                measureRef={index !== undefined ? measureElement : undefined}
                dataIndex={index}
            />
        );
    };

    return (
        <div className="overflow-x-auto">
            <table className="w-full text-sm">
                <thead>
                    <tr className="border-b border-border-subtle bg-surface-elevated/50">
                        <th className="py-2.5 sm:py-3 pl-3 pr-1.5 sm:px-4 text-left w-8 sm:w-10">
                            <input
                                type="checkbox"
                                checked={allSelected}
                                onChange={onSelectAll}
                                aria-label="Select all shown graduates"
                                className="rounded-sm border-border-strong text-brand-500 focus:ring-brand-500/50 cursor-pointer"
                            />
                        </th>
                        {isPhone ? (
                            <th className="py-2.5 pl-1.5 pr-3 text-left font-normal">
                                <div className="flex items-center justify-between gap-2">
                                    <span className="text-xs font-medium text-muted tabular-nums whitespace-nowrap">
                                        {filtered.length} / {totalCount}
                                    </span>
                                    <MobileSortSelect
                                        variant="graduates"
                                        sort={sort}
                                        onChange={next => next && onSort(next)}
                                    />
                                </div>
                            </th>
                        ) : (
                            <>
                                <SortHeader label="Student" column="name" sort={sort} onSort={onSort} />
                                <SortHeader label="Courses" column="courses" sort={sort} onSort={onSort} className="hidden md:table-cell" />
                                <SortHeader label="Completed" column="completed" sort={sort} onSort={onSort} className="hidden lg:table-cell" />
                                <SortHeader label="Tracking" column="tracking" sort={sort} onSort={onSort} />
                                <SortHeader label="Employment" column="employment" sort={sort} onSort={onSort} />
                                <SortHeader label="Updated" column="updated" sort={sort} onSort={onSort} className="hidden min-[1420px]:table-cell" />
                                <th className="py-3 px-4 lg:px-3 text-right text-xs font-semibold text-muted uppercase tracking-wider">Actions</th>
                            </>
                        )}
                    </tr>
                </thead>
                <tbody ref={listRef}>
                    {virtualized ? (
                        <>
                            {paddingTop > 0 && (
                                <tr aria-hidden="true">
                                    <td colSpan={colSpan} style={{ height: paddingTop, padding: 0, border: 0 }} />
                                </tr>
                            )}
                            {virtualItems.map(vRow => renderRow(filtered[vRow.index], vRow.index))}
                            {paddingBottom > 0 && (
                                <tr aria-hidden="true">
                                    <td colSpan={colSpan} style={{ height: paddingBottom, padding: 0, border: 0 }} />
                                </tr>
                            )}
                        </>
                    ) : (
                        filtered.map(grad => renderRow(grad))
                    )}
                </tbody>
            </table>
        </div>
    );
});

interface GraduateTableRowProps {
    grad: GraduateRow;
    isPhone: boolean;
    sortKey: OutcomeSort['key'];
    isSelected: boolean;
    isJustDialed: boolean;
    isOptedOut: boolean;
    isCopiedEmail: boolean;
    isCallBusy: boolean;
    isClaimBusy: boolean;
    claimState: TargetClaimState;
    claimsNowMs: number;
    effectiveCourse: string;
    today: string;
    onOpenStudentDetail?: (studentId: string) => void;
    onToggleSelect: (id: string, shiftKey?: boolean) => void;
    onCopyRowEmail: (e: React.MouseEvent, id: string, email: string) => Promise<void>;
    onToggleCallMark: (grad: GraduateRow) => Promise<void>;
    onDialGrad: (grad: GraduateRow, name: string, blockedByColleague: boolean) => void;
    onEditGrad: (grad: GraduateRow, name: string) => void;
    onReleaseClaim: (id: string) => void;
    onRequestRowClaim: (id: string, name: string) => void;
    onToggleRowCalling: (id: string, name: string) => void;
    measureRef?: (node: Element | null) => void;
    dataIndex?: number;
}

const GraduateTableRow = memo(function GraduateTableRow({
    grad,
    isPhone,
    sortKey,
    isSelected,
    isJustDialed,
    isOptedOut,
    isCopiedEmail,
    isCallBusy,
    isClaimBusy,
    claimState,
    claimsNowMs,
    effectiveCourse,
    today,
    onOpenStudentDetail,
    onToggleSelect,
    onCopyRowEmail,
    onToggleCallMark,
    onDialGrad,
    onEditGrad,
    onReleaseClaim,
    onRequestRowClaim,
    onToggleRowCalling,
    measureRef,
    dataIndex,
}: GraduateTableRowProps) {
    const fullDisplayName = `${grad.first_name} ${grad.last_name}`.trim();
    const completedDate = effectiveCompletionDate(grad, effectiveCourse);
    const courseDatesTooltip = effectiveCourse === 'all'
        ? formatCourseDatesTooltip(grad.courses, grad.course_completed_dates)
        : undefined;
    const sentDays = grad.tracking_status === 'pending' ? sentAgeDays(grad.last_sent_at, today) : null;
    const rowHighlight = claimState.isMine
        ? 'bg-emerald-500/8 hover:bg-emerald-500/12'
        : claimState.isOther
            ? 'bg-amber-500/6 opacity-75 hover:opacity-95 hover:bg-amber-500/10'
            : isSelected
                ? 'bg-brand-500/5'
                : isJustDialed
                    ? 'bg-emerald-500/5 sm:bg-transparent hover:bg-surface-elevated/50'
                    : 'hover:bg-surface-elevated/50';

    return (
        <tr
            ref={measureRef}
            data-index={dataIndex}
            onClick={e => {
                if (e.shiftKey) window.getSelection()?.removeAllRanges();
                onToggleSelect(grad.student_id, e.shiftKey);
            }}
            className={`border-b border-border-subtle/50 transition-colors cursor-pointer ${rowHighlight}`}
        >
            <td className="py-3 pl-3 pr-1.5 sm:px-4 align-top sm:align-middle" onClick={e => e.stopPropagation()}>
                <input
                    type="checkbox"
                    checked={isSelected}
                    onChange={() => {}}
                    onClick={e => {
                        e.stopPropagation();
                        if (e.shiftKey) window.getSelection()?.removeAllRanges();
                        onToggleSelect(grad.student_id, e.shiftKey);
                    }}
                    aria-label={`Select ${grad.first_name} ${grad.last_name}`}
                    className="mt-1.5 sm:mt-0 rounded-sm border-border-strong text-brand-500 focus:ring-brand-500/50 cursor-pointer"
                />
            </td>
            <td className="py-3 pl-1.5 pr-3 sm:px-4">
                <div className="flex items-start sm:items-center gap-2.5 sm:gap-3">
                    <div className={`w-8 h-8 bg-linear-to-br ${getAvatarGradient(grad.student_id)} rounded-full flex items-center justify-center text-white text-xs font-bold shrink-0 mt-0.5 sm:mt-0`}>
                        {(grad.first_name[0] || '').toUpperCase()}{(grad.last_name[0] || '').toUpperCase()}
                    </div>
                    <div className="min-w-0 flex-1">
                        <div className="flex items-center flex-wrap gap-1.5 min-w-0">
                            {onOpenStudentDetail ? (
                                <button
                                    type="button"
                                    onClick={e => {
                                        e.stopPropagation();
                                        onOpenStudentDetail(grad.student_id);
                                    }}
                                    className="block font-semibold text-primary text-[13px] truncate max-w-full text-left hover:text-brand-500 hover:underline transition-colors cursor-pointer"
                                    title="View student profile"
                                >
                                    {fullDisplayName}
                                </button>
                            ) : (
                                <p className="font-semibold text-primary text-[13px] truncate">
                                    {fullDisplayName}
                                </p>
                            )}
                            {grad.notes?.trim() && (
                                <span
                                    title={grad.notes}
                                    className="inline-flex items-center gap-0.5 text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-surface-elevated border border-border-subtle text-muted max-w-[140px] truncate"
                                >
                                    <StickyNote size={10} className="shrink-0" aria-hidden />
                                    <span className="truncate">{grad.notes}</span>
                                </span>
                            )}
                            {claimState.claim && !(isPhone && isJustDialed && claimState.isMine) && (
                                <span className="inline-flex">
                                    <CallClaimBadge
                                        claim={claimState.claim}
                                        isMine={claimState.isMine}
                                        nowMs={claimsNowMs}
                                        onRelease={claimState.isMine ? () => onReleaseClaim(grad.student_id) : undefined}
                                        onTakeOver={claimState.isOther ? () => onRequestRowClaim(grad.student_id, fullDisplayName) : undefined}
                                    />
                                </span>
                            )}
                            {isPhone && isJustDialed && (
                                <span className="shrink-0 text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                                    Just called
                                </span>
                            )}
                        </div>
                        {grad.email?.trim() && (
                            <div className="flex items-center gap-1 min-w-0 group/email">
                                <p className="text-xs text-muted truncate">{grad.email}</p>
                                <button
                                    type="button"
                                    onClick={e => { void onCopyRowEmail(e, grad.student_id, grad.email); }}
                                    title="Copy email"
                                    aria-label={`Copy email for ${fullDisplayName}`}
                                    className="opacity-0 group-hover/email:opacity-100 focus:opacity-100 p-0.5 rounded text-muted hover:text-primary transition-opacity cursor-pointer shrink-0"
                                >
                                    {isCopiedEmail
                                        ? <Check size={11} className="text-emerald-500" />
                                        : <Copy size={11} />}
                                </button>
                            </div>
                        )}
                        {(grad.phone?.trim() || !grad.email?.trim() || isOptedOut) && (
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-0.5">
                                <PhoneLink
                                    phone={grad.phone}
                                    blockedByColleague={claimState.isOther}
                                    onInteract={() => {
                                        if (grad.tracking_status !== 'responded') {
                                            onRequestRowClaim(grad.student_id, fullDisplayName);
                                        }
                                    }}
                                />
                                <EmailStatusBadges email={grad.email} optedOut={isOptedOut} />
                            </div>
                        )}
                        {!isPhone && completedDate && (
                            <p className="block md:hidden text-[11px] text-muted mt-0.5 tabular-nums">
                                Completed {formatDisplayDate(completedDate)}
                            </p>
                        )}
                        {isPhone && (grad.courses.length > 0 || completedDate || grad.status_updated_at || (grad.tracking_status === 'pending' && grad.last_sent_at)) && (
                            <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                                {grad.courses.map(c => (
                                    <span key={c} className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-brand-500/10 text-brand-700 dark:text-brand-300 truncate max-w-[160px]">
                                        {c}
                                    </span>
                                ))}
                                {completedDate && (
                                    <span className={`text-[11px] tabular-nums ${sortKey === 'completed' ? 'text-primary font-medium' : 'text-muted'}`}>
                                        Completed {formatDisplayDate(completedDate)}
                                    </span>
                                )}
                                {grad.status_updated_at && (
                                    <span className={`text-[11px] tabular-nums ${sortKey === 'updated' ? 'text-primary font-medium' : 'text-muted'}`}>
                                        Updated {formatDisplayDate(grad.status_updated_at)}
                                    </span>
                                )}
                                {grad.tracking_status === 'pending' && grad.last_sent_at && (
                                    <span className="text-[11px] text-muted tabular-nums">
                                        Sent {formatDisplayDate(grad.last_sent_at)}{sentDays !== null && sentDays > 0 ? ` · ${sentDays}d ago` : ''}
                                    </span>
                                )}
                            </div>
                        )}
                        {isPhone && (
                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                                <TrackingBadge status={grad.tracking_status} />
                                {(grad.tracking_status === 'responded' || (grad.tracking_status === 'pending' && grad.is_working !== null)) && (
                                    <EmploymentBadge status={grad.tracking_status} row={grad} />
                                )}
                            </div>
                        )}
                    </div>
                </div>

                {isPhone && (
                    <MobileRowActions
                        name={fullDisplayName}
                        phone={grad.phone}
                        status={grad.tracking_status}
                        calledAt={grad.called_no_answer_at}
                        callBusy={isCallBusy}
                        blockedByColleague={claimState.isOther}
                        onDial={() => onDialGrad(grad, fullDisplayName, claimState.isOther)}
                        onToggleNoAnswer={() => { void onToggleCallMark(grad); }}
                        onEdit={() => onEditGrad(grad, fullDisplayName)}
                    />
                )}
            </td>
            {!isPhone && (
                <>
                    <td className="py-3 px-4 lg:px-3 hidden md:table-cell">
                        <div className="flex flex-wrap gap-1">
                            {grad.courses.map(c => (
                                <span key={c} className="text-xs font-medium px-2 py-0.5 rounded-full bg-brand-500/10 text-brand-700 dark:text-brand-300 truncate max-w-[120px]">
                                    {c}
                                </span>
                            ))}
                        </div>
                        {completedDate && (
                            <p className="lg:hidden text-[11px] text-muted mt-1 tabular-nums" title={courseDatesTooltip}>
                                Completed {formatDisplayDate(completedDate)}
                            </p>
                        )}
                    </td>
                    <td className="py-3 px-4 lg:px-3 hidden lg:table-cell whitespace-nowrap">
                        {completedDate ? (
                            <span className="text-xs text-muted tabular-nums" title={courseDatesTooltip}>
                                {formatDisplayDate(completedDate)}
                            </span>
                        ) : (
                            <span className="text-xs text-muted italic">—</span>
                        )}
                    </td>
                    <td className="py-3 px-4 lg:px-3">
                        <TrackingBadge status={grad.tracking_status} />
                        {grad.tracking_status === 'pending' && grad.last_sent_at && (
                            <p className="text-xs text-muted mt-0.5 tabular-nums">
                                Sent {formatDisplayDate(grad.last_sent_at)}
                                {sentDays !== null && sentDays > 0 && (
                                    <span className={sentDays >= 14 ? 'text-status-requested font-semibold' : ''}>
                                        {' · '}{sentDays}d ago
                                    </span>
                                )}
                            </p>
                        )}
                        {grad.tracking_status !== 'responded' && (
                            <div className="mt-1 flex flex-wrap items-center gap-1.5">
                                <CallMarkButton
                                    status={grad.tracking_status}
                                    calledAt={grad.called_no_answer_at}
                                    busy={isCallBusy}
                                    onToggle={() => onToggleCallMark(grad)}
                                    name={fullDisplayName}
                                />
                                {(grad.call_attempts ?? 0) > 0 && (
                                    <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-surface-elevated border border-border-subtle text-muted tabular-nums">
                                        #{grad.call_attempts}
                                    </span>
                                )}
                            </div>
                        )}
                    </td>
                    <td className="py-3 px-4 lg:px-3">
                        <EmploymentBadge status={grad.tracking_status} row={grad} />
                        {grad.tracking_status === 'responded' && grad.is_working && grad.started_month && (
                            <p className="text-xs text-muted mt-0.5">
                                Since {formatLocalDate(new Date(`${grad.started_month}-01T12:00:00`), { month: 'short', year: 'numeric' }, 'en-GB')}
                            </p>
                        )}
                    </td>
                    <td className="py-3 px-4 lg:px-3 hidden min-[1420px]:table-cell">
                        {grad.status_updated_at ? (
                            <span className="text-xs text-muted">{formatDisplayDate(grad.status_updated_at)}</span>
                        ) : (
                            <span className="text-xs text-muted italic">—</span>
                        )}
                    </td>
                    <td className="py-3 px-4 lg:px-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1.5">
                            {(grad.tracking_status !== 'responded' || claimState.claim) && (
                                <CallingToggleButton
                                    name={fullDisplayName}
                                    isMine={claimState.isMine}
                                    colleagueClaim={claimState.isOther ? claimState.claim : null}
                                    busy={isClaimBusy}
                                    onToggle={() => onToggleRowCalling(grad.student_id, fullDisplayName)}
                                />
                            )}
                            <button
                                type="button"
                                onClick={e => {
                                    e.stopPropagation();
                                    onEditGrad(grad, fullDisplayName);
                                }}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-muted hover:text-brand-500 bg-surface-elevated/60 hover:bg-surface-elevated border border-border-subtle rounded-lg transition-colors cursor-pointer"
                                title="Edit Status"
                            >
                                <Pencil size={12} /> <span>Status</span>
                            </button>
                        </div>
                    </td>
                </>
            )}
        </tr>
    );
});
