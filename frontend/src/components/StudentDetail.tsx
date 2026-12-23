import { Suspense, useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';
import { lazyWithRetry } from '../lib/lazyWithRetry';
import { useApproveCompletion, useRejectCompletion } from '../hooks/useApprovals';
import { X, Edit2, Pencil, Trash2, UserPlus, Mail, MailX, Phone, MapPin, Calendar, Clock, CheckSquare, Check, Loader2, ExternalLink, GitMerge, Copy, MessageSquare, Navigation, House, Mailbox, Link2, AlertTriangle, Star, ChevronLeft, ChevronRight, Globe, Plus, FileText, Hash } from 'lucide-react';
import { Student, getAvatarGradient, cleanVariant, fullName, type EnrollmentStatus, type EmploymentStatusRow } from '../lib/types';
import { changeEnrollmentStatus, enrollmentStatusRank, restoreEnrollments, ENROLLMENT_STATUS_ORDER } from '../lib/enrollmentStatus';
import { formatPhoneDisplay, formatPhoneForWhatsApp, formatPhoneForCall, formatGoogleMapsUrl, formatStudentContactSummary, normalizePhone, formatEircode, safeIrisUrl } from '../lib/contactUtils';
import { emailProblem } from '../lib/emailValidation';
import { formatDateLongWithWeekday, todayISO, formatDisplayDate, formatLocalDate, formatShortDate } from '../lib/dateUtils';
import { COURSE_SESSIONS_QUERY_KEY, useCourseSessions } from '../hooks/useCourseSessions';
import { useStudentFlags } from '../hooks/useStudentFlags';
import { listEmailOptOutsSafe, normalizeEmail, optInEmail } from '../lib/emailOptOut';
import { formatTimeRange, hasDayOverrides, sessionDays, sessionForEnrollment, sessionHasSchedule, sessionTooltip, type CourseSession } from '../lib/courseSessions';
import { STATUS_CONFIG } from '../lib/statusConfig';
import DialogLayer from './ui/DialogLayer';
import StudentEnrollmentConfirm from './StudentEnrollmentConfirm';
import MergeModal from './MergeModal';
import ConfirmDialog from './ConfirmDialog';
import StudentFlagModal from './EnrollmentBoard/StudentFlagModal';
import { CalendarPanel, DateInput } from './ui/DatePicker';

const StudentDocumentModal = lazyWithRetry(() => import('./StudentDocumentModal'));
import { notify, showToast } from '../lib/toast';
import type { NavigateFn } from '../lib/navigation';
import type { TodoDraftSeed } from './Todos/TodoQuickAdd';
import { errorMessage } from '../lib/errors';
import { refreshCachedEnrollments } from '../lib/enrollmentCache';
import { fetchStudent, patchStudent } from '../lib/students';
import { applyStudentChange, studentRecordKey } from '../lib/studentCache';
import { TrackingBadge, EmploymentBadge, CallMarkButton } from './OutcomeBadges';
import AreaBadge from './AreaBadge';
import StudentAreaRow from './StudentAreaRow';
import EligibilityBadge from './EligibilityBadge';
import StudentEligibilityRow from './StudentEligibilityRow';
import { studentEligibilityReason } from '../lib/eligibility';
import OutcomeEditModal, { type OutcomeValues } from './OutcomeEditModal';
import { setGraduateCallMark, callMarkErrorMessage } from '../lib/callMark';
import { useDialogMount, useLastPresent } from '../hooks/usePresence';
import { UNDO_TOAST_MS } from '../lib/statusUndo';
import type { GraduateRow } from '../hooks/useOutcomes';
import type { AdminTodo } from '../lib/todos';

const EMPTY_OUTCOME = { is_working: null, employment_type: null, field_of_work: null };

/** How the saved-field toast names each field */
const FIELD_LABELS: Record<string, string> = { email: 'Email', phone: 'Phone', address: 'Address', eircode: 'Eircode', dob: 'Date of birth', iris_id: 'IRIS ID' };

function formatStartedMonth(value: string): string {
    const d = new Date(`${value}-01T12:00:00`);
    if (Number.isNaN(d.getTime())) return value;
    return formatLocalDate(d, { month: 'short', year: 'numeric' }, 'en-GB');
}

function formatAge(dob: string | null | undefined): string | null {
    if (!dob) return null;
    const d = new Date(`${dob.slice(0, 10)}T12:00:00`);
    if (Number.isNaN(d.getTime())) return null;
    const now = new Date();
    let age = now.getFullYear() - d.getFullYear();
    const m = now.getMonth() - d.getMonth();
    if (m < 0 || (m === 0 && now.getDate() < d.getDate())) age--;
    return age >= 0 && age < 130 ? `${age} yrs` : null;
}

interface Enrollment {
    id: string;
    student_id: string;
    status: EnrollmentStatus;
    course_variant: string | null;
    notes?: string | null;
    is_priority?: boolean | null;
    response_days?: number | null;
    created_at: string;
    confirmed_date: string | null;
    confirmed_at: string | null;
    invited_date: string | null;
    invited_dates: string[] | null;
    invited_at: string | null;
    completed_date?: string | null;
    completed_at?: string | null;
    pending_completion_date?: string | null;
    completion_request_status?: string | null;
    completion_requested_at?: string | null;
    completion_requested_by?: string | null;
    completion_rejection_reason?: string | null;
    course_id: string;
    courses: { name: string } | null;
}

interface Props {
    /** False while it animates out (the parent keeps it mounted with the last student) */
    open?: boolean;
    /** The record the card opens with; it then shows the stored one, kept current (see below) */
    student: Student;
    onClose: () => void;
    /** Gets the card's current record, so the form never starts from values edited since */
    onEdit?: (student: Student) => void;
    onDelete?: () => void;
    onEnroll?: () => void;
    onStudentUpdated?: (student: Student) => void;
    onNavigate?: NavigateFn;
    /** Opens the global Quick To-Do modal without navigating away */
    onQuickTodo?: (seed?: Omit<TodoDraftSeed, 'key'>) => void;
    /** Optional Prev / Next navigation when opened from a list (also bound to J / K) */
    onPrev?: () => void;
    onNext?: () => void;
    navLabel?: string;
}

// ─── Inline Editable Field ──────────────────────────────────
function InlineEditField({
    value,
    displayValue,
    field,
    studentId,
    type = 'text',
    icon,
    label,
    onSaved,
    onCopy,
    onError,
    extraActions,
}: {
    value: string;
    displayValue?: string;
    field: string;
    studentId: string;
    type?: string;
    icon: React.JSX.Element;
    label: string;
    /** `row`: the stored record as the database returned it after the write */
    onSaved: (field: string, value: string, row: Student | null, previousValue: string) => void;
    onCopy: (value: string, label: string) => void;
    onError?: (message: string) => void;
    extraActions?: React.ReactNode;
}) {
    const [editing, setEditing] = useState(false);
    const [editValue, setEditValue] = useState(value);
    const [saving, setSaving] = useState(false);
    const [validationError, setValidationError] = useState<string | null>(null);
    // Enter saves and then the input blurs — guard so the same edit is never written twice
    const savingRef = useRef(false);

    // Keep state in sync with external value prop changes
    useEffect(() => {
        setEditValue(value);
        setValidationError(null);
    }, [value]);

    async function handleSave(next = editValue) {
        if (savingRef.current) return;
        if (next.trim() === value.trim()) {
            setEditValue(value);
            setValidationError(null);
            setEditing(false);
            return;
        }
        savingRef.current = true;
        setSaving(true);
        setValidationError(null);

        let cleanValue = next.trim();
        if (field === 'phone') {
            cleanValue = normalizePhone(next);
        } else if (field === 'email') {
            cleanValue = next.trim().toLowerCase();
            if (cleanValue) {
                const problem = emailProblem(cleanValue);
                if (problem) {
                    setValidationError(problem);
                    onError?.(problem);
                    savingRef.current = false;
                    setSaving(false);
                    return;
                }
            }
        } else if (field === 'eircode') {
            cleanValue = cleanValue ? formatEircode(cleanValue) : '';
        }

        try {
            const patch = field === 'iris_id'
                ? { iris_id: cleanValue || null, iris_url: null }
                : { [field]: cleanValue || null };
            const row = await patchStudent(studentId, patch);
            onSaved(field, cleanValue, row, value);
            setEditing(false);
        } catch (err) {
            const msg = errorMessage(err);
            onError?.(/already exists|duplicate|unique/i.test(msg)
                ? `Another student already uses this ${label.toLowerCase()}`
                : `Failed to update ${label.toLowerCase()}`);
            setEditValue(value);
            setEditing(false);
        } finally {
            savingRef.current = false;
            setSaving(false);
        }
    }

    function handleKeyDown(e: React.KeyboardEvent) {
        if (e.key === 'Enter') {
            e.preventDefault();
            handleSave();
        }
        if (e.key === 'Escape') {
            // Cancel the edit only — don't let the drawer close
            e.preventDefault();
            e.stopPropagation();
            setEditValue(value);
            setEditing(false);
        }
    }

    if (editing && type === 'date') {
        return (
            // eslint-disable-next-line jsx-a11y-x/no-static-element-interactions -- catches Escape/Enter bubbling from child date picker buttons
            <div className="p-2.5 rounded-xl bg-brand-500/5 border border-brand-500/20" onKeyDown={handleKeyDown}>
                <div className="flex items-center gap-3 mb-2">
                    <span className="text-brand-500 shrink-0">{icon}</span>
                    <p className="flex-1 text-xs text-muted font-medium">{label}</p>
                    {saving ? (
                        <Loader2 size={14} className="animate-spin text-brand-500" />
                    ) : (
                        <button onClick={() => setEditing(false)} className="p-1 text-muted hover:text-primary rounded-sm transition-all" title="Cancel">
                            <X size={14} />
                        </button>
                    )}
                </div>
                <CalendarPanel mode="date" value={editValue} max={todayISO()} onChange={handleSave} className="bg-surface" />
            </div>
        );
    }

    if (editing) {
        return (
            <div className={`flex items-center gap-3 p-2.5 rounded-xl border ${validationError ? 'bg-danger/5 border-danger/40' : 'bg-brand-500/5 border-brand-500/20'}`}>
                <span className={validationError ? 'text-status-rejected shrink-0' : 'text-brand-500 shrink-0'}>{icon}</span>
                <div className="flex-1 min-w-0">
                    <p className="text-xs text-muted font-medium mb-1">{label}</p>
                    <input
                        type={type}
                        value={editValue}
                        onChange={e => {
                            setEditValue(e.target.value);
                            if (validationError) setValidationError(null);
                        }}
                        onKeyDown={handleKeyDown}
                        onBlur={() => handleSave()}
                        autoFocus
                        className="w-full text-sm text-primary bg-transparent border-none outline-hidden p-0"
                    />
                    {validationError && (
                        <p className="text-[11px] text-status-rejected mt-1" role="alert">{validationError}</p>
                    )}
                </div>
                {saving ? (
                    <Loader2 size={14} className="animate-spin text-brand-500 shrink-0" />
                ) : (
                    <button
                        type="button"
                        onClick={() => handleSave()}
                        className="p-1 text-brand-500 hover:bg-brand-500/10 rounded-sm transition-all shrink-0"
                    >
                        <Check size={14} />
                    </button>
                )}
            </div>
        );
    }

    return (
        <div className="flex items-center gap-3 p-2.5 rounded-xl hover:bg-surface transition-all group">
            <button
                type="button"
                className="flex items-center gap-3 flex-1 min-w-0 text-left cursor-pointer"
                onClick={() => {
                    if (value) {
                        onCopy(displayValue || value, label);
                    }
                }}
                title="Click to copy to clipboard"
            >
                <span className="text-muted">{icon}</span>
                <span className="flex-1 min-w-0">
                    <span className="block text-xs text-muted font-medium">{label}</span>
                    <span className="block text-sm text-primary break-words">{displayValue || value || <span className="text-muted italic">Not set</span>}</span>
                </span>
            </button>
            {extraActions && (
                <div className="flex items-center gap-1">
                    {extraActions}
                </div>
            )}
            <button
                type="button"
                onClick={() => {
                    setEditValue(value);
                    setEditing(true);
                }}
                className="p-1.5 text-muted/30 group-hover:text-muted/70 hover:text-brand-500 dark:hover:text-brand-400 hover:bg-brand-500/10 rounded-lg transition-all shrink-0"
                title={`Edit ${label}`}
            >
                <Edit2 size={12} />
            </button>
        </div>
    );
}


export default function StudentDetail({ open = true, student: openedWith, onClose, onEdit, onDelete, onEnroll, onStudentUpdated, onNavigate, onQuickTodo, onPrev, onNext, navLabel }: Props) {
    const queryClient = useQueryClient();

    // The card shows the stored record, not the copy it was opened with: that copy is a snapshot
    // the page took, and an edit here (or anywhere else: the Edit form, a merge, another user)
    // left the card on the old values until it was opened again. Keyed under ['students', …], so
    // every students invalidation — realtime sync, list edits, merges — reloads it too.
    const { data: stored } = useQuery({
        queryKey: studentRecordKey(openedWith.id),
        queryFn: () => fetchStudent(openedWith.id),
        // Shown at once; read again on opening, as the page's copy may be old
        initialData: openedWith,
        initialDataUpdatedAt: 0,
        enabled: open,
    });
    // A failed read (e.g. a student just merged away) keeps the last record shown
    const student = stored ?? openedWith;

    const courseSessions = useCourseSessions(open);
    const studentFlagsHook = useStudentFlags(showToast, { enabled: open, studentId: student.id });
    const studentFlags = studentFlagsHook.flagsByStudentId.get(student.id) ?? [];
    const [flagModalOpen, setFlagModalOpen] = useState(false);

    // Email opt-out status (safe fallback if table not mocked in tests)
    const { data: optOuts = [] } = useQuery({
        queryKey: ['email_opt_outs'],
        queryFn: listEmailOptOutsSafe,
        enabled: open,
    });
    const isOptedOut = useMemo(() => {
        const norm = normalizeEmail(student.email);
        return Boolean(norm && optOuts.some(o => normalizeEmail(o.email) === norm));
    }, [student.email, optOuts]);
    const [resubBusy, setResubBusy] = useState(false);

    // Linked open Team To-Dos for this student: reuse the cached ['admin_todos'] list when
    // already loaded (0 extra requests), otherwise fetch only this student's open rows.
    const cachedTodosState = queryClient.getQueryState(['admin_todos']);
    const cachedTodosData = queryClient.getQueryData<{ rows: AdminTodo[]; available: boolean }>(['admin_todos']);
    const hasFreshTodosCache = Boolean(cachedTodosData && cachedTodosState && !cachedTodosState.isInvalidated);
    const cachedOpenTodos = useMemo<AdminTodo[] | undefined>(() => {
        if (!hasFreshTodosCache || !cachedTodosData) return undefined;
        return cachedTodosData.rows
            .filter(t => t.student_id === student.id && t.status !== 'done')
            .sort((a, b) => {
                if (!a.due_date && !b.due_date) return 0;
                if (!a.due_date) return 1;
                if (!b.due_date) return -1;
                return a.due_date < b.due_date ? -1 : a.due_date > b.due_date ? 1 : 0;
            });
    }, [hasFreshTodosCache, cachedTodosData, student.id]);

    const { data: queriedOpenTodos = [] } = useQuery<AdminTodo[]>({
        queryKey: ['admin_todos', 'by_student', student.id],
        queryFn: async () => {
            try {
                const { data, error } = await supabase
                    .from('admin_todos')
                    .select('*')
                    .eq('student_id', student.id)
                    .neq('status', 'done')
                    .order('due_date', { ascending: true, nullsFirst: false });
                if (error) return [];
                return (data || []) as AdminTodo[];
            } catch {
                return [];
            }
        },
        enabled: open && !hasFreshTodosCache,
    });
    const openTodos = cachedOpenTodos ?? queriedOpenTodos;

    const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
    const [mergeModalOpen, setMergeModalOpen] = useState(false);
    const mergeModalMount = useDialogMount(mergeModalOpen);
    const [busyEnrollmentId, setBusyEnrollmentId] = useState<string | null>(null);
    /** The enrollment whose course date is being chosen to confirm it */
    const [confirmingId, setConfirmingId] = useState<string | null>(null);
    const [callMarkBusy, setCallMarkBusy] = useState(false);
    const [editingOutcome, setEditingOutcome] = useState<(OutcomeValues & { first_name: string; last_name: string }) | null>(null);
    const outcomeModalMount = useDialogMount(!!editingOutcome);
    const shownOutcome = useLastPresent(editingOutcome);

    // Inline enrollment edit states (note, completed_date, course_variant, reject reason)
    const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
    const [noteDraft, setNoteDraft] = useState('');
    const [editingCompDateId, setEditingCompDateId] = useState<string | null>(null);
    const [compDateDraft, setCompDateDraft] = useState('');
    const [editingVariantId, setEditingVariantId] = useState<string | null>(null);
    const [variantDraft, setVariantDraft] = useState('');
    const [rejectTargetId, setRejectTargetId] = useState<string | null>(null);
    const [rejectReason, setRejectReason] = useState('');
    const [docTargetEnrollment, setDocTargetEnrollment] = useState<Enrollment | null>(null);

    // J / K keyboard shortcuts for Prev / Next student when drawer is open and not typing
    useEffect(() => {
        if (!open || (!onPrev && !onNext)) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
            const target = e.target as HTMLElement | null;
            if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) {
                return;
            }
            if (e.key === 'j' || e.key === 'J') {
                if (onNext) { e.preventDefault(); onNext(); }
            } else if (e.key === 'k' || e.key === 'K') {
                if (onPrev) { e.preventDefault(); onPrev(); }
            }
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [open, onPrev, onNext]);

    // Keyed under ['enrollments', …] so every global enrollments invalidation (realtime sync,
    // board actions, new enrollment modal) refreshes this drawer automatically.
    const enrollmentsKey = ['enrollments', 'by_student', student.id] as const;
    const { data: enrollments = [], isLoading: enrollmentsLoading, refetch: fetchEnrollments } = useQuery({
        queryKey: enrollmentsKey,
        queryFn: async () => {
            const { data, error } = await supabase
                .from('enrollments')
                .select('id, student_id, course_id, status, course_variant, notes, is_priority, response_days, created_at, confirmed_date, confirmed_at, invited_date, invited_dates, invited_at, completed_date, completed_at, pending_completion_date, completion_request_status, completion_requested_at, completion_requested_by, completion_rejection_reason, courses(name)')
                .eq('student_id', student.id)
                .order('created_at', { ascending: false });
            if (error) throw error;
            return (data || []) as unknown as Enrollment[];
        },
    });

    // Active ones first, like the courses in the students list; the newest first within a status
    const sortedEnrollments = useMemo(
        () => [...enrollments].sort((a, b) => enrollmentStatusRank(a.status) - enrollmentStatusRank(b.status)),
        [enrollments],
    );
    const enrollmentsRef = useRef<HTMLDivElement>(null);

    const flagCourses = useMemo(() => {
        const seen = new Map<string, string>();
        for (const e of enrollments) {
            if (e.course_id && e.courses?.name) seen.set(e.course_id, e.courses.name);
        }
        return Array.from(seen.entries()).map(([id, name]) => ({ id, name }));
    }, [enrollments]);

    // Keyed under ['outcomes_graduates', …] so global realtime sync invalidations of
    // ['outcomes_graduates'] refresh this card automatically.
    const outcomeKey = ['outcomes_graduates', 'by_student', student.id] as const;
    const { data: outcomeRow = null } = useQuery({
        queryKey: outcomeKey,
        queryFn: async () => {
            const { data, error } = await supabase
                .from('employment_status')
                .select('*')
                .eq('student_id', student.id)
                .order('id');
            if (error) throw error;
            return (data?.[0] ?? null) as EmploymentStatusRow | null;
        },
        enabled: open,
    });

    const trackingStatus: 'not_contacted' | 'pending' | 'responded' = outcomeRow?.status ?? 'not_contacted';
    const showEmploymentOutcome = enrollments.some(e => e.status === 'completed') || !!outcomeRow;

    const setEnrollments = useCallback((updater: (prev: Enrollment[]) => Enrollment[]) => {
        queryClient.setQueryData<Enrollment[]>(enrollmentsKey, (old = []) => updater(old));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [queryClient, student.id]);

    async function handleToggleCallMark() {
        if (callMarkBusy) return;
        const prevRow = outcomeRow;
        const calledAt = outcomeRow?.called_no_answer_at ? null : new Date().toISOString();
        const grad: GraduateRow = {
            student_id: student.id,
            first_name: student.first_name,
            last_name: student.last_name,
            email: student.email || '',
            phone: student.phone || null,
            courses: [],
            is_working: outcomeRow?.is_working ?? null,
            started_month: outcomeRow?.started_month ?? null,
            field_of_work: outcomeRow?.field_of_work ?? null,
            employment_type: outcomeRow?.employment_type ?? null,
            status_updated_at: outcomeRow?.last_responded_at ?? null,
            tracking_status: trackingStatus,
            last_sent_at: outcomeRow?.last_invited_at ?? null,
            called_no_answer_at: outcomeRow?.called_no_answer_at ?? null,
            last_completed_date: null,
            course_completed_dates: {},
        };
        const optimisticRow: EmploymentStatusRow = prevRow
            ? { ...prevRow, called_no_answer_at: calledAt }
            : {
                id: `optimistic-${student.id}`,
                student_id: student.id,
                email: student.email || null,
                is_working: null,
                started_month: null,
                field_of_work: null,
                employment_type: null,
                status: 'not_contacted',
                last_invited_at: null,
                last_responded_at: null,
                called_no_answer_at: calledAt,
            };
        setCallMarkBusy(true);
        queryClient.setQueryData<EmploymentStatusRow | null>(outcomeKey, optimisticRow);
        try {
            await setGraduateCallMark(grad, calledAt);
            queryClient.invalidateQueries({ queryKey: ['outcomes_graduates'] });
        } catch (err) {
            console.error(err);
            queryClient.setQueryData<EmploymentStatusRow | null>(outcomeKey, prevRow);
            notify({ message: callMarkErrorMessage(err as { code?: string; message?: string }), type: 'error' });
        } finally {
            setCallMarkBusy(false);
        }
    }

    async function handleSaveOutcome(values: OutcomeValues) {
        if (values.tracking_status === 'not_contacted') {
            if (outcomeRow?.called_no_answer_at) {
                const { error } = await supabase
                    .from('employment_status')
                    .update({
                        status: 'not_contacted',
                        is_working: null,
                        started_month: null,
                        field_of_work: null,
                        employment_type: null,
                        last_invited_at: null,
                        last_responded_at: null,
                    })
                    .eq('student_id', student.id);
                if (error) throw error;
            } else {
                const { error } = await supabase
                    .from('employment_status')
                    .delete()
                    .eq('student_id', student.id);
                if (error) throw error;
            }
            return;
        }

        const responded = values.tracking_status === 'responded';
        const { error } = await supabase
            .from('employment_status')
            .upsert({
                student_id: student.id,
                email: student.email,
                status: responded ? 'responded' : 'pending',
                is_working: values.is_working,
                started_month: values.started_month,
                field_of_work: values.field_of_work,
                employment_type: values.employment_type,
                ...(responded ? { last_responded_at: new Date().toISOString(), called_no_answer_at: null } : {}),
            }, { onConflict: 'student_id' });
        if (error) throw error;
    }

    const handleCopyField = (value: string, label: string) => {
        if (!value) return;
        let textToCopy = value;
        if (label.toLowerCase() === 'phone') {
            let clean = value.trim();
            if (clean.startsWith('+353')) {
                clean = '0' + clean.slice(4);
            } else if (clean.startsWith('353')) {
                clean = '0' + clean.slice(3);
            }
            textToCopy = clean.replace(/[\s-]/g, '');
        }
        
        navigator.clipboard.writeText(textToCopy)
            .then(() => {
                notify({
                    message: `${label} copied to clipboard!`,
                    type: 'success'
                });
            })
            .catch((err) => {
                console.error('Failed to copy text:', err);
                notify({
                    message: `Failed to copy ${label.toLowerCase()}`,
                    type: 'error'
                });
            });
    };

    const handleCopySummary = () => {
        const summary = formatStudentContactSummary(student);
        navigator.clipboard.writeText(summary)
            .then(() => {
                notify({
                    message: 'Contact summary copied to clipboard!',
                    type: 'success'
                });
            })
            .catch((err) => {
                console.error('Failed to copy contact summary:', err);
                notify({
                    message: 'Failed to copy contact summary',
                    type: 'error'
                });
            });
    };

    const approveMutation = useApproveCompletion();
    const rejectMutation = useRejectCompletion();

    /** After these enrollments changed here: re-read into the board's list, not the whole list reloaded. */
    const invalidateRelated = (ids: string[]) => {
        void refreshCachedEnrollments(queryClient, ids);
        queryClient.invalidateQueries({ queryKey: ['dashboard_stats'] });
        queryClient.invalidateQueries({ queryKey: ['course_enrollment_counts'] });
    };

    async function handleUpdateStatus(id: string, newStatus: EnrollmentStatus, confirmedDate?: string): Promise<boolean> {
        if (busyEnrollmentId) return false;
        const current = enrollments.find(e => e.id === id);
        if (!current) return false;
        const label = STATUS_CONFIG[newStatus]?.label || newStatus;
        const done = newStatus === 'requested'
            ? 'Back in the queue'
            : `Marked as ${label.toLowerCase()}${confirmedDate ? ` for ${formatDisplayDate(confirmedDate)}` : ''}`;
        setBusyEnrollmentId(id);
        try {
            // Same rules as the board: withdrawing covers the student's other rows on the course,
            // completing removes the ones still "requested"
            const { updated, removed, removeFailed, undo } = await changeEnrollmentStatus(enrollments, [current], newStatus, { confirmedDate, sessions: courseSessions });
            const saved = new Map(updated.map(snap => [snap.id, snap]));
            const removedIds = new Set(removed.map(e => e.id));
            setEnrollments(prev => prev
                .filter(e => !removedIds.has(e.id))
                .map(e => saved.has(e.id) ? { ...e, ...saved.get(e.id)! } : e)
            );
            const changedIds = [...updated.map(snap => snap.id), ...removed.map(e => e.id)];
            invalidateRelated(changedIds);

            if (removeFailed) {
                notify({ message: `Marked as ${label.toLowerCase()}, but the requested duplicates could not be removed`, type: 'error' });
            } else {
                showToast(done, 'success', {
                    duration: UNDO_TOAST_MS,
                    action: {
                        label: 'Undo',
                        kind: 'undo',
                        onClick: () => {
                            void restoreEnrollments(undo.snapshots, undo.removed).then(() => {
                                void fetchEnrollments();
                                invalidateRelated(changedIds);
                                notify({ message: 'Status change undone', type: 'info' });
                            }).catch(() => {
                                notify({ message: 'Failed to undo status change', type: 'error' });
                            });
                        },
                    },
                });
            }
            return true;
        } catch (err) {
            console.error('Status update failed:', err);
            notify({ message: `Failed to mark as ${label.toLowerCase()}`, type: 'error' });
            return false;
        } finally {
            setBusyEnrollmentId(null);
        }
    }

    /** Confirms for a course date, which the course then remembers (as confirming on the board does). */
    async function handleConfirmForDate(en: Enrollment, date: string) {
        if (!await handleUpdateStatus(en.id, 'confirmed', date)) return;
        setConfirmingId(null);
        const { error } = await supabase.from('invite_dates').upsert(
            { course_id: en.course_id, invite_date: date },
            { onConflict: 'course_id,invite_date' },
        );
        if (error) console.warn('Failed to save course date:', error.message);
        else void queryClient.invalidateQueries({ queryKey: COURSE_SESSIONS_QUERY_KEY });
    }

    async function handleToggleEnrollmentPriority(en: Enrollment) {
        const next = !en.is_priority;
        setEnrollments(prev => prev.map(row => row.id === en.id ? { ...row, is_priority: next } : row));
        const { error } = await supabase.from('enrollments').update({ is_priority: next }).eq('id', en.id);
        if (error) {
            setEnrollments(prev => prev.map(row => row.id === en.id ? { ...row, is_priority: !next } : row));
            notify({ message: 'Failed to update priority', type: 'error' });
        } else {
            invalidateRelated([en.id]);
        }
    }

    async function handleSaveEnrollmentNote(en: Enrollment) {
        const clean = noteDraft.trim();
        const { error } = await supabase.from('enrollments').update({ notes: clean || null }).eq('id', en.id);
        if (error) {
            notify({ message: 'Failed to update note', type: 'error' });
            return;
        }
        setEnrollments(prev => prev.map(row => row.id === en.id ? { ...row, notes: clean || null } : row));
        setEditingNoteId(null);
        invalidateRelated([en.id]);
        notify({ message: 'Note updated', type: 'success' });
    }

    async function handleSaveEnrollmentCompDate(en: Enrollment) {
        if (!compDateDraft) return;
        const clean = compDateDraft.slice(0, 10);
        const { error } = await supabase.from('enrollments').update({ completed_date: clean }).eq('id', en.id);
        if (error) {
            notify({ message: 'Failed to update completion date', type: 'error' });
            return;
        }
        setEnrollments(prev => prev.map(row => row.id === en.id ? { ...row, completed_date: clean } : row));
        setEditingCompDateId(null);
        invalidateRelated([en.id]);
        notify({ message: 'Completion date updated', type: 'success' });
    }

    async function handleSaveEnrollmentVariant(en: Enrollment) {
        const clean = variantDraft.trim() || null;
        const { error } = await supabase.from('enrollments').update({ course_variant: clean }).eq('id', en.id);
        if (error) {
            const msg = error.message || '';
            notify({
                message: error.code === '23505' || /duplicate|already/i.test(msg)
                    ? 'Student already has an active enrollment in that language'
                    : 'Failed to update language',
                type: 'error',
            });
            return;
        }
        setEnrollments(prev => prev.map(row => row.id === en.id ? { ...row, course_variant: clean } : row));
        setEditingVariantId(null);
        invalidateRelated([en.id]);
        notify({ message: 'Language updated', type: 'success' });
    }

    async function handleCopyConfirmToken(en: Enrollment) {
        const dates = en.invited_dates?.length
            ? en.invited_dates.map(d => d.slice(0, 10))
            : en.invited_date
                ? [en.invited_date.slice(0, 10)]
                : [];
        if (!en.course_id || dates.length === 0) {
            notify({ message: 'No invited date set for this enrollment', type: 'error' });
            return;
        }
        try {
            const { data: token, error } = dates.length > 1
                ? await supabase.rpc('create_confirmation_token_multi', { p_course_id: en.course_id, p_course_dates: dates })
                : await supabase.rpc('create_confirmation_token', { p_course_id: en.course_id, p_course_date: dates[0] });
            const url = !error && token
                ? `${window.location.origin}/c/${token}`
                : `${window.location.origin}/confirm?course_id=${en.course_id}&date=${dates[0]}`;
            await navigator.clipboard.writeText(url);
            notify({ message: 'Confirmation link copied!', type: 'success' });
        } catch {
            notify({ message: 'Could not copy confirmation link', type: 'error' });
        }
    }

    async function handleResubscribe() {
        if (!student.email || resubBusy) return;
        setResubBusy(true);
        try {
            await optInEmail(student.email);
            queryClient.invalidateQueries({ queryKey: ['email_opt_outs'] });
            notify({ message: `${student.email} re-subscribed to emails`, type: 'success' });
        } catch (err) {
            notify({ message: errorMessage(err, 'Failed to re-subscribe'), type: 'error' });
        } finally {
            setResubBusy(false);
        }
    }

    async function handleDeleteEnrollment(id: string) {
        if (busyEnrollmentId) return;
        const courseName = enrollments.find(e => e.id === id)?.courses?.name || 'the course';
        setBusyEnrollmentId(id);
        try {
            const { error } = await supabase
                .from('enrollments')
                .delete()
                .eq('id', id);
            if (error) throw error;
            setEnrollments(prev => prev.filter(e => e.id !== id));
            setConfirmDeleteId(null);
            notify({ message: `Removed from ${courseName}`, type: 'success' });
            invalidateRelated([id]);
        } catch {
            setConfirmDeleteId(null);
            notify({ message: `Could not remove the ${courseName} enrollment. Please try again.`, type: 'error' });
        } finally {
            setBusyEnrollmentId(null);
        }
    }

    // Handle inline edit save (with 7s Undo toast)
    function handleFieldSaved(field: string, value: string, row: Student | null, previousValue: string) {
        // The card, the board and every list show the new value; built on the record as it is
        // now, not as the card was opened, so a second edit in a row keeps the first one
        const previousIrisUrl = field === 'iris_id' ? (student.iris_url ?? null) : undefined;
        const fallbackPatch = field === 'iris_id'
            ? { id: student.id, iris_id: value || null, iris_url: null }
            : { id: student.id, [field]: value || null };
        const updated = applyStudentChange(queryClient, row ?? fallbackPatch)
            ?? ({ ...student, ...fallbackPatch, ...row } as Student);
        onStudentUpdated?.(updated);
        const label = FIELD_LABELS[field] ?? 'Change';
        showToast(value ? `${label} saved` : `${label} cleared`, 'success', {
            duration: UNDO_TOAST_MS,
            action: {
                label: 'Undo',
                kind: 'undo',
                onClick: () => {
                    const undoPatch = field === 'iris_id'
                        ? { iris_id: previousValue || null, iris_url: previousIrisUrl ?? null }
                        : { [field]: previousValue || null };
                    void patchStudent(student.id, undoPatch).then(revertedRow => {
                        const reverted = applyStudentChange(queryClient, revertedRow ?? { id: student.id, ...undoPatch })
                            ?? ({ ...updated, ...undoPatch, ...revertedRow } as Student);
                        onStudentUpdated?.(reverted);
                        notify({ message: `${label} restored`, type: 'info' });
                    }).catch(() => {
                        notify({ message: `Could not undo ${label.toLowerCase()}`, type: 'error' });
                    });
                },
            },
        });
    }

    // Navigate to enrollments filtered by course (plus date & status)
    function handleCourseClick(en: Enrollment) {
        if (onNavigate) {
            onClose();
            const courseDate = (en.confirmed_date || en.invited_date || undefined)?.slice(0, 10);
            onNavigate('enrollments', { courseId: en.course_id, courseDate, status: en.status });
        }
    }

    const [editingName, setEditingName] = useState(false);
    const [firstNameDraft, setFirstNameDraft] = useState('');
    const [lastNameDraft, setLastNameDraft] = useState('');
    const [savingName, setSavingName] = useState(false);

    useEffect(() => {
        setEditingName(false);
    }, [student.id]);

    async function handleSaveName() {
        const nextFirst = firstNameDraft.trim();
        const nextLast = lastNameDraft.trim();
        if (!nextFirst && !nextLast) {
            notify({ message: 'Please enter a first or last name', type: 'error' });
            return;
        }
        if (nextFirst === (student.first_name || '') && nextLast === (student.last_name || '')) {
            setEditingName(false);
            return;
        }
        setSavingName(true);
        try {
            const row = await patchStudent(student.id, { first_name: nextFirst, last_name: nextLast });
            const updated = applyStudentChange(queryClient, row ?? { id: student.id, first_name: nextFirst, last_name: nextLast })
                ?? ({ ...student, ...row, first_name: nextFirst, last_name: nextLast } as Student);
            onStudentUpdated?.(updated);
            setEditingName(false);
            notify({ message: 'Name saved', type: 'success' });
        } catch (err) {
            notify({ message: errorMessage(err, 'Failed to update name'), type: 'error' });
        } finally {
            setSavingName(false);
        }
    }

    return (
        <>
            <DialogLayer
                open={open}
                onClose={onClose}
                label={`Student ${fullName(student)}`}
                className="z-50 flex items-end sm:items-center sm:justify-end overflow-hidden"
                panelClassName="w-full sm:w-96 max-h-[92vh] sm:max-h-[85vh] h-auto bg-surface border border-border-subtle rounded-t-2xl sm:rounded-2xl shadow-float overflow-y-auto overscroll-contain sm:mr-4 pb-[max(env(safe-area-inset-bottom),1rem)]"
                enter="animate-slideUp sm:animate-slideInRight"
                exit="animate-sheetSlideDown sm:animate-slideOutRight"
            >
                {/* Mobile pull handle */}
                <div className="w-10 h-1 bg-border-strong rounded-full mx-auto my-2.5 sm:hidden" />

                {/* Header */}
                <div className="sticky top-0 z-10 bg-surface border-b border-border-subtle px-5 py-3.5 sm:py-4">
                    {(onPrev || onNext) && (
                        <div className="flex items-center w-fit mb-2.5 border border-border-subtle rounded-lg overflow-hidden">
                            <button
                                type="button"
                                onClick={onPrev}
                                disabled={!onPrev}
                                aria-label="Previous student (K)"
                                title="Previous student (K)"
                                className="p-1.5 text-muted hover:text-primary hover:bg-surface-elevated disabled:opacity-30 transition-colors"
                            >
                                <ChevronLeft size={14} />
                            </button>
                            {navLabel && <span className="px-1.5 text-[11px] font-mono text-muted tabular-nums">{navLabel}</span>}
                            <button
                                type="button"
                                onClick={onNext}
                                disabled={!onNext}
                                aria-label="Next student (J)"
                                title="Next student (J)"
                                className="p-1.5 text-muted hover:text-primary hover:bg-surface-elevated disabled:opacity-30 transition-colors"
                            >
                                <ChevronRight size={14} />
                            </button>
                        </div>
                    )}
                    <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                            <div className={`w-11 h-11 bg-linear-to-br ${getAvatarGradient(student.id)} rounded-full flex items-center justify-center text-white font-bold text-sm ring-2 ring-surface-elevated shadow-md shrink-0`}>
                                {(student.first_name?.[0] || '').toUpperCase()}{(student.last_name?.[0] || '').toUpperCase()}
                            </div>
                            <div className="min-w-0 flex-1">
                                {editingName ? (
                                    <form
                                        onSubmit={e => {
                                            e.preventDefault();
                                            void handleSaveName();
                                        }}
                                        className="space-y-1.5"
                                    >
                                        <div className="flex items-center gap-1.5">
                                            <input
                                                type="text"
                                                value={firstNameDraft}
                                                onChange={e => setFirstNameDraft(e.target.value)}
                                                onKeyDown={e => {
                                                    if (e.key === 'Escape') {
                                                        e.preventDefault();
                                                        e.stopPropagation();
                                                        setEditingName(false);
                                                    }
                                                }}
                                                placeholder="First name"
                                                aria-label="First name"
                                                autoFocus
                                                className="w-1/2 px-2 py-1 text-xs font-semibold text-primary bg-surface-elevated border border-brand-500/40 rounded-lg focus:outline-hidden focus:ring-2 focus:ring-brand-500/20"
                                            />
                                            <input
                                                type="text"
                                                value={lastNameDraft}
                                                onChange={e => setLastNameDraft(e.target.value)}
                                                onKeyDown={e => {
                                                    if (e.key === 'Escape') {
                                                        e.preventDefault();
                                                        e.stopPropagation();
                                                        setEditingName(false);
                                                    }
                                                }}
                                                placeholder="Last name"
                                                aria-label="Last name"
                                                className="w-1/2 px-2 py-1 text-xs font-semibold text-primary bg-surface-elevated border border-brand-500/40 rounded-lg focus:outline-hidden focus:ring-2 focus:ring-brand-500/20"
                                            />
                                        </div>
                                        <div className="flex items-center gap-1">
                                            <button
                                                type="submit"
                                                disabled={savingName}
                                                className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold bg-brand-500 text-white rounded-md hover:bg-brand-600 disabled:opacity-50"
                                            >
                                                {savingName ? <Loader2 size={11} className="animate-spin" /> : <Check size={11} />}
                                                Save
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => setEditingName(false)}
                                                className="px-2 py-0.5 text-[11px] font-medium text-muted hover:text-primary rounded-md hover:bg-surface-elevated"
                                            >
                                                Cancel
                                            </button>
                                        </div>
                                    </form>
                                ) : (
                                    <div className="flex items-center gap-1 min-w-0 group/name">
                                        <h2 className="font-bold text-primary leading-snug break-words min-w-0">
                                            <button
                                                type="button"
                                                onClick={() => handleCopyField(fullName(student), 'Name')}
                                                className="text-left cursor-pointer hover:text-brand-500 dark:hover:text-brand-400 transition-colors max-w-full"
                                                title="Click to copy name to clipboard"
                                            >
                                                {student.first_name} {student.last_name}
                                            </button>
                                        </h2>
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setFirstNameDraft(student.first_name || '');
                                                setLastNameDraft(student.last_name || '');
                                                setEditingName(true);
                                            }}
                                            aria-label="Edit name"
                                            title="Edit name"
                                            className="p-1 text-muted/40 group-hover/name:text-muted hover:text-brand-500 hover:bg-brand-500/10 rounded-md transition-colors shrink-0"
                                        >
                                            <Edit2 size={11} />
                                        </button>
                                    </div>
                                )}
                                <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                                    {enrollments.length === 0 ? (
                                        <p className="text-xs text-muted">{enrollmentsLoading ? 'Loading…' : 'No enrollments'}</p>
                                    ) : (
                                        <button
                                            type="button"
                                            onClick={() => enrollmentsRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })}
                                            title="Go to enrollments"
                                            className="text-xs text-muted hover:text-primary transition-colors text-left"
                                        >
                                            {ENROLLMENT_STATUS_ORDER
                                                .map(status => ({ status, count: enrollments.filter(e => e.status === status).length }))
                                                .filter(s => s.count > 0)
                                                .map((s, i) => (
                                                    <span key={s.status} className="whitespace-nowrap">
                                                        {i > 0 && ' · '}
                                                        <span className={`font-semibold tabular-nums ${STATUS_CONFIG[s.status].color}`}>{s.count}</span> {STATUS_CONFIG[s.status].label.toLowerCase()}
                                                    </span>
                                                ))}
                                        </button>
                                    )}
                                    <AreaBadge area={student.area} long />
                                    <EligibilityBadge eligibility={student.eligibility} reason={studentEligibilityReason(student)} long />
                                    {student.iris_id && (() => {
                                        const irisLink = safeIrisUrl(student.iris_url);
                                        const pillCls = 'inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/12 text-status-confirmed border border-emerald-500/25';
                                        return irisLink ? (
                                            <a
                                                href={irisLink}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                title={`Open ${student.iris_id} in IRIS`}
                                                className={`${pillCls} hover:bg-emerald-500/20 transition-colors`}
                                            >
                                                <Check size={10} aria-hidden />
                                                <span>In IRIS</span>
                                                <ExternalLink size={10} aria-hidden className="opacity-75" />
                                            </a>
                                        ) : (
                                            <span className={pillCls} title={`IRIS ID: ${student.iris_id}`}>
                                                <Check size={10} aria-hidden />
                                                <span>In IRIS</span>
                                            </span>
                                        );
                                    })()}
                                </div>
                            </div>
                        </div>
                        <div className="flex items-center gap-0.5 shrink-0 self-start">
                            <button
                                type="button"
                                onClick={() => {
                                    const url = `${window.location.origin}/students?student=${encodeURIComponent(student.id)}`;
                                    navigator.clipboard.writeText(url)
                                        .then(() => notify({ message: 'Student link copied', type: 'success' }))
                                        .catch(() => notify({ message: 'Could not copy link', type: 'error' }));
                                }}
                                aria-label="Copy link to student"
                                title="Copy link to student"
                                className="p-2 text-muted hover:text-primary hover:bg-surface-elevated rounded-lg transition-all"
                            >
                                <Link2 size={16} />
                            </button>
                            <button type="button" onClick={onClose} aria-label="Close student details" title="Close (Esc)" className="p-2 text-muted hover:text-primary hover:bg-surface-elevated rounded-lg transition-all">
                                <X size={18} />
                            </button>
                        </div>
                    </div>
                </div>

                <div className="p-5 space-y-5">
                    {/* Actions */}
                    <div className="space-y-2">
                        {(onEdit || onEnroll || onDelete) && (
                            <div className="flex gap-2">
                                {onEdit && (
                                    <button onClick={() => onEdit(student)} className="flex-1 flex items-center justify-center gap-1.5 px-2.5 py-2.5 text-xs sm:text-sm font-semibold text-brand-600 dark:text-brand-400 bg-brand-500/10 hover:bg-brand-500/20 rounded-xl transition-all">
                                        <Edit2 size={14} /> Edit
                                    </button>
                                )}
                                {onEnroll && (
                                    <button onClick={onEnroll} className="flex-1 flex items-center justify-center gap-1.5 px-2.5 py-2.5 text-xs sm:text-sm font-semibold text-status-confirmed bg-emerald-500/10 hover:bg-emerald-500/20 rounded-xl transition-all">
                                        <UserPlus size={14} /> Enroll
                                    </button>
                                )}
                                <button onClick={() => setMergeModalOpen(true)} className="flex-1 flex items-center justify-center gap-1.5 px-2.5 py-2.5 text-xs sm:text-sm font-semibold text-brand-600 dark:text-brand-400 bg-brand-500/10 hover:bg-brand-500/20 rounded-xl transition-all" title="Merge student profiles">
                                    <GitMerge size={14} /> Merge
                                </button>
                                {onDelete && (
                                    <button onClick={onDelete} className="flex items-center justify-center gap-2 px-3 py-2.5 text-sm font-semibold text-status-rejected bg-danger/10 hover:bg-danger/20 rounded-xl transition-all" title="Delete student">
                                        <Trash2 size={14} />
                                    </button>
                                )}
                            </div>
                        )}
                        <div className="flex gap-2">
                            <button
                                onClick={handleCopySummary}
                                className="flex-1 flex items-center justify-center gap-1.5 px-2.5 py-2 text-xs font-semibold text-primary/80 hover:text-primary bg-surface hover:bg-surface-elevated border border-border-subtle hover:border-border-strong rounded-xl transition-all shadow-xs active:scale-95"
                                title="Copy full contact card (Name, Email, Phone, Address, Eircode, DOB)"
                            >
                                <Copy size={13} className="text-brand-500 shrink-0" />
                                <span className="truncate">Copy contact summary</span>
                            </button>
                            {(onQuickTodo || onNavigate) && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        if (onQuickTodo) {
                                            onQuickTodo({
                                                focus: true,
                                                category: 'student',
                                                student: {
                                                    id: student.id,
                                                    first_name: student.first_name || '',
                                                    last_name: student.last_name || '',
                                                },
                                            });
                                            return;
                                        }
                                        if (onNavigate) {
                                            onClose();
                                            onNavigate('todos', {
                                                newTodo: true,
                                                studentId: student.id,
                                                studentName: fullName(student),
                                            });
                                        }
                                    }}
                                    className="flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold text-primary/80 hover:text-primary bg-surface hover:bg-surface-elevated border border-border-subtle hover:border-border-strong rounded-xl transition-all shadow-xs active:scale-95 shrink-0"
                                    title="Create a team To-Do linked to this student"
                                >
                                    <CheckSquare size={13} className="text-brand-500 shrink-0" />
                                    <span>Add to-do</span>
                                </button>
                            )}
                        </div>
                    </div>

                    {/* Email Opt-Out Warning */}
                    {isOptedOut && (
                        <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-danger/10 border border-danger/25 text-xs">
                            <span className="inline-flex items-center gap-1.5 font-semibold text-status-rejected">
                                <MailX size={14} className="shrink-0" />
                                Unsubscribed from emails
                            </span>
                            <button
                                type="button"
                                disabled={resubBusy}
                                onClick={() => void handleResubscribe()}
                                className="px-2 py-1 rounded-lg bg-surface hover:bg-surface-elevated border border-border-subtle text-primary font-semibold transition-colors disabled:opacity-50 cursor-pointer shrink-0"
                            >
                                {resubBusy ? 'Saving…' : 'Re-subscribe'}
                            </button>
                        </div>
                    )}

                    {/* Contact Info — Inline Editable */}
                    <div className="space-y-2">
                        <h3 className="text-xs font-semibold text-muted uppercase tracking-wider">Contact Info</h3>
                        <div className="space-y-1.5">
                            <InlineEditField
                                icon={<Mail size={14} />}
                                label="Email"
                                value={student.email || ''}
                                field="email"
                                type="email"
                                studentId={student.id}
                                onSaved={handleFieldSaved}
                                onCopy={handleCopyField}
                                onError={message => notify({ message, type: 'error' })}
                                extraActions={
                                    student.email ? (
                                        <a
                                            href={`mailto:${student.email}`}
                                            className="flex items-center justify-center min-w-[28px] h-[28px] px-1.5 text-brand-600 dark:text-brand-400 bg-brand-500/10 hover:bg-brand-500/20 border border-brand-500/20 rounded-lg transition-all"
                                            title={`Send email to ${student.email}`}
                                            aria-label={`Send email to ${student.email}`}
                                        >
                                            <Mail size={13} />
                                        </a>
                                    ) : undefined
                                }
                            />
                            <InlineEditField
                                icon={<Phone size={14} />}
                                label="Phone"
                                value={student.phone || ''}
                                displayValue={formatPhoneDisplay(student.phone)}
                                field="phone"
                                type="tel"
                                studentId={student.id}
                                onSaved={handleFieldSaved}
                                onCopy={handleCopyField}
                                onError={message => notify({ message, type: 'error' })}
                                extraActions={
                                    student.phone ? (
                                        <div className="flex items-center gap-1">
                                            {formatPhoneForWhatsApp(student.phone) && (
                                                <a
                                                    href={formatPhoneForWhatsApp(student.phone)!}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    className="flex items-center justify-center min-w-[28px] h-[28px] px-1.5 text-status-confirmed bg-emerald-500/10 hover:bg-emerald-500/20 active:bg-emerald-500/30 border border-emerald-500/25 rounded-lg shadow-2xs transition-all active:scale-95"
                                                    title="Chat on WhatsApp"
                                                >
                                                    <MessageSquare size={14} />
                                                </a>
                                            )}
                                            {formatPhoneForCall(student.phone) && (
                                                <a
                                                    href={formatPhoneForCall(student.phone)!}
                                                    className="flex items-center justify-center min-w-[28px] h-[28px] px-1.5 text-status-invited bg-blue-500/10 hover:bg-blue-500/20 active:bg-blue-500/30 border border-blue-500/25 rounded-lg shadow-2xs transition-all active:scale-95"
                                                    title="Call Phone Number"
                                                >
                                                    <Phone size={14} />
                                                </a>
                                            )}
                                        </div>
                                    ) : undefined
                                }
                            />
                            <InlineEditField
                                icon={<House size={14} />}
                                label="Address"
                                value={student.address || ''}
                                field="address"
                                studentId={student.id}
                                onSaved={handleFieldSaved}
                                onCopy={handleCopyField}
                                onError={message => notify({ message, type: 'error' })}
                                extraActions={
                                    student.address && formatGoogleMapsUrl(student.address) ? (
                                        <a
                                            href={formatGoogleMapsUrl(student.address)!}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="p-1.5 text-brand-600 dark:text-brand-400 hover:bg-brand-500/10 rounded-lg transition-all"
                                            title="Open Address in Google Maps"
                                        >
                                            <Navigation size={13} />
                                        </a>
                                    ) : undefined
                                }
                            />
                            <InlineEditField
                                icon={<Mailbox size={14} />}
                                label="Eircode"
                                value={student.eircode || ''}
                                field="eircode"
                                studentId={student.id}
                                onSaved={handleFieldSaved}
                                onCopy={handleCopyField}
                                onError={message => notify({ message, type: 'error' })}
                                extraActions={
                                    student.eircode && formatGoogleMapsUrl(student.eircode) ? (
                                        <a
                                            href={formatGoogleMapsUrl(student.eircode)!}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="p-1.5 text-brand-600 dark:text-brand-400 hover:bg-brand-500/10 rounded-lg transition-all"
                                            title="Open Eircode in Google Maps"
                                        >
                                            <Navigation size={13} />
                                        </a>
                                    ) : undefined
                                }
                            />
                            <StudentAreaRow student={student} onUpdated={onStudentUpdated} />
                            <StudentEligibilityRow student={student} onUpdated={onStudentUpdated} />
                            <InlineEditField
                                icon={<Calendar size={14} />}
                                label="Date of Birth"
                                value={student.dob || ''}
                                displayValue={student.dob ? `${formatDisplayDate(student.dob)}${formatAge(student.dob) ? ` (${formatAge(student.dob)})` : ''}` : ''}
                                field="dob"
                                type="date"
                                studentId={student.id}
                                onSaved={handleFieldSaved}
                                onCopy={handleCopyField}
                                onError={message => notify({ message, type: 'error' })}
                            />
                            <InlineEditField
                                icon={<Hash size={14} />}
                                label="IRIS ID"
                                value={student.iris_id || ''}
                                field="iris_id"
                                studentId={student.id}
                                onSaved={handleFieldSaved}
                                onCopy={handleCopyField}
                                onError={message => notify({ message, type: 'error' })}
                                extraActions={
                                    student.iris_id && safeIrisUrl(student.iris_url) ? (
                                        <a
                                            href={safeIrisUrl(student.iris_url)!}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="inline-flex items-center gap-1 h-[28px] px-2 text-xs font-semibold text-status-confirmed bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/25 rounded-lg transition-all whitespace-nowrap"
                                            title="Open record in IRIS"
                                        >
                                            <span>Open in IRIS</span>
                                            <ExternalLink size={12} aria-hidden />
                                        </a>
                                    ) : undefined
                                }
                            />
                        </div>
                    </div>

                    {/* Student Flags */}
                    <div className="space-y-2">
                        <div className="flex items-center justify-between">
                            <h3 className="text-xs font-semibold text-muted uppercase tracking-wider flex items-center gap-1.5">
                                Flags
                                {studentFlags.length > 0 && (
                                    <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-orange-500/15 text-orange-600 dark:text-orange-400 tabular-nums">
                                        {studentFlags.length}
                                    </span>
                                )}
                            </h3>
                            <button
                                type="button"
                                onClick={() => setFlagModalOpen(true)}
                                className="inline-flex items-center gap-1 px-2 py-1 text-xs font-semibold text-orange-600 dark:text-orange-400 hover:bg-orange-500/10 rounded-lg transition-colors cursor-pointer"
                            >
                                <Plus size={12} /> Flag
                            </button>
                        </div>
                        {studentFlags.length > 0 && (
                            <div className="space-y-1.5">
                                {studentFlags.map(flag => (
                                    <div key={flag.id} className="flex items-start justify-between gap-2 p-2.5 rounded-xl bg-orange-500/10 border border-orange-500/25 text-xs">
                                        <div className="min-w-0">
                                            <p className="font-semibold text-primary flex items-center gap-1.5">
                                                <AlertTriangle size={12} className="text-orange-500 shrink-0" />
                                                <span className="truncate">{flag.courses?.name || 'Course'}</span>
                                            </p>
                                            {flag.comment && <p className="text-muted mt-0.5 break-words">{flag.comment}</p>}
                                        </div>
                                        <button
                                            type="button"
                                            onClick={() => void studentFlagsHook.removeFlag(flag.id)}
                                            aria-label="Remove flag"
                                            title="Remove flag"
                                            className="p-1 text-muted hover:text-status-rejected rounded-md transition-colors shrink-0 cursor-pointer"
                                        >
                                            <Trash2 size={12} />
                                        </button>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>

                    {/* Linked Open To-Dos */}
                    {openTodos.length > 0 && (
                        <div className="space-y-2">
                            <h3 className="text-xs font-semibold text-muted uppercase tracking-wider flex items-center gap-1.5">
                                Open To-Dos ({openTodos.length})
                            </h3>
                            <div className="space-y-1.5">
                                {openTodos.map(todo => (
                                    <button
                                        key={todo.id}
                                        type="button"
                                        onClick={() => {
                                            if (onNavigate) {
                                                onClose();
                                                onNavigate('todos', { todoId: todo.id });
                                            }
                                        }}
                                        className="w-full text-left flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-surface/60 hover:bg-surface-elevated border border-border-subtle text-xs transition-colors cursor-pointer"
                                    >
                                        <span className="font-medium text-primary truncate flex items-center gap-1.5">
                                            <CheckSquare size={12} className="text-brand-500 shrink-0" />
                                            <span className="truncate">{todo.title}</span>
                                        </span>
                                        {todo.due_date && (
                                            <span className="text-[11px] text-muted tabular-nums shrink-0">{formatShortDate(todo.due_date)}</span>
                                        )}
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* Employment Outcome — shown for graduates or anyone with an outcome record */}
                    {showEmploymentOutcome && (
                        <div className="space-y-2">
                            <div className="flex items-center justify-between">
                                <h3 className="text-xs font-semibold text-muted uppercase tracking-wider">Employment Outcome</h3>
                                <button
                                    type="button"
                                    onClick={() => setEditingOutcome({
                                        first_name: student.first_name,
                                        last_name: student.last_name,
                                        tracking_status: trackingStatus,
                                        is_working: outcomeRow?.is_working ?? null,
                                        started_month: outcomeRow?.started_month ?? null,
                                        field_of_work: outcomeRow?.field_of_work ?? null,
                                        employment_type: outcomeRow?.employment_type ?? null,
                                    })}
                                    title="Edit employment outcome"
                                    className="inline-flex items-center gap-1 px-2 py-1 text-xs font-semibold text-brand-600 dark:text-brand-400 hover:bg-brand-500/10 rounded-lg transition-all"
                                >
                                    <Pencil size={11} /> Edit
                                </button>
                            </div>
                            <div className="p-3 rounded-xl bg-surface/50 border border-border-subtle space-y-2">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <TrackingBadge status={trackingStatus} />
                                    {trackingStatus === 'pending' && outcomeRow?.last_invited_at && (
                                        <span className="text-xs text-muted">Sent {formatDisplayDate(outcomeRow.last_invited_at)}</span>
                                    )}
                                    {trackingStatus === 'responded' && outcomeRow?.last_responded_at && (
                                        <span className="text-xs text-muted">Updated {formatDisplayDate(outcomeRow.last_responded_at)}</span>
                                    )}
                                </div>
                                <div className="space-y-1">
                                    <EmploymentBadge status={trackingStatus} row={outcomeRow ?? EMPTY_OUTCOME} />
                                    {trackingStatus === 'responded' && outcomeRow?.is_working && outcomeRow?.started_month && (
                                        <p className="text-xs text-muted">
                                            Since {formatStartedMonth(outcomeRow.started_month)}
                                        </p>
                                    )}
                                </div>
                                {trackingStatus !== 'responded' && (
                                    <div className="pt-0.5">
                                        <CallMarkButton
                                            status={trackingStatus}
                                            calledAt={outcomeRow?.called_no_answer_at}
                                            busy={callMarkBusy}
                                            onToggle={handleToggleCallMark}
                                            name={fullName(student) || student.email || 'Student'}
                                        />
                                    </div>
                                )}
                            </div>
                        </div>
                    )}

                    {/* Enrollments — with clickable course names */}
                    <div ref={enrollmentsRef} className="space-y-2 scroll-mt-32">
                        <h3 className="text-xs font-semibold text-muted uppercase tracking-wider">Enrollments</h3>
                        {enrollmentsLoading ? (
                            <div className="space-y-2.5" aria-busy="true">
                                {[0, 1].map(i => (
                                    <div key={i} className="p-3 rounded-xl bg-surface/50 border border-border-subtle animate-pulse space-y-2">
                                        <div className="h-4 w-40 rounded-sm bg-surface-elevated" />
                                        <div className="h-3 w-24 rounded-sm bg-surface-elevated" />
                                    </div>
                                ))}
                            </div>
                        ) : enrollments.length === 0 ? (
                            <div className="text-center py-6">
                                <p className="text-sm text-muted">No enrollments yet</p>
                                {onEnroll && (
                                    <button
                                        onClick={onEnroll}
                                        className="mt-2 text-xs font-semibold text-status-confirmed hover:underline"
                                    >
                                        + Enroll in a course
                                    </button>
                                )}
                            </div>
                        ) : (
                            <div className="space-y-2.5">
                                {sortedEnrollments.map(en => {
                                    const statusCfg = STATUS_CONFIG[en.status];
                                    const isAwaitingDate = en.status === 'requested' || en.status === 'invited';
                                    const isClosed = en.status === 'withdrawn' || en.status === 'rejected';
                                    const steps = [
                                        { label: 'Req', date: en.created_at },
                                        { label: 'Inv', date: en.invited_date || en.invited_at },
                                        { label: 'Conf', date: en.confirmed_date || en.confirmed_at },
                                        { label: 'Comp', date: en.completed_date || en.completed_at },
                                    ];
                                    return (
                                    <div key={en.id} className="p-3 rounded-xl bg-surface/50 border border-border-subtle hover:bg-surface transition-all group space-y-2">
                                        <div className="flex items-start justify-between gap-2">
                                            <div className="min-w-0">
                                                <div className="flex items-center gap-1.5">
                                                    <button
                                                        type="button"
                                                        onClick={() => handleCourseClick(en)}
                                                        className="text-sm font-medium text-primary hover:text-brand-500 transition-colors inline-flex items-center gap-1.5 group/link text-left"
                                                        title="View in Enrollment Board"
                                                    >
                                                        <span>{en.courses?.name || 'Unknown'}</span>
                                                        <ExternalLink size={11} className="opacity-0 group-hover/link:opacity-60 transition-opacity shrink-0" />
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => void handleToggleEnrollmentPriority(en)}
                                                        aria-label={en.is_priority ? 'Remove priority' : 'Mark as priority'}
                                                        title={en.is_priority ? 'Remove priority' : 'Mark as priority'}
                                                        className={`p-0.5 rounded-sm transition-colors cursor-pointer ${en.is_priority ? 'text-warning' : 'text-muted/40 hover:text-warning'}`}
                                                    >
                                                        <Star size={12} fill={en.is_priority ? 'currentColor' : 'none'} />
                                                    </button>
                                                </div>
                                                {editingVariantId === en.id ? (
                                                    <form
                                                        onSubmit={e => { e.preventDefault(); void handleSaveEnrollmentVariant(en); }}
                                                        className="flex items-center gap-1 mt-1"
                                                    >
                                                        <input
                                                            type="text"
                                                            value={variantDraft}
                                                            onChange={e => setVariantDraft(e.target.value)}
                                                            placeholder="Language (e.g. English)"
                                                            autoFocus
                                                            className="w-36 px-2 py-0.5 text-xs bg-surface border border-brand-500/40 rounded-md text-primary focus:outline-hidden"
                                                        />
                                                        <button type="submit" className="px-1.5 py-0.5 text-[11px] font-semibold bg-brand-500 text-white rounded-md">Save</button>
                                                        <button type="button" onClick={() => setEditingVariantId(null)} className="px-1 py-0.5 text-[11px] text-muted hover:text-primary">Cancel</button>
                                                    </form>
                                                ) : (
                                                    <div className="flex items-center gap-1.5 text-xs text-muted">
                                                        {en.course_variant && (
                                                            <span>{cleanVariant(en.courses?.name || '', en.course_variant)}</span>
                                                        )}
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                setEditingVariantId(en.id);
                                                                setVariantDraft(cleanVariant(en.courses?.name || '', en.course_variant));
                                                            }}
                                                            title="Change language"
                                                            className="inline-flex items-center gap-0.5 text-[11px] text-muted/70 hover:text-brand-500 transition-colors cursor-pointer"
                                                        >
                                                            <Globe size={10} />
                                                            <span>{en.course_variant ? 'Change language' : 'Set language'}</span>
                                                        </button>
                                                    </div>
                                                )}
                                                <SessionLine session={sessionForEnrollment({ ...en, completed_date: en.completed_date ?? null }, courseSessions)} />
                                            </div>
                                            <span className={`text-xs px-2 py-0.5 rounded-full flex items-center gap-1 border font-medium shrink-0 ${statusCfg ? `${statusCfg.bg} ${statusCfg.color} ${statusCfg.border}` : 'bg-surface-elevated text-muted border-border-subtle'}`}>
                                                {statusCfg?.icon} {statusCfg?.label || en.status}
                                            </span>
                                        </div>

                                        {/* Compact 4-step timeline */}
                                        <div className="grid grid-cols-4 gap-1 pt-0.5 text-[10px]">
                                            {steps.map(step => (
                                                <div key={step.label} className={`px-1.5 py-1 rounded-md border ${step.date ? 'bg-surface-elevated/70 border-border-subtle text-primary' : 'bg-transparent border-border-subtle/40 text-muted/50'}`}>
                                                    <div className="font-semibold uppercase tracking-wider">{step.label}</div>
                                                    <div className="tabular-nums truncate">{step.date ? formatShortDate(step.date) : '—'}</div>
                                                </div>
                                            ))}
                                        </div>

                                        {/* Enrollment Note (view & inline edit) */}
                                        {editingNoteId === en.id ? (
                                            <div className="space-y-1.5">
                                                <textarea
                                                    rows={2}
                                                    value={noteDraft}
                                                    onChange={e => setNoteDraft(e.target.value)}
                                                    placeholder="Add enrollment note…"
                                                    autoFocus
                                                    className="w-full px-2.5 py-1.5 text-xs bg-surface border border-brand-500/40 rounded-lg text-primary resize-none focus:outline-hidden"
                                                />
                                                <div className="flex items-center justify-end gap-1.5">
                                                    <button type="button" onClick={() => setEditingNoteId(null)} className="px-2 py-1 text-xs text-muted hover:text-primary rounded-md">Cancel</button>
                                                    <button type="button" onClick={() => void handleSaveEnrollmentNote(en)} className="px-2.5 py-1 text-xs font-semibold bg-brand-500 text-white rounded-md hover:bg-brand-600">Save note</button>
                                                </div>
                                            </div>
                                        ) : en.notes ? (
                                            <button
                                                type="button"
                                                onClick={() => { setEditingNoteId(en.id); setNoteDraft(en.notes || ''); }}
                                                className="w-full text-left flex items-start gap-1.5 px-2 py-1 rounded-lg bg-amber-500/10 hover:bg-amber-500/15 text-xs text-status-requested italic transition-colors cursor-pointer"
                                                title="Click to edit note"
                                            >
                                                <Pencil size={11} className="shrink-0 mt-0.5" />
                                                <span className="break-words">{en.notes}</span>
                                            </button>
                                        ) : (
                                            <button
                                                type="button"
                                                onClick={() => { setEditingNoteId(en.id); setNoteDraft(''); }}
                                                className="inline-flex items-center gap-1 text-[11px] text-muted hover:text-primary transition-colors cursor-pointer"
                                            >
                                                <Pencil size={10} /> Add note
                                            </button>
                                        )}

                                        {/* Inline edit completed date when status is completed */}
                                        {en.status === 'completed' && (
                                            editingCompDateId === en.id ? (
                                                <div className="flex items-center gap-1.5">
                                                    <DateInput
                                                        value={compDateDraft}
                                                        onChange={setCompDateDraft}
                                                        className="flex-1 px-2.5 py-1 text-xs bg-surface border border-brand-500/40 rounded-lg text-primary"
                                                    />
                                                    <button type="button" onClick={() => void handleSaveEnrollmentCompDate(en)} className="px-2 py-1 text-xs font-semibold bg-brand-500 text-white rounded-lg">Save</button>
                                                    <button type="button" onClick={() => setEditingCompDateId(null)} className="px-2 py-1 text-xs text-muted hover:text-primary">Cancel</button>
                                                </div>
                                            ) : (
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        setEditingCompDateId(en.id);
                                                        setCompDateDraft((en.completed_date || en.confirmed_date || todayISO()).slice(0, 10));
                                                    }}
                                                    className="inline-flex items-center gap-1 text-[11px] font-medium text-teal-600 dark:text-teal-400 hover:underline cursor-pointer"
                                                >
                                                    <Calendar size={11} /> Edit completion date
                                                </button>
                                            )
                                        )}

                                        {/* Pending Completion Approval Banner */}
                                        {en.completion_request_status === 'pending' && (
                                            <div className="p-2 bg-amber-500/10 border border-amber-500/25 rounded-lg flex items-center justify-between gap-2 text-xs animate-pulse">
                                                <span className="text-status-requested font-semibold flex items-center gap-1">
                                                    <Clock size={12} />
                                                    Completion requested for <strong>{en.pending_completion_date ? formatDisplayDate(en.pending_completion_date) : 'Today'}</strong>
                                                    {en.completion_requested_by ? ` (${en.completion_requested_by})` : ''}
                                                </span>
                                                <div className="flex items-center gap-1 shrink-0">
                                                    <button
                                                        type="button"
                                                        onClick={async () => {
                                                            try {
                                                                await approveMutation.mutateAsync({ enrollmentIds: [en.id] });
                                                                fetchEnrollments();
                                                                notify({ message: 'Approved completion', type: 'success' });
                                                            } catch (err) {
                                                                notify({ message: errorMessage(err, 'Failed to approve'), type: 'error' });
                                                            }
                                                        }}
                                                        disabled={approveMutation.isPending}
                                                        className="px-2 py-0.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-sm text-xs font-bold shadow-xs"
                                                    >
                                                        Approve
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => { setRejectTargetId(en.id); setRejectReason(''); }}
                                                        disabled={rejectMutation.isPending}
                                                        className="px-2 py-0.5 bg-danger/10 hover:bg-danger/20 text-status-rejected rounded-sm text-xs font-semibold"
                                                    >
                                                        Reject
                                                    </button>
                                                </div>
                                            </div>
                                        )}

                                        {confirmingId === en.id && isAwaitingDate && (
                                            <StudentEnrollmentConfirm
                                                courseName={en.courses?.name || ''}
                                                invitedDates={en.invited_dates?.length ? en.invited_dates : en.invited_date ? [en.invited_date] : []}
                                                busy={busyEnrollmentId === en.id}
                                                onConfirm={date => void handleConfirmForDate(en, date)}
                                                onCancel={() => setConfirmingId(null)}
                                            />
                                        )}

                                        <div className={`flex flex-wrap items-center gap-1.5 sm:opacity-75 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity ${busyEnrollmentId === en.id ? 'pointer-events-none opacity-50' : ''}`}>
                                            {/* The next steps that make sense from this status */}
                                            {isAwaitingDate && confirmingId !== en.id && (
                                                <button
                                                    type="button"
                                                    onClick={() => setConfirmingId(en.id)}
                                                    className="flex-1 px-2 py-1.5 bg-success/10 border border-success/25 shadow-xs rounded-lg text-xs font-semibold text-status-confirmed hover:bg-success/20 transition-all"
                                                    title="Confirm for a course date"
                                                >
                                                    Confirm
                                                </button>
                                            )}
                                            {isClosed && (
                                                <button
                                                    type="button"
                                                    onClick={() => void handleUpdateStatus(en.id, 'requested')}
                                                    className="flex-1 px-2 py-1.5 bg-surface-elevated border border-border-subtle shadow-xs rounded-lg text-xs font-medium text-status-requested hover:bg-warning/10 hover:border-warning/25 transition-all"
                                                    title="Return to the queue as requested"
                                                >
                                                    Back to queue
                                                </button>
                                            )}
                                            {en.status !== 'completed' && (
                                                <button
                                                    type="button"
                                                    onClick={() => handleUpdateStatus(en.id, 'completed')}
                                                    className="flex-1 px-2 py-1.5 bg-surface-elevated border border-border-subtle shadow-xs rounded-lg text-xs font-medium text-teal-600 dark:text-teal-400 hover:bg-teal-500/10 hover:border-teal-500/20 transition-all"
                                                    title="Mark as completed"
                                                >
                                                    Complete
                                                </button>
                                            )}
                                            {!isClosed && (
                                                <button
                                                    type="button"
                                                    onClick={() => handleUpdateStatus(en.id, 'withdrawn')}
                                                    className="flex-1 px-2 py-1.5 bg-surface-elevated border border-border-subtle shadow-xs rounded-lg text-xs font-medium text-muted hover:bg-surface hover:border-border-strong transition-all"
                                                    title="Withdraw"
                                                >
                                                    Withdraw
                                                </button>
                                            )}

                                            {en.status === 'invited' && (
                                                <button
                                                    type="button"
                                                    onClick={() => void handleCopyConfirmToken(en)}
                                                    className="flex items-center justify-center p-2 bg-info/10 border border-info/25 shadow-xs rounded-lg text-status-invited hover:bg-info/20 transition-all cursor-pointer"
                                                    title="Copy the link where the student confirms"
                                                    aria-label="Copy confirmation link"
                                                >
                                                    <Link2 size={12} />
                                                </button>
                                            )}
                                            <button
                                                type="button"
                                                onClick={() => setDocTargetEnrollment(en)}
                                                className="flex items-center justify-center p-2 bg-surface-elevated border border-border-subtle shadow-xs rounded-lg text-brand-600 dark:text-brand-400 hover:bg-brand-500/10 hover:border-brand-500/25 transition-all cursor-pointer"
                                                title="Generate a Word document (.docx) for this enrollment"
                                                aria-label={`Generate document for ${en.courses?.name || 'course'}`}
                                            >
                                                <FileText size={12} />
                                            </button>

                                            <button
                                                type="button"
                                                onClick={() => setConfirmDeleteId(en.id)}
                                                className="flex items-center justify-center p-2 bg-surface-elevated border border-border-subtle shadow-xs rounded-lg text-status-rejected hover:bg-danger/10 hover:border-danger/20 transition-all"
                                                title="Delete this enrollment"
                                                aria-label={`Delete the ${en.courses?.name || 'course'} enrollment`}
                                            >
                                                <Trash2 size={12} />
                                            </button>
                                        </div>
                                    </div>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                </div>
            </DialogLayer>
            {docTargetEnrollment && (
                <Suspense fallback={null}>
                    <StudentDocumentModal
                        open
                        student={student}
                        enrollment={docTargetEnrollment}
                        onClose={() => setDocTargetEnrollment(null)}
                        onOpenStudio={onNavigate ? (courseId, courseDate, status) => {
                            onClose();
                            onNavigate('documents', { courseId, courseDate, status, docTab: 'generate' });
                        } : undefined}
                    />
                </Suspense>
            )}
            <ConfirmDialog
                open={!!confirmDeleteId}
                title="Delete this enrollment?"
                message={`${fullName(student)} will be taken off ${enrollments.find(e => e.id === confirmDeleteId)?.courses?.name || 'this course'} and its history removed. To keep the history, use Withdraw instead. This can't be undone.`}
                confirmLabel="Delete enrollment"
                onConfirm={() => confirmDeleteId ? handleDeleteEnrollment(confirmDeleteId) : undefined}
                onCancel={() => setConfirmDeleteId(null)}
            />
            <DialogLayer
                open={!!rejectTargetId}
                onClose={() => setRejectTargetId(null)}
                label="Reject completion request"
                className="z-60 flex items-center justify-center p-4"
                panelClassName="bg-surface rounded-2xl border border-border-subtle shadow-float max-w-sm w-full p-5 space-y-3"
            >
                <h3 className="text-sm font-bold text-primary">Reject completion request</h3>
                <p className="text-xs text-muted">Optional reason (shown to the viewer who submitted the request):</p>
                <textarea
                    rows={3}
                    autoFocus
                    value={rejectReason}
                    onChange={e => setRejectReason(e.target.value)}
                    placeholder="e.g. Missed final assessment…"
                    className="w-full p-2.5 text-xs bg-surface-elevated border border-border-strong rounded-xl text-primary focus:outline-hidden focus:ring-2 focus:ring-red-500/40"
                />
                <div className="flex justify-end gap-2">
                    <button type="button" onClick={() => setRejectTargetId(null)} className="px-3 py-1.5 text-xs text-muted hover:text-primary rounded-xl">Cancel</button>
                    <button
                        type="button"
                        disabled={rejectMutation.isPending}
                        onClick={async () => {
                            if (!rejectTargetId) return;
                            try {
                                await rejectMutation.mutateAsync({
                                    enrollmentIds: [rejectTargetId],
                                    reason: rejectReason.trim() || undefined,
                                });
                                setRejectTargetId(null);
                                setRejectReason('');
                                fetchEnrollments();
                                notify({ message: 'Rejected completion request', type: 'info' });
                            } catch (err) {
                                notify({ message: errorMessage(err, 'Failed to reject'), type: 'error' });
                            }
                        }}
                        className="px-3 py-1.5 text-xs font-bold text-white bg-red-600 hover:bg-red-700 rounded-xl disabled:opacity-50"
                    >
                        Confirm Rejection
                    </button>
                </div>
            </DialogLayer>
            {flagModalOpen && (
                <StudentFlagModal
                    open={flagModalOpen}
                    target={{ studentId: student.id, studentName: fullName(student), initialCourseId: flagCourses[0]?.id }}
                    flags={studentFlags}
                    courses={flagCourses}
                    onAddFlag={(courseId, comment) => studentFlagsHook.addFlag(student.id, courseId, comment)}
                    onRemoveFlag={studentFlagsHook.removeFlag}
                    onClose={() => setFlagModalOpen(false)}
                />
            )}
            {mergeModalMount.mounted && (
                <MergeModal
                    key={`merge-${mergeModalMount.key}`}
                    open={mergeModalOpen}
                    student={student}
                    onClose={() => setMergeModalOpen(false)}
                    onSuccess={async (survivingId) => {
                        if (!survivingId) {
                            onClose();
                            return;
                        }
                        try {
                            const updated = await fetchStudent(survivingId);
                            onStudentUpdated?.(updated);
                            queryClient.invalidateQueries({ queryKey: studentRecordKey(survivingId) });
                            queryClient.invalidateQueries({ queryKey: ['enrollments', 'by_student', survivingId] });
                            queryClient.invalidateQueries({ queryKey: ['outcomes_graduates', 'by_student', survivingId] });
                            notify({ message: 'Students merged', type: 'success' });
                        } catch {
                            onClose();
                        }
                    }}
                />
            )}
            {outcomeModalMount.mounted && shownOutcome && (
                <OutcomeEditModal
                    key={`outcome-${outcomeModalMount.key}`}
                    isOpen={!!editingOutcome}
                    person={shownOutcome}
                    onSave={handleSaveOutcome}
                    onClose={() => setEditingOutcome(null)}
                    onSaved={() => {
                        queryClient.invalidateQueries({ queryKey: ['outcomes_graduates'] });
                        queryClient.invalidateQueries({ queryKey: ['analytics_employment_statuses_v1'] });
                        notify({ message: 'Employment status updated', type: 'success' });
                    }}
                />
            )}
        </>
    );
}

/** Course date of an enrollment with its days, time and place (when they are set). */
function SessionLine({ session }: { session: CourseSession | null }) {
    if (!sessionHasSchedule(session)) return null;
    const days = sessionDays(session);
    const time = days.length > 1 && hasDayOverrides(session) ? '' : formatTimeRange(session.start_time, session.end_time);
    return (
        <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted" title={sessionTooltip(session)} data-testid="student-session">
            <span className="inline-flex items-center gap-1"><Calendar size={11} />{formatDateLongWithWeekday(session.date)}{days.length > 1 ? ` · ${days.length} days` : ''}</span>
            {time && <span className="inline-flex items-center gap-1"><Clock size={11} />{time}</span>}
            {session.location && <span className="inline-flex items-center gap-1 min-w-0"><MapPin size={11} className="shrink-0" /><span className="truncate">{session.location}</span></span>}
        </span>
    );
}
