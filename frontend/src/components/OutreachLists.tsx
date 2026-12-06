import { memo, useCallback, useState, useMemo, useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';
import {
    Briefcase, Check, Copy, Link2, Mail, Loader2, X, Pencil, Upload, Download, Plus, Users,
    AlertCircle, MailCheck, Clock, Trash2, UserPlus, StickyNote, UserCog, ArrowDownToLine,
} from 'lucide-react';
import StatTile from './ui/StatTile';
import { buildStatusEmailBodyHtml, buildStatusEmailSubject } from '../lib/emailTemplates';
import { fetchOptedOutEmails, listEmailOptOutsSafe, normalizeEmail } from '../lib/emailOptOut';
import { TrackingBadge, EmploymentBadge, CallMarkButton, CallClaimBadge, CallingToggleButton, PhoneLink, EmailStatusBadges } from './OutcomeBadges';
import OutcomeBulkBar, { type BulkSelectedItem } from './OutcomeBulkBar';
import OutcomeCallBar from './OutcomeCallBar';
import { formatActiveColleaguesLabel } from '../lib/callClaims';
import OutcomeCallModeModal, { type CallModePerson } from './OutcomeCallModeModal';
import { useOutcomeCallSession } from '../hooks/useOutcomeCallSession';
import { setContactCallMark, callMarkErrorMessage } from '../lib/callMark';
import { copyEligibleEmails, copySurveyAndOpenMailto } from '../lib/surveyEmail';
import { daysBetween, formatLocalDate, formatDisplayDate, todayISO } from '../lib/dateUtils';
import { fullName, getAvatarGradient } from '../lib/types';
import { showToast } from '../lib/toast';
import OutcomeEditModal, { type OutcomeValues } from './OutcomeEditModal';
import { useDialogMount, useLastPresent } from '../hooks/usePresence';
import { useIsPhone } from '../hooks/useScreenSize';
import { usePageVirtualizer } from '../hooks/usePageVirtualizer';
import { usePersistentState } from '../hooks/usePersistentState';
import OutreachImportModal from './OutreachImportModal';
import OutreachAddContactModal from './OutreachAddContactModal';
import ConfirmDialog from './ConfirmDialog';
import { useDebounce } from '../hooks/useDebounce';
import SearchInput from './ui/SearchInput';
import { fetchOutreachContactsFn, fetchOutreachListsFn, type OutreachContact } from '../hooks/useOutreach';
import { exportOutreachListToExcel } from '../lib/outreachExport';
import { SortHeader } from './OutcomeTableSort';
import { sortOutcomeRows, type OutcomeSort } from '../lib/outcomeSort';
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
import {
    OUTCOME_UNDO_MS,
    restoreOutreachFromPending,
    snapshotOutreachForPending,
} from '../lib/outcomeUndo';
import {
    MobileFiltersButton,
    MobileQuickFilterStrip,
    MobileRowActions,
    MobileSortSelect,
    OutcomeFiltersSheet,
    type ActiveOutcomeFilter,
} from './OutcomeMobileControls';

type StatusFilter = 'all' | OutreachContact['status'];
type EmploymentFilter = 'all' | 'working' | 'not_working';
/** "Called, no answer" mark (only people who haven't responded can carry it) */
type CallFilter = 'all' | 'called' | 'not_called';
type CrmFilter = 'all' | 'in_crm' | 'external';
type PendingAgeFilter = 'all' | '14d' | '30d';
type ContactabilityFilter = 'all' | 'has_phone' | 'call_only' | 'email_eligible';
type EmpTypeFilter = 'all' | 'full_time' | 'part_time' | 'self_employed' | 'ce_tus';

const VALID_STATUS = new Set<string>(['all', 'not_contacted', 'pending', 'responded']);
const VALID_EMP = new Set<string>(['all', 'working', 'not_working']);
const VALID_CALL = new Set<string>(['all', 'called', 'not_called']);
const VALID_CRM = new Set<string>(['all', 'in_crm', 'external']);
const VALID_AGE = new Set<string>(['all', '14d', '30d']);
const VALID_CONTACT = new Set<string>(['all', 'has_phone', 'call_only', 'email_eligible']);
const VALID_EMPTYPE = new Set<string>(['all', 'full_time', 'part_time', 'self_employed', 'ce_tus']);
const VALID_SORT_KEYS = new Set<string>(['name', 'ref', 'tracking', 'employment', 'updated']);

const isStatusFilter = (v: unknown): v is StatusFilter => typeof v === 'string' && VALID_STATUS.has(v);
const isEmploymentFilter = (v: unknown): v is EmploymentFilter => typeof v === 'string' && VALID_EMP.has(v);
const isCallFilter = (v: unknown): v is CallFilter => typeof v === 'string' && VALID_CALL.has(v);
const isCrmFilter = (v: unknown): v is CrmFilter => typeof v === 'string' && VALID_CRM.has(v);
const isPendingAgeFilter = (v: unknown): v is PendingAgeFilter => typeof v === 'string' && VALID_AGE.has(v);
const isContactabilityFilter = (v: unknown): v is ContactabilityFilter => typeof v === 'string' && VALID_CONTACT.has(v);
const isEmpTypeFilter = (v: unknown): v is EmpTypeFilter => typeof v === 'string' && VALID_EMPTYPE.has(v);
const isBoolean = (v: unknown): v is boolean => typeof v === 'boolean';
const isNullableString = (v: unknown): v is string | null => v === null || typeof v === 'string';
const isNullableSort = (v: unknown): v is OutcomeSort | null =>
    v === null || (
        typeof v === 'object' && v !== null
        && typeof (v as { key?: unknown }).key === 'string'
        && VALID_SORT_KEYS.has((v as { key: string }).key)
        && ((v as { dir?: unknown }).dir === 'asc' || (v as { dir?: unknown }).dir === 'desc')
    );

const CALL_FILTERS: { value: CallFilter; label: string }[] = [
    { value: 'all', label: 'All calls' },
    { value: 'not_called', label: 'Not called yet' },
    { value: 'called', label: 'Called, no answer' },
];

const EMPLOYMENT_FILTERS: { value: EmploymentFilter; label: string }[] = [
    { value: 'all', label: 'All employment' },
    { value: 'working', label: 'Working' },
    { value: 'not_working', label: 'Not working' },
];

/** Up to this many lists are shown as tabs; more fall back to a dropdown. */
const MAX_LIST_TABS = 6;

const STATUS_FILTERS: { value: StatusFilter; label: string }[] = [
    { value: 'all', label: 'All' },
    { value: 'not_contacted', label: 'Not Contacted' },
    { value: 'pending', label: 'Pending' },
    { value: 'responded', label: 'Responded' },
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

export interface OutreachListsProps {
    onOpenStudentByEmail?: (email: string) => void;
}

/**
 * External outreach lists (e.g. Action 11 clients from IRIS): people who may not be
 * in the CRM get the same status survey as graduates, tracked separately.
 */
export default function OutreachLists({ onOpenStudentByEmail }: OutreachListsProps = {}) {
    const queryClient = useQueryClient();
    const { data: lists = [], isLoading: listsLoading, error: listsError, refetch: refetchLists } = useQuery({
        queryKey: ['outreach_lists'],
        queryFn: fetchOutreachListsFn,
    });

    const [listId, setListId] = usePersistentState<string | null>('outcomes.lists.activeId', null, { validate: isNullableString });
    const activeList = lists.find(l => l.id === listId) ?? null;

    // Default to "Action 11" (or the first list) once lists load
    useEffect(() => {
        if (lists.length > 0 && !lists.some(l => l.id === listId)) {
            setListId((lists.find(l => l.name === 'Action 11') ?? lists[0]).id);
        }
    }, [lists, listId, setListId]);

    const { data: contacts = [], isLoading: contactsLoading, refetch: refetchContacts } = useQuery({
        queryKey: ['outreach_contacts', listId],
        queryFn: () => fetchOutreachContactsFn(listId!),
        enabled: !!listId,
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
    const callHistorySnapshotsRef = useRef<Map<string, OutreachContact>>(new Map());
    const [searchQuery, setSearchQuery] = useState('');
    const debouncedSearchQuery = useDebounce(searchQuery, 300);
    const [filterStatus, setFilterStatus] = usePersistentState<StatusFilter>('outcomes.lists.status', 'all', { validate: isStatusFilter });
    const [filterEmployment, setFilterEmployment] = usePersistentState<EmploymentFilter>('outcomes.lists.employment', 'all', { validate: isEmploymentFilter });
    const [filterCall, setFilterCall] = usePersistentState<CallFilter>('outcomes.lists.call', 'all', { validate: isCallFilter });
    const [filterCrm, setFilterCrm] = usePersistentState<CrmFilter>('outcomes.lists.crm', 'all', { validate: isCrmFilter });
    const [filterPendingAge, setFilterPendingAge] = usePersistentState<PendingAgeFilter>('outcomes.lists.pendingAge', 'all', { validate: isPendingAgeFilter });
    const [filterFollowUpDue, setFilterFollowUpDue] = usePersistentState<boolean>('outcomes.lists.followUpDue', false, { validate: isBoolean });
    const [filterContactability, setFilterContactability] = usePersistentState<ContactabilityFilter>('outcomes.lists.contactability', 'all', { validate: isContactabilityFilter });
    const [filterEmpType, setFilterEmpType] = usePersistentState<EmpTypeFilter>('outcomes.lists.empType', 'all', { validate: isEmpTypeFilter });
    // null: newest added first, as loaded
    const [sort, setSort] = usePersistentState<OutcomeSort | null>('outcomes.lists.sort', null, { validate: isNullableSort });
    const [callBusy, setCallBusy] = useState<Set<string>>(new Set());
    const [bulkAction, setBulkAction] = useState<'sending' | 'marking' | 'clearing' | 'resetting' | 'removing' | null>(null);
    const [exporting, setExporting] = useState(false);
    const [showImport, setShowImport] = useState(false);
    const [showAddContact, setShowAddContact] = useState(false);
    const [editingDetails, setEditingDetails] = useState<OutreachContact | null>(null);
    const [confirmDeleteList, setConfirmDeleteList] = useState(false);
    const [confirmBulkReset, setConfirmBulkReset] = useState(false);
    const [confirmBulkRemove, setConfirmBulkRemove] = useState(false);
    const [editing, setEditing] = useState<OutreachContact | null>(null);
    const [newListName, setNewListName] = useState<string | null>(null);
    const [renamingListName, setRenamingListName] = useState<string | null>(null);
    const [copiedSurveyLink, setCopiedSurveyLink] = useState(false);
    const [copiedEmailId, setCopiedEmailId] = useState<string | null>(null);
    const [copyingCrmId, setCopyingCrmId] = useState<string | null>(null);
    const [filterSheetOpen, setFilterSheetOpen] = useState(false);
    // Highlights the row just dialed on a phone so it's easy to spot when returning from the dialer
    const [lastDialedId, setLastDialedId] = useState<string | null>(null);

    const callsFilterApplicable = filterStatus !== 'responded' && filterEmployment !== 'working';
    const isToCallActive = callsFilterApplicable && filterCall === 'not_called';

    // Auto-clear call filter when viewing only responded or working contacts
    useEffect(() => {
        if (!callsFilterApplicable && filterCall !== 'all') {
            setFilterCall('all');
        }
    }, [callsFilterApplicable, filterCall, setFilterCall]);

    function handleSelectList(nextId: string) {
        if (nextId === listId) return;
        setListId(nextId);
        setSelectedIds(new Set());
        lastClickedIdRef.current = null;
        setLastDialedId(null);
        setSearchQuery('');
        setRenamingListName(null);
    }

    function handleSelectStatus(next: StatusFilter) {
        setFilterStatus(next);
        if (next === 'responded') setFilterCall('all');
        if (next === 'not_contacted' && filterEmployment !== 'all') setFilterEmployment('all');
    }

    function handleSelectEmployment(next: EmploymentFilter) {
        setFilterEmployment(next);
        if (next === 'working') setFilterCall('all');
        if (next !== 'all' && filterStatus === 'not_contacted') setFilterStatus('all');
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

    function clearSheetFilters() {
        setFilterStatus('all');
        setFilterEmployment('all');
        setFilterCall('all');
        setFilterCrm('all');
        setFilterPendingAge('all');
        setFilterFollowUpDue(false);
        setFilterContactability('all');
        setFilterEmpType('all');
    }

    function clearAllFilters() {
        clearSheetFilters();
        setSearchQuery('');
    }

    const activeMobileFilters: ActiveOutcomeFilter[] = [];
    if (filterStatus !== 'all') {
        activeMobileFilters.push({
            id: 'status',
            label: 'Status',
            value: filterStatus === 'not_contacted' ? 'Not Contacted' : filterStatus === 'pending' ? 'Pending' : 'Responded',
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
    if (callsFilterApplicable && filterCall !== 'all') {
        activeMobileFilters.push({
            id: 'call',
            label: 'Calls',
            value: filterCall === 'called' ? 'No answer' : 'Not called yet',
            onRemove: () => setFilterCall('all'),
        });
    }
    if (filterCrm !== 'all') {
        activeMobileFilters.push({
            id: 'crm',
            label: 'CRM',
            value: filterCrm === 'in_crm' ? 'In CRM' : 'External only',
            onRemove: () => setFilterCrm('all'),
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

    // Stable object so the edit modal doesn't reset its form on every re-render
    const editingPerson = useMemo(() => editing ? { ...editing, tracking_status: editing.status } : null, [editing]);
    // Dialogs are kept while they animate out, and start fresh on every opening
    const isPhone = useIsPhone();
    const editMount = useDialogMount(!!editing);
    const shownEditing = useLastPresent(editing);
    const shownPerson = useLastPresent(editingPerson);
    const importMount = useDialogMount(showImport && !!activeList);
    const shownList = useLastPresent(activeList);
    const addContactOpen = (showAddContact || !!editingDetails) && !!activeList;
    const addContactMount = useDialogMount(addContactOpen);
    const shownEditingDetails = useLastPresent(editingDetails);
    const filterSheetMount = useDialogMount(filterSheetOpen);
    const confirmDeleteListMount = useDialogMount(confirmDeleteList && !!activeList);
    const confirmBulkResetMount = useDialogMount(confirmBulkReset);
    const confirmBulkRemoveMount = useDialogMount(confirmBulkRemove);

    const existingEmails = useMemo(
        () => new Set(contacts.map(c => normalizeEmail(c.email)).filter(Boolean)),
        [contacts],
    );

    const today = todayISO();

    const filtered = useMemo(() => {
        let result = contacts;
        if (filterStatus !== 'all') result = result.filter(c => c.status === filterStatus);
        if (filterEmployment === 'working') {
            result = result.filter(c => isWorkingOutcome({ tracking_status: c.status, is_working: c.is_working }));
        } else if (filterEmployment === 'not_working') {
            result = result.filter(c => isNotWorkingOutcome({ tracking_status: c.status, is_working: c.is_working }));
        }
        // Responded people are left out: there is no one to call back
        if (callsFilterApplicable && filterCall !== 'all') {
            result = result.filter(c => c.status !== 'responded' && !!c.called_no_answer_at === (filterCall === 'called'));
        }
        if (filterCrm === 'in_crm') {
            result = result.filter(c => c.in_crm);
        } else if (filterCrm === 'external') {
            result = result.filter(c => !c.in_crm);
        }
        if (filterPendingAge !== 'all') {
            const minDays = filterPendingAge === '30d' ? 30 : 14;
            result = result.filter(c => {
                if (c.status !== 'pending') return false;
                const age = sentAgeDays(c.last_invited_at, today);
                return age !== null && age >= minDays;
            });
        }
        if (filterFollowUpDue) {
            result = result.filter(c => {
                if (!isNotWorkingOutcome({ tracking_status: c.status, is_working: c.is_working })) return false;
                const refDate = c.last_responded_at || c.created_at;
                if (!refDate) return false;
                return daysBetween(refDate.slice(0, 10), today) >= 90;
            });
        }
        if (filterContactability !== 'all') {
            result = result.filter(c => {
                const hasPhone = !!c.phone?.trim();
                const hasEmail = !!c.email?.trim();
                const isOptedOut = hasEmail && optedOutSet.has(normalizeEmail(c.email));
                if (filterContactability === 'has_phone') return hasPhone;
                if (filterContactability === 'call_only') return hasPhone && (!hasEmail || isOptedOut);
                return hasEmail && !isOptedOut && !isWorkingOutcome({ tracking_status: c.status, is_working: c.is_working });
            });
        }
        if (filterEmpType !== 'all') {
            result = result.filter(c => isWorkingOutcome({ tracking_status: c.status, is_working: c.is_working }) && c.employment_type === filterEmpType);
        }
        if (debouncedSearchQuery.trim()) {
            result = result.filter(c => matchesOutcomeSearch({
                firstName: c.first_name,
                lastName: c.last_name,
                email: c.email,
                phone: c.phone,
                fieldOfWork: c.field_of_work,
                extra: [c.external_ref, c.notes],
            }, debouncedSearchQuery));
        }
        if (!sort) return result;
        return sortOutcomeRows(result, sort, c => ({
            ...c,
            ref: c.external_ref,
            tracking_status: c.status,
            sent_at: c.last_invited_at,
            updated_at: c.last_responded_at,
        }));
    }, [
        contacts, filterStatus, filterEmployment, callsFilterApplicable, filterCall, filterCrm,
        filterPendingAge, filterFollowUpDue, filterContactability, filterEmpType, optedOutSet,
        today, debouncedSearchQuery, sort,
    ]);

    const orderedIds = useMemo(() => filtered.map(c => c.id), [filtered]);

    const callQueueCandidates = useMemo(
        () => filtered.map(c => ({
            id: c.id,
            phone: c.phone,
            tracking_status: c.status,
            called_no_answer_at: c.called_no_answer_at ?? null,
        })),
        [filtered],
    );
    const retryNoAnswerMode = callsFilterApplicable && filterCall === 'called';
    const callSession = useOutcomeCallSession({
        targetType: 'outreach',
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

    // Esc clears selection when no modal is open
    useEffect(() => {
        if (
            selectedIds.size === 0 || editing || callSession.callModeOpen || showImport
            || addContactOpen || confirmDeleteList || confirmBulkReset || confirmBulkRemove || filterSheetOpen
        ) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            const target = e.target as HTMLElement | null;
            if (target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.tagName === 'SELECT') return;
            setSelectedIds(new Set());
            lastClickedIdRef.current = null;
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [
        selectedIds.size, editing, callSession.callModeOpen, showImport,
        addContactOpen, confirmDeleteList, confirmBulkReset, confirmBulkRemove, filterSheetOpen,
    ]);

    const currentCallContact = useMemo(
        () => (callSession.currentCallId ? contacts.find(c => c.id === callSession.currentCallId) ?? null : null),
        [contacts, callSession.currentCallId],
    );
    const currentCallPerson = useMemo<CallModePerson | null>(() => {
        if (!currentCallContact) return null;
        return {
            id: currentCallContact.id,
            first_name: currentCallContact.first_name || '',
            last_name: currentCallContact.last_name || '',
            email: currentCallContact.email || '',
            phone: currentCallContact.phone ?? null,
            tracking_status: currentCallContact.status,
            is_working: currentCallContact.is_working,
            started_month: currentCallContact.started_month,
            field_of_work: currentCallContact.field_of_work,
            employment_type: currentCallContact.employment_type,
            last_sent_at: currentCallContact.last_invited_at,
            called_no_answer_at: currentCallContact.called_no_answer_at ?? null,
            call_attempts: currentCallContact.call_attempts,
            notes: currentCallContact.notes,
            external_ref: currentCallContact.external_ref,
            list_name: activeList?.name ?? null,
        };
    }, [currentCallContact, activeList?.name]);

    const stats = useMemo(
        () => computeOutcomeStats(contacts.map(c => ({ tracking_status: c.status, is_working: c.is_working }))),
        [contacts],
    );
    const filteredStats = useMemo(
        () => computeOutcomeStats(filtered.map(c => ({ tracking_status: c.status, is_working: c.is_working }))),
        [filtered],
    );
    const displayStats = hasActiveFilters ? filteredStats : stats;

    const statusCounts: Record<StatusFilter, number> = {
        all: stats.total,
        not_contacted: stats.notContacted,
        pending: stats.pending,
        responded: stats.responded,
    };

    const employmentCounts: Record<EmploymentFilter, number> = {
        all: stats.total,
        working: stats.working,
        not_working: stats.notWorking,
    };

    const callCounts = useMemo(() => {
        const counts = { all: 0, called: 0, not_called: 0 };
        contacts.forEach(c => {
            if (c.status === 'responded') return;
            counts.all++;
            counts[c.called_no_answer_at ? 'called' : 'not_called']++;
        });
        return counts;
    }, [contacts]);

    const selectedContacts = useMemo(
        () => contacts.filter(c => selectedIds.has(c.id)),
        [contacts, selectedIds],
    );

    const selectedBulkItems = useMemo<BulkSelectedItem[]>(
        () => selectedContacts.map(c => ({
            id: c.id,
            name: fullName(c) || c.email || '—',
            subtitle: fullName(c) ? (c.email || undefined) : undefined,
        })),
        [selectedContacts],
    );

    const bulkSurveyPreview = useMemo(() => {
        if (selectedContacts.length === 0) return undefined;
        const { allowed, skippedWorking, skippedOptedOut, skippedNoEmail } = partitionForSurvey(
            selectedContacts,
            c => ({ email: c.email, tracking_status: c.status, is_working: c.is_working }),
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
    }, [selectedContacts, optedOutSet]);

    const selectedCallableIds = useMemo(
        () => selectedContacts
            .filter(c => c.status !== 'responded' && !!c.phone?.trim())
            .map(c => c.id),
        [selectedContacts],
    );

    const hasNoAnswerSelected = useMemo(
        () => selectedContacts.some(c => !!c.called_no_answer_at),
        [selectedContacts],
    );

    /** Sets or clears "called, no answer"; the list shows it at once and goes back if saving fails. */
    const toggleCallMark = useCallback(async (contact: OutreachContact) => {
        setLastDialedId(prev => (prev === contact.id ? null : prev));
        const calledAt = contact.called_no_answer_at ? null : new Date().toISOString();
        const nextAttempts = calledAt ? (contact.call_attempts ?? 0) + 1 : (contact.call_attempts ?? 0);
        const patch = (value: string | null | undefined, attempts: number) =>
            queryClient.setQueryData<OutreachContact[]>(['outreach_contacts', contact.list_id], old =>
                old?.map(c => c.id === contact.id ? { ...c, called_no_answer_at: value, call_attempts: attempts } : c));
        setCallBusy(prev => new Set(prev).add(contact.id));
        patch(calledAt, nextAttempts);
        try {
            await setContactCallMark(contact.id, calledAt, { currentAttempts: contact.call_attempts ?? 0 });
            if (calledAt) callSessionRef.current.releaseOnComplete(contact.id);
        } catch (err) {
            console.error(err);
            patch(contact.called_no_answer_at, contact.call_attempts ?? 0);
            showToast(callMarkErrorMessage(err as { code?: string; message?: string }), 'error');
        } finally {
            setCallBusy(prev => { const next = new Set(prev); next.delete(contact.id); return next; });
        }
    }, [queryClient]);

    async function handleMarkNoAnswerInCallMode(person: CallModePerson, notes?: string | null) {
        const contact = contacts.find(c => c.id === person.id);
        if (!contact) return;
        callHistorySnapshotsRef.current.set(contact.id, { ...contact });
        const calledAt = new Date().toISOString();
        const nextAttempts = (contact.call_attempts ?? 0) + 1;
        const nextNotes = notes !== undefined ? notes : contact.notes;
        const patch = (value: string | null | undefined, attempts: number, patchNotes: string | null) =>
            queryClient.setQueryData<OutreachContact[]>(['outreach_contacts', contact.list_id], old =>
                old?.map(c => c.id === contact.id
                    ? { ...c, called_no_answer_at: value, call_attempts: attempts, notes: patchNotes }
                    : c));
        patch(calledAt, nextAttempts, nextNotes);
        try {
            await setContactCallMark(contact.id, calledAt, {
                currentAttempts: contact.call_attempts ?? 0,
                ...(notes !== undefined ? { notes } : {}),
            });
            await callSession.advanceAfterAction(contact.id, 'noAnswer');
        } catch (err) {
            patch(contact.called_no_answer_at, contact.call_attempts ?? 0, contact.notes);
            throw err;
        }
    }

    async function handleSaveOutcomeInCallMode(person: CallModePerson, values: OutcomeValues) {
        const contact = contacts.find(c => c.id === person.id);
        if (!contact) return;
        callHistorySnapshotsRef.current.set(contact.id, { ...contact });
        const cacheKey = ['outreach_contacts', contact.list_id] as const;
        const previous = queryClient.getQueryData<OutreachContact[]>(cacheKey);
        const nowIso = new Date().toISOString();
        queryClient.setQueryData<OutreachContact[]>(cacheKey, old =>
            old?.map(c => c.id === contact.id
                ? {
                    ...c,
                    status: values.tracking_status,
                    is_working: values.tracking_status === 'responded' ? values.is_working : null,
                    started_month: values.tracking_status === 'responded' && values.is_working ? values.started_month : null,
                    field_of_work: values.tracking_status === 'responded' && values.is_working ? values.field_of_work : null,
                    employment_type: values.tracking_status === 'responded' && values.is_working ? values.employment_type : null,
                    called_no_answer_at: values.tracking_status === 'responded' ? null : c.called_no_answer_at,
                    notes: values.notes ?? null,
                    last_responded_at: values.tracking_status === 'responded' ? nowIso : c.last_responded_at,
                }
                : c));
        try {
            await saveContactOutcome(contact, values);
            showToast('Contact status has been updated.', 'success');
            await callSession.advanceAfterAction(contact.id, 'answered');
        } catch (err) {
            if (previous) queryClient.setQueryData(cacheKey, previous);
            throw err;
        }
    }

    async function handleGoBackInCallMode() {
        await callSession.goBack(async entry => {
            if (entry.kind === 'skipped') return;
            const snap = callHistorySnapshotsRef.current.get(entry.id);
            if (!snap) return;
            const fullPayload = {
                status: snap.status,
                is_working: snap.is_working,
                started_month: snap.started_month,
                field_of_work: snap.field_of_work,
                employment_type: snap.employment_type,
                last_invited_at: snap.last_invited_at,
                last_responded_at: snap.last_responded_at,
                called_no_answer_at: snap.called_no_answer_at ?? null,
                call_attempts: snap.call_attempts ?? 0,
                notes: snap.notes ?? null,
            };
            const { error } = await supabase.from('outreach_contacts').update(fullPayload).eq('id', snap.id);
            if (error && isMissingColumnError(error)) {
                const { call_attempts: _a, ...legacyPayload } = fullPayload;
                const { error: retryErr } = await supabase.from('outreach_contacts').update(legacyPayload).eq('id', snap.id);
                if (retryErr) throw retryErr;
            } else if (error) {
                throw error;
            }
            queryClient.setQueryData<OutreachContact[]>(['outreach_contacts', snap.list_id], old =>
                old?.map(c => c.id === snap.id ? snap : c));
            showToast('Last call action undone', 'info');
        });
    }

    async function handleUpdatePhoneInCallMode(person: CallModePerson, nextPhone: string) {
        const { error } = await supabase.from('outreach_contacts').update({ phone: nextPhone }).eq('id', person.id);
        if (error) throw error;
        queryClient.setQueryData<OutreachContact[]>(['outreach_contacts', listId], old =>
            old?.map(c => c.id === person.id ? { ...c, phone: nextPhone } : c));
        showToast('Phone number updated', 'success');
    }

    function handleEmailSurveyInCallMode(person: CallModePerson) {
        if (!person.email?.trim() || !listId) return;
        void copySurveyAndOpenMailto({
            html: buildStatusEmailBodyHtml(`${window.location.origin}/status?list=${listId}`, undefined, 'outreach'),
            subject: buildStatusEmailSubject(undefined, 'outreach'),
            emails: [person.email],
            noun: 'contact',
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

    async function handleCopySurveyLink() {
        if (!listId) return;
        try {
            await navigator.clipboard?.writeText(`${window.location.origin}/status?list=${listId}`);
            setCopiedSurveyLink(true);
            showToast('Survey link copied', 'success');
            setTimeout(() => setCopiedSurveyLink(false), 1800);
        } catch {
            showToast('Could not copy survey link', 'error');
        }
    }

    const handleCopyCrmResponse = useCallback(async (e: React.MouseEvent, contact: OutreachContact) => {
        e.stopPropagation();
        if (!contact.email?.trim()) return;
        setCopyingCrmId(contact.id);
        const cacheKey = ['outreach_contacts', contact.list_id] as const;
        const previous = queryClient.getQueryData<OutreachContact[]>(cacheKey);
        try {
            const { data: es } = await supabase
                .from('employment_status')
                .select('is_working, started_month, field_of_work, employment_type, last_responded_at')
                .ilike('email', contact.email.trim())
                .maybeSingle();
            const isWorking = es ? es.is_working : (contact.crm_is_working ?? null);
            const patch = {
                status: 'responded' as const,
                is_working: isWorking,
                started_month: es?.started_month ?? null,
                field_of_work: es?.field_of_work ?? null,
                employment_type: es?.employment_type ?? null,
                last_responded_at: es?.last_responded_at ?? new Date().toISOString(),
                called_no_answer_at: null,
            };
            queryClient.setQueryData<OutreachContact[]>(cacheKey, old =>
                old?.map(c => c.id === contact.id ? { ...c, ...patch } : c));
            const { error } = await supabase
                .from('outreach_contacts')
                .update(patch)
                .eq('id', contact.id);
            if (error) throw error;
            showToast('Copied CRM response into this list', 'success');
        } catch (err) {
            if (previous) queryClient.setQueryData(cacheKey, previous);
            console.error(err);
            showToast('Could not copy CRM response', 'error');
        } finally {
            setCopyingCrmId(null);
        }
    }, [queryClient]);

    const toggleSelect = useCallback((id: string, shiftKey = false) => {
        const anchor = lastClickedIdRef.current;
        lastClickedIdRef.current = id;
        setSelectedIds(prev => toggleOutcomeSelection(prev, id, orderedIdsRef.current, anchor, shiftKey));
    }, []);

    const selectAll = useCallback(() => {
        const list = filteredRef.current;
        setSelectedIds(prev => {
            const allSelected = list.length > 0 && list.every(c => prev.has(c.id));
            const next = new Set(prev);
            list.forEach(c => {
                if (allSelected) next.delete(c.id);
                else next.add(c.id);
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

    const handleDialContact = useCallback((contact: OutreachContact, name: string, blockedByColleague: boolean) => {
        if (blockedByColleague) {
            void callSessionRef.current.requestRowClaim(contact.id, name, {
                onProceed: () => setLastDialedId(contact.id),
            });
            return;
        }
        setLastDialedId(contact.id);
        if (contact.status !== 'responded') {
            void callSessionRef.current.requestRowClaim(contact.id, name);
        }
    }, []);

    const handleEditContact = useCallback((contact: OutreachContact, name: string) => {
        setLastDialedId(prev => (prev === contact.id ? null : prev));
        if (contact.status !== 'responded') {
            void callSessionRef.current.requestRowClaim(contact.id, name, {
                trackAsEditClaim: true,
                onProceed: () => setEditing(contact),
            });
        } else {
            setEditing(contact);
        }
    }, []);

    const handleEditContactDetails = useCallback((contact: OutreachContact) => {
        setShowAddContact(false);
        setEditingDetails(contact);
    }, []);

    async function handleCreateList() {
        const name = (newListName || '').trim();
        if (!name) return;
        const { data, error } = await supabase.from('outreach_lists').insert({ name }).select('id').single();
        if (error) {
            showToast(error.code === '23505' ? 'A list with this name already exists' : 'Could not create the list', 'error');
            return;
        }
        setNewListName(null);
        await refetchLists();
        handleSelectList(data.id);
        showToast(`List "${name}" created`, 'success');
    }

    async function handleRenameList() {
        if (!activeList) return;
        const nextName = (renamingListName || '').trim();
        if (!nextName || nextName === activeList.name) {
            setRenamingListName(null);
            return;
        }
        const { error } = await supabase.from('outreach_lists').update({ name: nextName }).eq('id', activeList.id);
        if (error) {
            showToast(error.code === '23505' ? 'A list with this name already exists' : 'Could not rename the list', 'error');
            return;
        }
        setRenamingListName(null);
        await refetchLists();
        showToast(`Renamed list to "${nextName}"`, 'success');
    }

    async function handleDeleteList() {
        if (!activeList) return;
        const { name, id } = activeList;
        const { error } = await supabase.from('outreach_lists').delete().eq('id', id);
        if (error) {
            showToast('Could not delete the list', 'error');
            return;
        }
        setConfirmDeleteList(false);
        setListId(null);
        queryClient.removeQueries({ queryKey: ['outreach_contacts', id] });
        await refetchLists();
        showToast(`List "${name}" deleted`, 'success');
    }

    async function handleBulkClearNoAnswer() {
        const targets = selectedContacts.filter(c => !!c.called_no_answer_at);
        if (targets.length === 0 || !listId) return;
        const cacheKey = ['outreach_contacts', listId] as const;
        const targetIds = new Set(targets.map(c => c.id));
        const previous = queryClient.getQueryData<OutreachContact[]>(cacheKey);
        queryClient.setQueryData<OutreachContact[]>(cacheKey, old =>
            old?.map(c => targetIds.has(c.id) ? { ...c, called_no_answer_at: null } : c));
        setBulkAction('clearing');
        try {
            const { error } = await supabase
                .from('outreach_contacts')
                .update({ called_no_answer_at: null })
                .in('id', targets.map(c => c.id));
            if (error) throw error;
            showToast(`Cleared no-answer mark on ${targets.length} contact${targets.length === 1 ? '' : 's'}`, 'success');
            setSelectedIds(new Set());
        } catch (err) {
            if (previous) queryClient.setQueryData(cacheKey, previous);
            console.error(err);
            showToast('Could not clear no-answer marks', 'error');
        } finally {
            setBulkAction(null);
        }
    }

    async function handleBulkResetNotContacted() {
        if (selectedContacts.length === 0 || !listId) return;
        setConfirmBulkReset(false);
        const cacheKey = ['outreach_contacts', listId] as const;
        const ids = selectedContacts.map(c => c.id);
        const idSet = new Set(ids);
        const previous = queryClient.getQueryData<OutreachContact[]>(cacheKey);
        queryClient.setQueryData<OutreachContact[]>(cacheKey, old =>
            old?.map(c => idSet.has(c.id)
                ? {
                    ...c,
                    status: 'not_contacted',
                    is_working: null,
                    started_month: null,
                    field_of_work: null,
                    employment_type: null,
                    last_invited_at: null,
                    last_responded_at: null,
                    called_no_answer_at: null,
                }
                : c));
        setBulkAction('resetting');
        try {
            const { error } = await supabase
                .from('outreach_contacts')
                .update({
                    status: 'not_contacted',
                    is_working: null,
                    started_month: null,
                    field_of_work: null,
                    employment_type: null,
                    last_invited_at: null,
                    last_responded_at: null,
                    called_no_answer_at: null,
                })
                .in('id', ids);
            if (error) throw error;
            showToast(`Reset ${ids.length} contact${ids.length === 1 ? '' : 's'} to Not Contacted`, 'success');
            setSelectedIds(new Set());
        } catch (err) {
            if (previous) queryClient.setQueryData(cacheKey, previous);
            console.error(err);
            showToast('Could not reset contacts', 'error');
        } finally {
            setBulkAction(null);
        }
    }

    async function handleBulkRemoveFromList() {
        if (selectedContacts.length === 0 || !listId) return;
        setConfirmBulkRemove(false);
        const cacheKey = ['outreach_contacts', listId] as const;
        const ids = selectedContacts.map(c => c.id);
        const idSet = new Set(ids);
        const previous = queryClient.getQueryData<OutreachContact[]>(cacheKey);
        queryClient.setQueryData<OutreachContact[]>(cacheKey, old =>
            old?.filter(c => !idSet.has(c.id)));
        setBulkAction('removing');
        try {
            const { error } = await supabase.from('outreach_contacts').delete().in('id', ids);
            if (error) throw error;
            showToast(`Removed ${ids.length} contact${ids.length === 1 ? '' : 's'} from the list`, 'success');
            setSelectedIds(new Set());
        } catch (err) {
            if (previous) queryClient.setQueryData(cacheKey, previous);
            console.error(err);
            showToast('Could not remove selected contacts', 'error');
        } finally {
            setBulkAction(null);
        }
    }

    async function handleCopyEmails() {
        if (selectedIds.size === 0) return;
        const selectedAll = contacts.filter(c => selectedIds.has(c.id));
        try {
            const optedOut = await fetchOptedOutEmails(selectedAll.map(c => c.email));
            const { allowed, skippedOptedOut, skippedNoEmail } = partitionForSurvey(
                selectedAll,
                c => ({ email: c.email, tracking_status: c.status, is_working: c.is_working }),
                optedOut,
                { skipWorking: false },
            );
            const skippedCounts = {
                optedOut: skippedOptedOut.length,
                noEmail: skippedNoEmail.length,
            };
            if (allowed.length === 0) {
                showToast(formatAllSkippedMessage(skippedCounts, 'copied'), 'error');
                return;
            }
            await copyEligibleEmails(allowed.map(c => c.email), showToast, formatSkippedSummary(skippedCounts));
        } catch (err) {
            console.error(err);
            showToast('Could not copy the emails', 'error');
        }
    }

    async function moveSelectedToPending(openEmail: boolean) {
        if (selectedIds.size === 0 || !listId) return;
        setBulkAction(openEmail ? 'sending' : 'marking');
        const selectedAll = contacts.filter(c => selectedIds.has(c.id));
        const cacheKey = ['outreach_contacts', listId] as const;
        let previousForRollback: OutreachContact[] | undefined;

        try {
            // Skip people already working, unsubscribed, or missing an email address
            const optedOut = await fetchOptedOutEmails(selectedAll.map(c => c.email));
            const { allowed, skippedWorking, skippedOptedOut, skippedNoEmail } = partitionForSurvey(
                selectedAll,
                c => ({ email: c.email, tracking_status: c.status, is_working: c.is_working }),
                optedOut,
                { skipWorking: true },
            );
            const skippedCounts = {
                working: skippedWorking.length,
                optedOut: skippedOptedOut.length,
                noEmail: skippedNoEmail.length,
            };
            if (allowed.length === 0) {
                showToast(formatAllSkippedMessage(skippedCounts, openEmail ? 'sent' : 'updated'), 'error');
                return;
            }

            const snapshots = snapshotOutreachForPending(allowed);
            const allowedIds = new Set(allowed.map(c => c.id));
            previousForRollback = queryClient.getQueryData<OutreachContact[]>(cacheKey);
            const invitedAt = new Date().toISOString();
            queryClient.setQueryData<OutreachContact[]>(cacheKey, old =>
                old?.map(c => allowedIds.has(c.id) ? { ...c, status: 'pending', last_invited_at: invitedAt } : c));

            const { error: rpcError } = await supabase.rpc('mark_outreach_contacts_pending', {
                p_ids: allowed.map(c => c.id),
            });
            if (rpcError) throw rpcError;

            const undoAction = {
                label: 'Undo',
                onClick: () => {
                    void (async () => {
                        try {
                            await restoreOutreachFromPending(snapshots);
                            await refetchContacts();
                            showToast('Pending status undone', 'success');
                        } catch (undoErr) {
                            console.error(undoErr);
                            showToast('Could not undo pending status.', 'error');
                        }
                    })();
                },
            };
            const skippedText = formatSkippedSummary(skippedCounts);
            const toastOptions = { action: undoAction, duration: OUTCOME_UNDO_MS };

            if (openEmail) {
                await copySurveyAndOpenMailto({
                    // The link carries the list, so answers are saved to this list only
                    html: buildStatusEmailBodyHtml(`${window.location.origin}/status?list=${listId}`, undefined, 'outreach'),
                    subject: buildStatusEmailSubject(undefined, 'outreach'),
                    emails: allowed.map(c => c.email),
                    noun: 'contact',
                    skippedNoteText: skippedText,
                    showToast,
                    toastOptions,
                });
            } else {
                showToast(
                    `Marked ${allowed.length} contact(s) as pending${skippedText}`,
                    'success',
                    toastOptions,
                );
            }

            setSelectedIds(new Set());
            lastClickedIdRef.current = null;
        } catch (err) {
            if (previousForRollback) queryClient.setQueryData(cacheKey, previousForRollback);
            console.error(err);
            showToast(openEmail ? 'Failed to send status requests.' : 'Failed to mark contacts as pending.', 'error');
        } finally {
            setBulkAction(null);
        }
    }

    async function handleExport() {
        if (!activeList) return;
        setExporting(true);
        try {
            await exportOutreachListToExcel(activeList.name, filtered);
        } catch (err) {
            console.error(err);
            showToast('Export failed', 'error');
        } finally {
            setExporting(false);
        }
    }

    async function saveContactOutcome(contact: OutreachContact, values: OutcomeValues) {
        const { error } = await supabase
            .from('outreach_contacts')
            .update({
                status: values.tracking_status,
                is_working: values.is_working,
                started_month: values.started_month,
                field_of_work: values.field_of_work,
                employment_type: values.employment_type,
                ...(values.notes !== undefined ? { notes: values.notes } : {}),
                ...(values.tracking_status === 'responded'
                    ? { last_responded_at: new Date().toISOString(), called_no_answer_at: null }
                    : {}),
                ...(values.tracking_status === 'not_contacted'
                    ? { last_invited_at: null, last_responded_at: null }
                    : {}),
            })
            .eq('id', contact.id);
        if (error) throw error;
    }

    async function deleteContact(contact: OutreachContact) {
        const { error } = await supabase.from('outreach_contacts').delete().eq('id', contact.id);
        if (error) throw error;
        setSelectedIds(prev => {
            const next = new Set(prev);
            next.delete(contact.id);
            return next;
        });
        await refetchContacts();
        showToast(`${contact.first_name || contact.email || contact.phone || 'Contact'} removed from the list`, 'success');
    }

    if (listsLoading) {
        return (
            <div className="w-full flex items-center justify-center min-h-[40vh]">
                <Loader2 size={28} className="animate-spin text-brand-500" />
            </div>
        );
    }

    if (listsError) {
        return (
            <div className="bg-surface rounded-2xl border border-border-subtle p-6 flex items-start gap-3 text-sm">
                <AlertCircle size={18} className="text-red-400 shrink-0 mt-0.5" />
                <div>
                    <p className="font-semibold text-primary">External lists are not available yet</p>
                    <p className="text-muted mt-1">Run <code>supabase/61_outreach_lists.sql</code> in the Supabase SQL editor, then reload this page.</p>
                </div>
            </div>
        );
    }

    return (
        <div className={`space-y-3 md:space-y-4 ${selectedIds.size > 0 ? 'pb-24' : 'pb-8'}`}>
            {/* List picker */}
            <div className="bg-surface rounded-2xl border border-border-subtle shadow-card p-3 sm:p-3.5 flex flex-wrap items-center gap-2 sm:gap-3">
                <Users size={16} className="text-brand-500" />
                {lists.length <= MAX_LIST_TABS ? (
                    <div role="tablist" aria-label="Contact list" className="flex flex-wrap items-center gap-1">
                        {lists.map(l => (
                            <button
                                key={l.id}
                                type="button"
                                role="tab"
                                aria-selected={l.id === listId}
                                onClick={() => handleSelectList(l.id)}
                                className={`px-3 py-1.5 text-sm font-semibold rounded-lg transition-all ${
                                    l.id === listId
                                        ? 'bg-brand-500 text-white shadow-xs'
                                        : 'text-muted hover:text-primary bg-surface-elevated border border-border-subtle'
                                }`}
                            >
                                {l.name}
                            </button>
                        ))}
                    </div>
                ) : (
                    <select
                        value={listId ?? ''}
                        onChange={e => handleSelectList(e.target.value)}
                        aria-label="Contact list"
                        className="text-sm font-semibold bg-background border border-border-strong rounded-lg px-2.5 py-1.5 text-primary focus:outline-hidden focus:ring-2 focus:ring-brand-500/20"
                    >
                        {lists.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
                    </select>
                )}

                {newListName === null ? (
                    <button
                        type="button"
                        onClick={() => {
                            setRenamingListName(null);
                            setNewListName('');
                        }}
                        className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-muted hover:text-primary bg-surface-elevated border border-border-subtle rounded-lg transition-all cursor-pointer"
                    >
                        <Plus size={12} /> New list
                    </button>
                ) : (
                    <form
                        onSubmit={e => { e.preventDefault(); void handleCreateList(); }}
                        className="flex items-center gap-1.5"
                    >
                        <input
                            autoFocus
                            value={newListName}
                            onChange={e => setNewListName(e.target.value)}
                            onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); setNewListName(null); } }}
                            placeholder="List name"
                            aria-label="New list name"
                            className="text-sm bg-background border border-border-strong rounded-lg px-2.5 py-1.5 text-primary focus:outline-hidden focus:ring-2 focus:ring-brand-500/20 w-40"
                        />
                        <button type="submit" disabled={!newListName.trim()} className="px-2.5 py-1.5 text-xs font-bold text-white bg-brand-600 hover:bg-brand-500 rounded-lg disabled:opacity-50 cursor-pointer">Create</button>
                        <button type="button" onClick={() => setNewListName(null)} className="p-1.5 text-muted hover:text-primary cursor-pointer"><X size={14} /></button>
                    </form>
                )}

                {activeList && newListName === null && renamingListName === null && (
                    <>
                        <button
                            type="button"
                            onClick={() => setRenamingListName(activeList.name)}
                            title={`Rename "${activeList.name}"`}
                            className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-muted hover:text-primary bg-surface-elevated border border-border-subtle rounded-lg transition-all cursor-pointer"
                        >
                            <Pencil size={12} /> <span className="hidden sm:inline">Rename</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => setConfirmDeleteList(true)}
                            title={`Delete the list "${activeList.name}"`}
                            className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-muted hover:text-red-500 bg-surface-elevated border border-border-subtle hover:border-red-500/30 rounded-lg transition-all cursor-pointer"
                        >
                            <Trash2 size={12} /> <span className="hidden sm:inline">Delete list</span><span className="sm:hidden">Delete</span>
                        </button>
                    </>
                )}

                {activeList && renamingListName !== null && (
                    <form
                        onSubmit={e => { e.preventDefault(); void handleRenameList(); }}
                        className="flex items-center gap-1.5"
                    >
                        <input
                            autoFocus
                            value={renamingListName}
                            onChange={e => setRenamingListName(e.target.value)}
                            onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); setRenamingListName(null); } }}
                            placeholder="Rename list"
                            aria-label="Rename list"
                            className="text-sm bg-background border border-border-strong rounded-lg px-2.5 py-1.5 text-primary focus:outline-hidden focus:ring-2 focus:ring-brand-500/20 w-40"
                        />
                        <button type="submit" disabled={!renamingListName.trim()} className="px-2.5 py-1.5 text-xs font-bold text-white bg-brand-600 hover:bg-brand-500 rounded-lg disabled:opacity-50 cursor-pointer">Save</button>
                        <button type="button" onClick={() => setRenamingListName(null)} className="p-1.5 text-muted hover:text-primary cursor-pointer"><X size={14} /></button>
                    </form>
                )}

                <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 sm:ml-auto">
                    {activeList && (
                        <button
                            type="button"
                            onClick={() => { void handleCopySurveyLink(); }}
                            title="Copy direct status survey link for this list"
                            className="flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 text-xs font-semibold text-muted hover:text-primary bg-surface-elevated border border-border-subtle rounded-lg transition-all cursor-pointer"
                        >
                            {copiedSurveyLink ? <Check size={12} className="text-emerald-500" /> : <Link2 size={12} />}
                            <span className="hidden sm:inline">{copiedSurveyLink ? 'Link copied' : 'Copy survey link'}</span>
                            <span className="sm:hidden">{copiedSurveyLink ? 'Copied' : 'Link'}</span>
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={handleExport}
                        disabled={exporting || filtered.length === 0}
                        className="flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 text-xs font-semibold text-muted hover:text-primary bg-surface-elevated border border-border-subtle rounded-lg transition-all disabled:opacity-50 cursor-pointer"
                    >
                        {exporting ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />} Export<span className="hidden sm:inline"> Excel</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => {
                            setEditingDetails(null);
                            setShowAddContact(true);
                        }}
                        disabled={!activeList}
                        className="flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 text-xs font-semibold text-muted hover:text-primary bg-surface-elevated border border-border-subtle rounded-lg transition-all disabled:opacity-50 cursor-pointer"
                    >
                        <UserPlus size={12} /> Add<span className="hidden sm:inline"> person</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => setShowImport(true)}
                        disabled={!activeList}
                        className="flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 text-xs font-bold text-white bg-brand-600 hover:bg-brand-500 rounded-lg transition-all shadow-xs disabled:opacity-50 cursor-pointer"
                    >
                        <Upload size={12} /> Import<span className="hidden sm:inline"> from IRIS (Excel/CSV)</span>
                    </button>
                </div>
            </div>

            {/* Stats Row: compact horizontal swipe strip on phones, 2x2 / 4-col grid on md+ */}
            <div className="flex overflow-x-auto scrollbar-none snap-x snap-mandatory gap-2.5 -mx-1 px-1 pb-0.5 md:mx-0 md:px-0 md:pb-0 md:grid md:grid-cols-2 lg:grid-cols-4 md:gap-4 md:overflow-visible">
                <StatTile
                    label="Contacts"
                    icon={Users}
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
                            : displayStats.notContacted > 0
                                ? `${displayStats.notContacted} not contacted`
                                : undefined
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
                        placeholder="Name, email, phone, IRIS ID, field…"
                        aria-label="Search contacts"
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
                    <span className="hidden md:inline text-xs text-muted font-medium">
                        {filtered.length} of {contacts.length} contact{contacts.length !== 1 ? 's' : ''}
                    </span>
                    <div className="hidden md:flex items-center ml-auto">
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

                {contacts.length > 0 && selectedIds.size === 0 && (
                    <p className="hidden md:flex text-xs text-muted items-center gap-1.5">
                        <Mail size={12} className="shrink-0" />
                        Tick people in the list to email them the survey (Shift+click for a range). Click “Status” on a row to change it by hand.
                    </p>
                )}
                <div className="hidden md:flex flex-wrap items-center gap-x-3 gap-y-2">
                    <div className="flex flex-wrap gap-1" role="group" aria-label="Status filter">
                        {STATUS_FILTERS.map(({ value, label }) => (
                            <button
                                key={value}
                                type="button"
                                aria-pressed={filterStatus === value}
                                onClick={() => handleSelectStatus(value)}
                                className={`text-xs font-semibold px-2.5 py-1 rounded-full transition-all ${
                                    filterStatus === value
                                        ? 'bg-brand-500 text-white shadow-xs'
                                        : 'bg-surface-elevated text-muted hover:text-primary border border-border-subtle'
                                }`}
                            >
                                {label} ({statusCounts[value]})
                            </button>
                        ))}
                    </div>
                    <div className="flex flex-wrap gap-1" role="group" aria-label="Employment filter">
                        {EMPLOYMENT_FILTERS.map(({ value, label }) => (
                            <button
                                key={value}
                                type="button"
                                aria-pressed={filterEmployment === value}
                                onClick={() => handleSelectEmployment(value)}
                                className={`text-xs font-semibold px-2.5 py-1 rounded-full transition-all ${
                                    filterEmployment === value
                                        ? 'bg-brand-500 text-white shadow-xs'
                                        : 'bg-surface-elevated text-muted hover:text-primary border border-border-subtle'
                                }`}
                            >
                                {label}{value !== 'all' && ` (${employmentCounts[value]})`}
                            </button>
                        ))}
                    </div>
                    {hasActiveFilters && (
                        <button
                            type="button"
                            onClick={clearAllFilters}
                            className="text-xs text-muted hover:text-primary flex items-center gap-1 transition-colors cursor-pointer"
                        >
                            <X size={12} /> Clear filters
                        </button>
                    )}
                </div>

                {/* Secondary smart filters (Calls, CRM, Pending age, Follow-up, Contactability, Work type) */}
                <div className="hidden md:flex flex-wrap items-center gap-2">
                    {callsFilterApplicable && callCounts.all > 0 && (
                        <div className="flex flex-wrap gap-1" role="group" aria-label="Calls filter">
                            {CALL_FILTERS.map(({ value, label }) => (
                                <button
                                    key={value}
                                    type="button"
                                    aria-pressed={filterCall === value}
                                    onClick={() => setFilterCall(value)}
                                    className={`text-xs font-semibold px-2.5 py-1 rounded-full transition-all ${
                                        filterCall === value
                                            ? 'bg-brand-500 text-white shadow-xs'
                                            : 'bg-surface-elevated text-muted hover:text-primary border border-border-subtle'
                                    }`}
                                >
                                    {label}{value !== 'all' && ` (${callCounts[value]})`}
                                </button>
                            ))}
                        </div>
                    )}
                    <select
                        aria-label="Filter by CRM match"
                        value={filterCrm}
                        onChange={e => setFilterCrm(e.target.value as CrmFilter)}
                        className="text-xs bg-background border border-border-subtle rounded-lg px-2 py-1 text-primary focus:outline-hidden focus:ring-2 focus:ring-brand-500/20"
                    >
                        <option value="all">CRM: All</option>
                        <option value="in_crm">In CRM only</option>
                        <option value="external">External only</option>
                    </select>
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
                        title="Not working contacts last updated over 3 months ago"
                        className={`text-xs font-semibold px-2.5 py-1 rounded-full transition-all cursor-pointer ${
                            filterFollowUpDue
                                ? 'bg-brand-500 text-white shadow-xs'
                                : 'bg-surface-elevated text-muted hover:text-primary border border-border-subtle'
                        }`}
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

            {/* Table */}
            <div className="bg-surface rounded-2xl border border-border-subtle shadow-card overflow-hidden">
                {contactsLoading ? (
                    <div className="flex items-center justify-center py-16">
                        <Loader2 size={24} className="animate-spin text-brand-500" />
                    </div>
                ) : filtered.length === 0 ? (
                    <div className="text-center py-16 px-4">
                        <div className="w-16 h-16 bg-surface-elevated rounded-full flex items-center justify-center mx-auto mb-4">
                            <Users size={28} className="text-muted" />
                        </div>
                        <p className="text-lg font-semibold text-primary">{contacts.length === 0 ? 'This list is empty' : 'No contacts found'}</p>
                        <p className="text-sm text-muted mt-1">
                            {contacts.length === 0 ? 'Export the clients from IRIS to Excel and import the file, or add people one by one.' : 'Try adjusting your search or filter'}
                        </p>
                        {contacts.length === 0 && activeList && (
                            <div className="flex flex-wrap justify-center gap-2 mt-5">
                                <button
                                    onClick={() => setShowImport(true)}
                                    className="flex items-center gap-1.5 px-4 py-2 text-sm font-bold text-white bg-brand-600 hover:bg-brand-500 rounded-xl transition-all shadow-xs"
                                >
                                    <Upload size={14} /> Import Excel / CSV
                                </button>
                                <button
                                    onClick={() => {
                                        setEditingDetails(null);
                                        setShowAddContact(true);
                                    }}
                                    className="flex items-center gap-1.5 px-4 py-2 text-sm font-semibold text-primary bg-surface-elevated border border-border-subtle hover:border-border-strong rounded-xl transition-all"
                                >
                                    <UserPlus size={14} /> Add person
                                </button>
                            </div>
                        )}
                    </div>
                ) : (
                    <OutreachContactsTable
                        filtered={filtered}
                        totalCount={contacts.length}
                        isPhone={isPhone}
                        sort={sort}
                        onSort={setSort}
                        selectedIds={selectedIds}
                        callBusy={callBusy}
                        copiedEmailId={copiedEmailId}
                        copyingCrmId={copyingCrmId}
                        lastDialedId={lastDialedId}
                        optedOutSet={optedOutSet}
                        today={today}
                        getTargetClaim={callSession.claims.getTargetClaim}
                        claimsNowMs={callSession.claims.nowMs}
                        claimBusyId={callSession.claimBusyId}
                        onOpenStudentByEmail={onOpenStudentByEmail}
                        onSelectAll={selectAll}
                        onToggleSelect={toggleSelect}
                        onCopyRowEmail={handleCopyRowEmail}
                        onCopyCrmResponse={handleCopyCrmResponse}
                        onToggleCallMark={toggleCallMark}
                        onDialContact={handleDialContact}
                        onEditContact={handleEditContact}
                        onEditContactDetails={handleEditContactDetails}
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
                    totalCount={contacts.length}
                    noun="contact"
                    activeFilterCount={activeMobileFilters.length}
                    onClearAll={clearSheetFilters}
                    filterStatus={filterStatus}
                    onSelectStatus={handleSelectStatus}
                    statusCounts={statusCounts}
                    filterEmployment={filterEmployment}
                    onSelectEmployment={handleSelectEmployment}
                    workingCount={employmentCounts.working}
                    notWorkingCount={employmentCounts.not_working}
                    callsApplicable={callsFilterApplicable}
                    filterCall={filterCall}
                    onSelectCall={setFilterCall}
                    callCounts={callCounts}
                />
            )}

            {/* Bulk Action Bar */}
            <OutcomeBulkBar
                selectedItems={selectedBulkItems}
                busy={bulkAction !== null}
                busyLabel={
                    bulkAction === 'marking'
                        ? 'Marking…'
                        : bulkAction === 'sending'
                            ? 'Moving…'
                            : bulkAction === 'clearing'
                                ? 'Clearing…'
                                : bulkAction === 'resetting'
                                    ? 'Resetting…'
                                    : bulkAction === 'removing'
                                        ? 'Removing…'
                                        : undefined
                }
                eligibleSummary={bulkSurveyPreview}
                callableCount={selectedCallableIds.length}
                hasNoAnswerSelected={hasNoAnswerSelected}
                onCopyEmails={handleCopyEmails}
                onMarkPending={() => moveSelectedToPending(false)}
                onSendSurvey={() => moveSelectedToPending(true)}
                onCallSelected={() => { void callSession.startCallModeForIds(selectedCallableIds); }}
                onClearNoAnswer={() => { void handleBulkClearNoAnswer(); }}
                onResetNotContacted={() => setConfirmBulkReset(true)}
                onRemoveFromList={() => setConfirmBulkRemove(true)}
                onDeselect={id => setSelectedIds(prev => {
                    const next = new Set(prev);
                    next.delete(id);
                    return next;
                })}
                onClear={() => {
                    setSelectedIds(new Set());
                    lastClickedIdRef.current = null;
                }}
            />

            {editMount.mounted && shownEditing && (
                <OutcomeEditModal
                    key={`edit-${editMount.key}`}
                    isOpen={!!editing}
                    person={shownPerson ?? null}
                    onSave={values => saveContactOutcome(shownEditing, values)}
                    onDelete={() => deleteContact(shownEditing)}
                    deleteLabel="Remove from list"
                    onClose={() => {
                        callSession.releaseIfEditClaim(editing?.id);
                        setEditing(null);
                    }}
                    onSaved={() => {
                        callSession.releaseOnComplete(shownEditing.id);
                        refetchContacts();
                        showToast('Contact status has been updated.', 'success');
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
                    surveyUrl={listId ? `${window.location.origin}/status?list=${listId}` : undefined}
                    onOpenProfile={
                        currentCallContact?.in_crm && currentCallContact.email && onOpenStudentByEmail
                            ? () => onOpenStudentByEmail(currentCallContact.email)
                            : undefined
                    }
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

            {importMount.mounted && shownList && (
                <OutreachImportModal
                    key={`import-${importMount.key}`}
                    open={showImport && !!activeList}
                    listId={shownList.id}
                    listName={shownList.name}
                    existingEmails={existingEmails}
                    onClose={() => setShowImport(false)}
                    onImported={({ inserted, updated }) => {
                        refetchContacts();
                        showToast(`Added ${inserted} new, ${updated} already on the list`, 'success');
                    }}
                />
            )}

            {addContactMount.mounted && shownList && (
                <OutreachAddContactModal
                    key={`add-${addContactMount.key}`}
                    open={addContactOpen}
                    listId={shownList.id}
                    listName={shownList.name}
                    existingEmails={existingEmails}
                    editingContact={editingDetails ? shownEditingDetails : null}
                    onClose={() => {
                        setShowAddContact(false);
                        setEditingDetails(null);
                    }}
                    onAdded={({ name, alreadyOnList }) => {
                        refetchContacts();
                        showToast(
                            editingDetails
                                ? `Updated details for ${name}`
                                : alreadyOnList
                                    ? `${name} is already on the list — details updated`
                                    : `${name} added to the list`,
                            'success',
                        );
                    }}
                />
            )}

            {confirmDeleteListMount.mounted && (
                <ConfirmDialog
                    key={`del-list-${confirmDeleteListMount.key}`}
                    open={confirmDeleteList && !!activeList}
                    title="Delete this list?"
                    message={activeList
                        ? `"${activeList.name}" and all ${contacts.length} ${contacts.length === 1 ? 'person' : 'people'} on it, with their answers, will be deleted. This can't be undone.`
                        : ''}
                    confirmLabel="Delete list"
                    onConfirm={handleDeleteList}
                    onCancel={() => setConfirmDeleteList(false)}
                />
            )}

            {confirmBulkResetMount.mounted && (
                <ConfirmDialog
                    key={`bulk-reset-${confirmBulkResetMount.key}`}
                    open={confirmBulkReset}
                    title="Reset to Not Contacted?"
                    message={`Reset ${selectedContacts.length} selected contact${selectedContacts.length === 1 ? '' : 's'} back to Not Contacted? Their recorded employment outcome and survey timestamps will be cleared.`}
                    confirmLabel="Reset"
                    variant="danger"
                    onConfirm={() => { void handleBulkResetNotContacted(); }}
                    onCancel={() => setConfirmBulkReset(false)}
                />
            )}

            {confirmBulkRemoveMount.mounted && (
                <ConfirmDialog
                    key={`bulk-remove-${confirmBulkRemoveMount.key}`}
                    open={confirmBulkRemove}
                    title="Remove selected contacts?"
                    message={`Remove ${selectedContacts.length} selected contact${selectedContacts.length === 1 ? '' : 's'} from "${activeList?.name ?? 'this list'}"? This can't be undone.`}
                    confirmLabel="Remove"
                    variant="danger"
                    onConfirm={() => { void handleBulkRemoveFromList(); }}
                    onCancel={() => setConfirmBulkRemove(false)}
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

type OutreachClaimGetter = ReturnType<typeof useOutcomeCallSession>['claims']['getTargetClaim'];
type OutreachClaimState = ReturnType<OutreachClaimGetter>;

interface OutreachContactsTableProps {
    filtered: OutreachContact[];
    totalCount: number;
    isPhone: boolean;
    sort: OutcomeSort | null;
    onSort: (next: OutcomeSort | null) => void;
    selectedIds: Set<string>;
    callBusy: Set<string>;
    copiedEmailId: string | null;
    copyingCrmId: string | null;
    lastDialedId: string | null;
    optedOutSet: Set<string>;
    today: string;
    getTargetClaim: OutreachClaimGetter;
    claimsNowMs: number;
    claimBusyId: string | null;
    onOpenStudentByEmail?: (email: string) => void;
    onSelectAll: () => void;
    onToggleSelect: (id: string, shiftKey?: boolean) => void;
    onCopyRowEmail: (e: React.MouseEvent, id: string, email: string) => Promise<void>;
    onCopyCrmResponse: (e: React.MouseEvent, contact: OutreachContact) => Promise<void>;
    onToggleCallMark: (contact: OutreachContact) => Promise<void>;
    onDialContact: (contact: OutreachContact, name: string, blockedByColleague: boolean) => void;
    onEditContact: (contact: OutreachContact, name: string) => void;
    onEditContactDetails: (contact: OutreachContact) => void;
    onReleaseClaim: (id: string) => void;
    onRequestRowClaim: (id: string, name: string) => void;
    onToggleRowCalling: (id: string, name: string) => void;
}

const OutreachContactsTable = memo(function OutreachContactsTable({
    filtered,
    totalCount,
    isPhone,
    sort,
    onSort,
    selectedIds,
    callBusy,
    copiedEmailId,
    copyingCrmId,
    lastDialedId,
    optedOutSet,
    today,
    getTargetClaim,
    claimsNowMs,
    claimBusyId,
    onOpenStudentByEmail,
    onSelectAll,
    onToggleSelect,
    onCopyRowEmail,
    onCopyCrmResponse,
    onToggleCallMark,
    onDialContact,
    onEditContact,
    onEditContactDetails,
    onReleaseClaim,
    onRequestRowClaim,
    onToggleRowCalling,
}: OutreachContactsTableProps) {
    const getItemKey = useCallback((index: number) => filtered[index]?.id ?? index, [filtered]);
    const estimateSize = useCallback(() => (isPhone ? 156 : 78), [isPhone]);
    const { listRef, virtualized, virtualItems, paddingTop, paddingBottom, measureElement } = usePageVirtualizer({
        count: filtered.length,
        estimateSize,
        getItemKey,
        overscan: 6,
    });

    const allSelected = useMemo(
        () => filtered.length > 0 && filtered.every(c => selectedIds.has(c.id)),
        [filtered, selectedIds],
    );
    const colSpan = isPhone ? 2 : 7;

    const renderRow = (contact: OutreachContact, index?: number) => {
        const claimState = getTargetClaim(contact.id);
        return (
            <OutreachContactRow
                key={contact.id}
                contact={contact}
                isPhone={isPhone}
                sortKey={sort?.key ?? null}
                isSelected={selectedIds.has(contact.id)}
                isJustDialed={lastDialedId === contact.id}
                isOptedOut={optedOutSet.has(normalizeEmail(contact.email))}
                isCopiedEmail={copiedEmailId === contact.id}
                isCopyingCrm={copyingCrmId === contact.id}
                isCallBusy={callBusy.has(contact.id)}
                isClaimBusy={claimBusyId === contact.id}
                claimState={claimState}
                claimsNowMs={claimState.claim ? claimsNowMs : 0}
                today={today}
                onOpenStudentByEmail={onOpenStudentByEmail}
                onToggleSelect={onToggleSelect}
                onCopyRowEmail={onCopyRowEmail}
                onCopyCrmResponse={onCopyCrmResponse}
                onToggleCallMark={onToggleCallMark}
                onDialContact={onDialContact}
                onEditContact={onEditContact}
                onEditContactDetails={onEditContactDetails}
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
                                aria-label="Select all"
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
                                        variant="lists"
                                        sort={sort}
                                        onChange={onSort}
                                    />
                                </div>
                            </th>
                        ) : (
                            <>
                                <SortHeader label="Contact" column="name" sort={sort} onSort={onSort} />
                                <SortHeader label="IRIS ID" column="ref" sort={sort} onSort={onSort} className="hidden md:table-cell" />
                                <SortHeader label="Tracking" column="tracking" sort={sort} onSort={onSort} />
                                <SortHeader label="Employment" column="employment" sort={sort} onSort={onSort} />
                                <SortHeader label="Updated" column="updated" sort={sort} onSort={onSort} className="hidden lg:table-cell" />
                                <th className="py-3 px-4 text-right text-xs font-semibold text-muted uppercase tracking-wider">Actions</th>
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
                        filtered.map(contact => renderRow(contact))
                    )}
                </tbody>
            </table>
        </div>
    );
});

interface OutreachContactRowProps {
    contact: OutreachContact;
    isPhone: boolean;
    sortKey: OutcomeSort['key'] | null;
    isSelected: boolean;
    isJustDialed: boolean;
    isOptedOut: boolean;
    isCopiedEmail: boolean;
    isCopyingCrm: boolean;
    isCallBusy: boolean;
    isClaimBusy: boolean;
    claimState: OutreachClaimState;
    claimsNowMs: number;
    today: string;
    onOpenStudentByEmail?: (email: string) => void;
    onToggleSelect: (id: string, shiftKey?: boolean) => void;
    onCopyRowEmail: (e: React.MouseEvent, id: string, email: string) => Promise<void>;
    onCopyCrmResponse: (e: React.MouseEvent, contact: OutreachContact) => Promise<void>;
    onToggleCallMark: (contact: OutreachContact) => Promise<void>;
    onDialContact: (contact: OutreachContact, name: string, blockedByColleague: boolean) => void;
    onEditContact: (contact: OutreachContact, name: string) => void;
    onEditContactDetails: (contact: OutreachContact) => void;
    onReleaseClaim: (id: string) => void;
    onRequestRowClaim: (id: string, name: string) => void;
    onToggleRowCalling: (id: string, name: string) => void;
    measureRef?: (node: Element | null) => void;
    dataIndex?: number;
}

const OutreachContactRow = memo(function OutreachContactRow({
    contact,
    isPhone,
    sortKey,
    isSelected,
    isJustDialed,
    isOptedOut,
    isCopiedEmail,
    isCopyingCrm,
    isCallBusy,
    isClaimBusy,
    claimState,
    claimsNowMs,
    today,
    onOpenStudentByEmail,
    onToggleSelect,
    onCopyRowEmail,
    onCopyCrmResponse,
    onToggleCallMark,
    onDialContact,
    onEditContact,
    onEditContactDetails,
    onReleaseClaim,
    onRequestRowClaim,
    onToggleRowCalling,
    measureRef,
    dataIndex,
}: OutreachContactRowProps) {
    const displayName = fullName(contact) || contact.email || contact.phone || 'contact';
    const initials = `${contact.first_name?.[0] || contact.email?.[0] || ''}${contact.last_name?.[0] || ''}`.toUpperCase();
    const sentDays = contact.status === 'pending' ? sentAgeDays(contact.last_invited_at, today) : null;
    const crmRespondedUnsynced = contact.in_crm && contact.crm_outcome_status === 'responded' && contact.status !== 'responded';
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
                onToggleSelect(contact.id, e.shiftKey);
            }}
            className={`border-b border-border-subtle/50 transition-colors cursor-pointer ${rowHighlight}`}
        >
            <td className="py-3 pl-3 pr-1.5 sm:px-4 align-top sm:align-middle" onClick={e => e.stopPropagation()}>
                <input
                    type="checkbox"
                    checked={isSelected}
                    onChange={e => onToggleSelect(contact.id, Boolean((e.nativeEvent as MouseEvent).shiftKey))}
                    aria-label={`Select ${fullName(contact) || contact.email || 'contact'}`}
                    className="mt-1.5 sm:mt-0 rounded-sm border-border-strong text-brand-500 focus:ring-brand-500/50 cursor-pointer"
                />
            </td>
            <td className="py-3 pl-1.5 pr-3 sm:px-4">
                <div className="flex items-start sm:items-center gap-2.5 sm:gap-3">
                    <div className={`w-8 h-8 bg-linear-to-br ${getAvatarGradient(contact.id)} rounded-full flex items-center justify-center text-white text-xs font-bold shrink-0 mt-0.5 sm:mt-0`}>
                        {initials || '?'}
                    </div>
                    <div className="min-w-0 flex-1">
                        <div className="font-semibold text-primary text-[13px] flex items-center flex-wrap gap-1.5 min-w-0">
                            <span className="truncate">{fullName(contact) || '—'}</span>
                            {contact.in_crm && (
                                onOpenStudentByEmail && contact.email ? (
                                    <button
                                        type="button"
                                        onClick={e => {
                                            e.stopPropagation();
                                            onOpenStudentByEmail(contact.email);
                                        }}
                                        title="Open student card in CRM"
                                        className="text-xs font-bold px-1.5 py-0.5 rounded-full bg-completed/15 text-status-completed hover:bg-completed/25 hover:underline transition-colors cursor-pointer shrink-0"
                                    >
                                        In CRM
                                    </button>
                                ) : (
                                    <span
                                        title="The same email is also a student in the CRM"
                                        className="text-xs font-bold px-1.5 py-0.5 rounded-full bg-completed/15 text-status-completed shrink-0"
                                    >
                                        In CRM
                                    </span>
                                )
                            )}
                            {crmRespondedUnsynced && (
                                <button
                                    type="button"
                                    disabled={isCopyingCrm}
                                    onClick={e => { void onCopyCrmResponse(e, contact); }}
                                    title={`Already responded in CRM (${contact.crm_is_working ? 'Working' : 'Not working'}). Click to copy response into this list.`}
                                    className="inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 hover:bg-emerald-500/25 transition-colors cursor-pointer shrink-0"
                                >
                                    {isCopyingCrm
                                        ? <Loader2 size={10} className="animate-spin" />
                                        : <ArrowDownToLine size={10} />}
                                    <span>CRM: {contact.crm_is_working ? 'Working' : 'Not working'} · Copy</span>
                                </button>
                            )}
                            {contact.notes?.trim() && (
                                <span
                                    title={contact.notes}
                                    className="inline-flex items-center gap-0.5 text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-surface-elevated border border-border-subtle text-muted max-w-[140px] truncate"
                                >
                                    <StickyNote size={10} className="shrink-0" aria-hidden />
                                    <span className="truncate">{contact.notes}</span>
                                </span>
                            )}
                            {claimState.claim && !(isPhone && isJustDialed && claimState.isMine) && (
                                <span className="inline-flex">
                                    <CallClaimBadge
                                        claim={claimState.claim}
                                        isMine={claimState.isMine}
                                        nowMs={claimsNowMs}
                                        onRelease={claimState.isMine ? () => onReleaseClaim(contact.id) : undefined}
                                        onTakeOver={claimState.isOther ? () => onRequestRowClaim(contact.id, displayName) : undefined}
                                    />
                                </span>
                            )}
                            {isPhone && isJustDialed && (
                                <span className="shrink-0 text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                                    Just called
                                </span>
                            )}
                        </div>
                        {contact.email && (
                            <div className="flex items-center gap-1 min-w-0 group/email">
                                <p className="text-xs text-muted truncate">{contact.email}</p>
                                <button
                                    type="button"
                                    onClick={e => { void onCopyRowEmail(e, contact.id, contact.email); }}
                                    title="Copy email"
                                    aria-label={`Copy email for ${displayName}`}
                                    className="opacity-0 group-hover/email:opacity-100 focus:opacity-100 p-0.5 rounded text-muted hover:text-primary transition-opacity cursor-pointer shrink-0"
                                >
                                    {isCopiedEmail
                                        ? <Check size={11} className="text-emerald-500" />
                                        : <Copy size={11} />}
                                </button>
                            </div>
                        )}
                        {(contact.phone?.trim() || !contact.email?.trim() || isOptedOut) && (
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-0.5">
                                <PhoneLink
                                    phone={contact.phone}
                                    blockedByColleague={claimState.isOther}
                                    onInteract={() => {
                                        if (contact.status !== 'responded') {
                                            onRequestRowClaim(contact.id, displayName);
                                        }
                                    }}
                                />
                                <EmailStatusBadges email={contact.email} optedOut={isOptedOut} />
                            </div>
                        )}
                        {isPhone && (contact.external_ref || contact.last_responded_at || (contact.status === 'pending' && contact.last_invited_at)) && (
                            <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                                {contact.external_ref && (
                                    <span className={`text-[11px] font-mono px-2 py-0.5 rounded-full bg-surface-elevated border border-border-subtle ${sortKey === 'ref' ? 'text-primary font-semibold' : 'text-muted'}`}>
                                        {contact.external_ref}
                                    </span>
                                )}
                                {contact.last_responded_at && (
                                    <span className={`text-[11px] tabular-nums ${sortKey === 'updated' ? 'text-primary font-medium' : 'text-muted'}`}>
                                        Updated {formatDisplayDate(contact.last_responded_at)}
                                    </span>
                                )}
                                {contact.status === 'pending' && contact.last_invited_at && (
                                    <span className="text-[11px] text-muted tabular-nums">
                                        Sent {formatDisplayDate(contact.last_invited_at)}{sentDays !== null && sentDays > 0 ? ` · ${sentDays}d ago` : ''}
                                    </span>
                                )}
                            </div>
                        )}
                        {isPhone && (
                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                                <TrackingBadge status={contact.status} />
                                {(contact.status === 'responded' || contact.is_working !== null) && (
                                    <EmploymentBadge status={contact.status} row={contact} />
                                )}
                            </div>
                        )}
                    </div>
                </div>

                {isPhone && (
                    <MobileRowActions
                        name={displayName}
                        phone={contact.phone}
                        status={contact.status}
                        calledAt={contact.called_no_answer_at}
                        callBusy={isCallBusy}
                        blockedByColleague={claimState.isOther}
                        onDial={() => onDialContact(contact, displayName, claimState.isOther)}
                        onToggleNoAnswer={() => { void onToggleCallMark(contact); }}
                        onEdit={() => onEditContact(contact, displayName)}
                    />
                )}
            </td>
            {!isPhone && (
                <>
                    <td className="py-3 px-4 hidden md:table-cell">
                        <span className="text-xs text-muted">{contact.external_ref || '—'}</span>
                    </td>
                    <td className="py-3 px-4">
                        <TrackingBadge status={contact.status} />
                        {contact.status === 'pending' && contact.last_invited_at && (
                            <p className="text-xs text-muted mt-0.5 tabular-nums">
                                Sent {formatDisplayDate(contact.last_invited_at)}
                                {sentDays !== null && sentDays > 0 && (
                                    <span className={sentDays >= 14 ? 'text-status-requested font-semibold' : ''}>
                                        {' · '}{sentDays}d ago
                                    </span>
                                )}
                            </p>
                        )}
                        {contact.status !== 'responded' && (
                            <div className="mt-1 flex flex-wrap items-center gap-1.5">
                                <CallMarkButton status={contact.status} calledAt={contact.called_no_answer_at} busy={isCallBusy} onToggle={() => onToggleCallMark(contact)} name={displayName} />
                                {(contact.call_attempts ?? 0) > 0 && (
                                    <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-surface-elevated border border-border-subtle text-muted tabular-nums">
                                        #{contact.call_attempts}
                                    </span>
                                )}
                            </div>
                        )}
                    </td>
                    <td className="py-3 px-4">
                        <EmploymentBadge status={contact.status} row={contact} />
                        {contact.status === 'responded' && contact.is_working && contact.started_month && (
                            <p className="text-xs text-muted mt-0.5">
                                Since {formatLocalDate(new Date(`${contact.started_month}-01T12:00:00`), { month: 'short', year: 'numeric' }, 'en-GB')}
                            </p>
                        )}
                    </td>
                    <td className="py-3 px-4 hidden lg:table-cell">
                        <span className="text-xs text-muted">
                            {contact.last_responded_at ? formatDisplayDate(contact.last_responded_at) : '—'}
                        </span>
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1.5">
                            {(contact.status !== 'responded' || claimState.claim) && (
                                <CallingToggleButton
                                    name={displayName}
                                    isMine={claimState.isMine}
                                    colleagueClaim={claimState.isOther ? claimState.claim : null}
                                    busy={isClaimBusy}
                                    onToggle={() => onToggleRowCalling(contact.id, displayName)}
                                />
                            )}
                            <button
                                type="button"
                                onClick={e => {
                                    e.stopPropagation();
                                    onEditContactDetails(contact);
                                }}
                                className="inline-flex items-center justify-center p-1.5 text-muted hover:text-primary bg-surface-elevated/60 hover:bg-surface-elevated border border-border-subtle rounded-lg transition-colors cursor-pointer"
                                title="Edit contact details (name, email, phone, IRIS ID, notes)"
                                aria-label={`Edit details for ${displayName}`}
                            >
                                <UserCog size={13} />
                            </button>
                            <button
                                type="button"
                                onClick={e => {
                                    e.stopPropagation();
                                    onEditContact(contact, displayName);
                                }}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-muted hover:text-brand-500 bg-surface-elevated/60 hover:bg-surface-elevated border border-border-subtle rounded-lg transition-colors cursor-pointer"
                                title="Change status or remove from the list"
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
