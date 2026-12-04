import { useCallback, useEffect, useId, useState } from 'react';
import {
    AlertCircle,
    ArrowLeft,
    ArrowRight,
    Briefcase,
    Check,
    CheckCircle2,
    Copy,
    Info,
    Link2,
    Loader2,
    Mail,
    Pencil,
    Phone,
    PhoneMissed,
    SkipForward,
    UserX,
    X,
} from 'lucide-react';
import DialogLayer from './ui/DialogLayer';
import { MonthPicker } from './ui/DatePicker';
import { TrackingBadge, EmploymentBadge } from './OutcomeBadges';
import { formatActiveColleaguesLabel } from '../lib/callClaims';
import type { OutcomeValues } from './OutcomeEditModal';
import { EMPLOYMENT_TYPES, type OutcomeTrackingStatus } from '../lib/employmentTypes';
import { formatPhoneDisplay, formatPhoneForCall } from '../lib/contactUtils';
import { formatDisplayDate, todayISO } from '../lib/dateUtils';
import { getAvatarGradient } from '../lib/types';
import { errorMessage } from '../lib/errors';

const NOTE_CHIPS = ['Voicemail', 'Call back later', 'Wrong number'] as const;

export interface CallModePerson {
    id: string;
    first_name: string;
    last_name: string;
    email: string;
    phone: string | null;
    tracking_status: OutcomeTrackingStatus;
    is_working: boolean | null;
    started_month: string | null;
    field_of_work: string | null;
    employment_type: string | null;
    last_sent_at: string | null;
    called_no_answer_at: string | null;
    call_attempts?: number;
    notes?: string | null;
    courses?: string[];
    completed_date?: string | null;
    external_ref?: string | null;
    list_name?: string | null;
}

export interface CallModeSessionStats {
    answered: number;
    noAnswer: number;
    skipped: number;
}

interface OutcomeCallModeModalProps {
    open: boolean;
    person: CallModePerson | null;
    loadingNext: boolean;
    /** Number of eligible people left in the queue (including the current card when present). */
    remainingCount: number;
    stats: CallModeSessionStats;
    retryNoAnswer: boolean;
    claimsAvailable: boolean;
    activeColleagues: string[];
    skippedCount: number;
    canGoBack?: boolean;
    includeCalledToday?: boolean;
    surveyUrl?: string;
    onOpenProfile?: (id: string) => void;
    onSaveOutcome: (person: CallModePerson, values: OutcomeValues) => Promise<void>;
    onMarkNoAnswer: (person: CallModePerson, notes?: string | null) => Promise<void>;
    onSkip: (person: CallModePerson) => Promise<void>;
    onGoBack?: () => Promise<void>;
    onToggleIncludeCalledToday?: (next: boolean) => void;
    onEmailSurvey?: (person: CallModePerson) => void;
    onUpdatePhone?: (person: CallModePerson, nextPhone: string) => Promise<void>;
    onCallSkipped?: () => Promise<void>;
    onClose: () => void;
}

export default function OutcomeCallModeModal({
    open,
    person,
    loadingNext,
    remainingCount,
    stats,
    retryNoAnswer,
    claimsAvailable,
    activeColleagues,
    skippedCount,
    canGoBack = false,
    includeCalledToday = false,
    surveyUrl,
    onOpenProfile,
    onSaveOutcome,
    onMarkNoAnswer,
    onSkip,
    onGoBack,
    onToggleIncludeCalledToday,
    onEmailSurvey,
    onUpdatePhone,
    onCallSkipped,
    onClose,
}: OutcomeCallModeModalProps) {
    const idPrefix = useId();
    const [answerChoice, setAnswerChoice] = useState<'working' | 'not_working' | null>(null);
    const [startedMonth, setStartedMonth] = useState('');
    const [fieldOfWork, setFieldOfWork] = useState('');
    const [employmentType, setEmploymentType] = useState('');
    const [notes, setNotes] = useState('');
    const [notesTouched, setNotesTouched] = useState(false);
    const [busyAction, setBusyAction] = useState<'save' | 'no_answer' | 'skip' | 'back' | null>(null);
    const [error, setError] = useState('');
    const [phoneCopied, setPhoneCopied] = useState(false);
    const [emailCopied, setEmailCopied] = useState(false);
    const [surveyCopied, setSurveyCopied] = useState(false);
    const [editingPhone, setEditingPhone] = useState(false);
    const [phoneDraft, setPhoneDraft] = useState('');
    const [savingPhone, setSavingPhone] = useState(false);

    const personId = person?.id ?? null;
    const personStartedMonth = person?.started_month ?? '';
    const personFieldOfWork = person?.field_of_work ?? '';
    const personEmploymentType = person?.employment_type ?? '';
    const personNotes = person?.notes ?? '';
    const personPhone = person?.phone ?? '';

    // Reset inline form whenever the modal moves to a new person
    useEffect(() => {
        setAnswerChoice(null);
        setStartedMonth(personStartedMonth);
        setFieldOfWork(personFieldOfWork);
        setEmploymentType(personEmploymentType);
        setNotes(personNotes);
        setNotesTouched(false);
        setError('');
        setPhoneCopied(false);
        setEmailCopied(false);
        setSurveyCopied(false);
        setEditingPhone(false);
        setPhoneDraft(personPhone);
        setSavingPhone(false);
        setBusyAction(null);
    }, [personId, personStartedMonth, personFieldOfWork, personEmploymentType, personNotes, personPhone]);

    useEffect(() => {
        if (!phoneCopied) return;
        const timer = setTimeout(() => setPhoneCopied(false), 1600);
        return () => clearTimeout(timer);
    }, [phoneCopied]);

    useEffect(() => {
        if (!emailCopied) return;
        const timer = setTimeout(() => setEmailCopied(false), 1600);
        return () => clearTimeout(timer);
    }, [emailCopied]);

    useEffect(() => {
        if (!surveyCopied) return;
        const timer = setTimeout(() => setSurveyCopied(false), 1600);
        return () => clearTimeout(timer);
    }, [surveyCopied]);

    const doneCount = stats.answered + stats.noAnswer;
    const isBusy = busyAction !== null || loadingNext;

    const fullDisplayName = person
        ? (`${person.first_name} ${person.last_name}`.trim() || person.email || 'Contact')
        : '';
    const initials = person
        ? `${person.first_name?.[0] || person.email?.[0] || ''}${person.last_name?.[0] || ''}`.toUpperCase()
        : '';
    const displayPhone = person?.phone ? formatPhoneDisplay(person.phone) : '';
    const telUrl = formatPhoneForCall(person?.phone);
    const maxMonth = todayISO().slice(0, 7);

    const handleCopyPhone = useCallback(async () => {
        if (!displayPhone) return;
        try {
            await navigator.clipboard?.writeText(displayPhone);
            setPhoneCopied(true);
        } catch {
            // Number stays selectable right on the card
        }
    }, [displayPhone]);

    const handleCopyEmail = useCallback(async () => {
        const email = person?.email?.trim();
        if (!email) return;
        try {
            await navigator.clipboard?.writeText(email);
            setEmailCopied(true);
        } catch {
            // Ignore clipboard errors
        }
    }, [person?.email]);

    const handleCopySurveyLink = useCallback(async () => {
        if (!surveyUrl) return;
        try {
            await navigator.clipboard?.writeText(surveyUrl);
            setSurveyCopied(true);
        } catch {
            // Ignore clipboard errors
        }
    }, [surveyUrl]);

    const submitAnswer = useCallback(async () => {
        if (!person || !answerChoice || isBusy) return;
        setBusyAction('save');
        setError('');
        const working = answerChoice === 'working';
        try {
            await onSaveOutcome(person, {
                tracking_status: 'responded',
                is_working: working,
                started_month: working ? (startedMonth || null) : null,
                field_of_work: working ? (fieldOfWork.trim() || null) : null,
                employment_type: working ? (employmentType || null) : null,
                ...(notesTouched ? { notes: notes.trim() || null } : {}),
            });
        } catch (err) {
            console.error(err);
            setError(errorMessage(err, 'Could not save the outcome. Try again.'));
        } finally {
            setBusyAction(null);
        }
    }, [person, answerChoice, isBusy, onSaveOutcome, startedMonth, fieldOfWork, employmentType, notesTouched, notes]);

    function handleSaveAnswer(e: React.FormEvent) {
        e.preventDefault();
        void submitAnswer();
    }

    const handleNoAnswer = useCallback(async () => {
        if (!person || isBusy) return;
        setBusyAction('no_answer');
        setError('');
        try {
            if (notesTouched) {
                await onMarkNoAnswer(person, notes.trim() || null);
            } else {
                await onMarkNoAnswer(person);
            }
        } catch (err) {
            console.error(err);
            setError(errorMessage(err, 'Could not mark no answer. Try again.'));
        } finally {
            setBusyAction(null);
        }
    }, [person, isBusy, onMarkNoAnswer, notesTouched, notes]);

    const handleSkip = useCallback(async () => {
        if (!person || isBusy) return;
        setBusyAction('skip');
        setError('');
        try {
            await onSkip(person);
        } catch (err) {
            console.error(err);
            setError(errorMessage(err, 'Could not move to the next contact.'));
        } finally {
            setBusyAction(null);
        }
    }, [person, isBusy, onSkip]);

    const handleGoBack = useCallback(async () => {
        if (!canGoBack || !onGoBack || isBusy) return;
        setBusyAction('back');
        setError('');
        try {
            await onGoBack();
        } catch (err) {
            console.error(err);
            setError(errorMessage(err, 'Could not restore the previous contact.'));
        } finally {
            setBusyAction(null);
        }
    }, [canGoBack, onGoBack, isBusy]);

    async function handleSavePhoneEdit() {
        if (!person || !onUpdatePhone || savingPhone) return;
        const cleaned = phoneDraft.trim();
        if (!cleaned) {
            setError('Enter a phone number or cancel.');
            return;
        }
        setSavingPhone(true);
        setError('');
        try {
            await onUpdatePhone(person, cleaned);
            setEditingPhone(false);
        } catch (err) {
            console.error(err);
            setError(errorMessage(err, 'Could not update the phone number.'));
        } finally {
            setSavingPhone(false);
        }
    }

    function appendNoteChip(chip: string) {
        setNotesTouched(true);
        setNotes(prev => {
            const trimmed = prev.trim();
            if (!trimmed) return chip;
            if (trimmed.toLowerCase().includes(chip.toLowerCase())) return prev;
            return `${trimmed}; ${chip}`;
        });
    }

    // Desktop keyboard hotkeys while Call Mode is open
    useEffect(() => {
        if (!open || loadingNext || editingPhone) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (busyAction !== null) return;
            // Ctrl/Cmd+Enter saves even while focus is inside notes or sector input
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && person && answerChoice !== null) {
                e.preventDefault();
                void submitAnswer();
                return;
            }
            if (e.ctrlKey || e.metaKey || e.altKey) return;
            const target = e.target as HTMLElement | null;
            const tag = target?.tagName;
            if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;

            const key = e.key.toLowerCase();
            if ((key === 'b' || key === 'z') && canGoBack && onGoBack) {
                e.preventDefault();
                void handleGoBack();
                return;
            }
            if (!person) return;
            if (key === 'c') {
                e.preventDefault();
                void handleCopyPhone();
            } else if (key === 'w') {
                e.preventDefault();
                setAnswerChoice(prev => prev === 'working' ? null : 'working');
            } else if (key === 'u') {
                e.preventDefault();
                setAnswerChoice(prev => prev === 'not_working' ? null : 'not_working');
            } else if (key === 'n') {
                e.preventDefault();
                void handleNoAnswer();
            } else if (key === 's') {
                e.preventDefault();
                void handleSkip();
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [
        open, loadingNext, editingPhone, busyAction, person, answerChoice,
        canGoBack, onGoBack, submitAnswer, handleGoBack, handleCopyPhone, handleNoAnswer, handleSkip,
    ]);

    return (
        <DialogLayer
            open={open}
            onClose={onClose}
            dismissible={!busyAction}
            labelledBy="call-mode-title"
            className="z-100 flex items-end sm:items-center justify-center p-0 sm:p-4"
            backdropClassName="bg-background/80 backdrop-blur-xs"
            panelClassName="bg-surface rounded-t-3xl sm:rounded-2xl shadow-float border border-border-subtle w-full max-w-lg overflow-hidden flex flex-col max-h-[92vh]"
        >
            {/* Header */}
            <div className="flex items-center justify-between gap-2 px-5 py-4 border-b border-border-subtle shrink-0">
                <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                        <span className="inline-flex items-center gap-1.5 text-sm font-bold text-primary" id="call-mode-title">
                            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse shrink-0" aria-hidden />
                            {retryNoAnswer ? 'Retry Call Mode' : 'Call Mode'}
                        </span>
                        {activeColleagues.length > 0 && (
                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/35">
                                <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse shrink-0" aria-hidden />
                                {formatActiveColleaguesLabel(activeColleagues)}
                            </span>
                        )}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-0.5">
                        <p className="text-xs text-muted tabular-nums">
                            Done this session: <span className="font-semibold text-primary">{doneCount}</span>
                            {' · '}
                            Left in queue: <span className="font-semibold text-primary">{remainingCount}</span>
                        </p>
                        {retryNoAnswer && onToggleIncludeCalledToday && (
                            <button
                                type="button"
                                aria-pressed={includeCalledToday}
                                onClick={() => onToggleIncludeCalledToday(!includeCalledToday)}
                                className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border transition-colors cursor-pointer ${
                                    includeCalledToday
                                        ? 'bg-brand-500/15 text-brand-700 dark:text-brand-300 border-brand-500/40'
                                        : 'bg-surface-elevated text-muted hover:text-primary border-border-subtle'
                                }`}
                            >
                                {includeCalledToday ? 'Including called today' : 'Include called today'}
                            </button>
                        )}
                    </div>
                </div>
                <button
                    type="button"
                    onClick={onClose}
                    disabled={busyAction !== null}
                    aria-label="End call session"
                    className="inline-flex items-center gap-1 text-xs font-semibold text-muted hover:text-primary px-2.5 py-1.5 rounded-xl hover:bg-surface-elevated border border-border-subtle transition-colors disabled:opacity-50 cursor-pointer shrink-0"
                >
                    <span>End</span>
                    <X size={15} />
                </button>
            </div>

            {/* Body */}
            <div className="p-5 overflow-y-auto custom-scrollbar space-y-4">
                {!claimsAvailable && (
                    <div className="flex items-start gap-2 text-xs text-muted bg-surface-elevated/80 border border-border-subtle rounded-xl px-3 py-2.5">
                        <Info size={14} className="shrink-0 mt-0.5 text-brand-500" aria-hidden />
                        <span>
                            Running in local mode. Apply <code className="font-mono text-[11px]">supabase/102_outcome_call_claims.sql</code> in Supabase to enable live multi-caller locking across devices.
                        </span>
                    </div>
                )}

                {loadingNext ? (
                    <div className="py-14 flex flex-col items-center justify-center gap-3 text-center">
                        <Loader2 size={28} className="animate-spin text-emerald-500" />
                        <p className="text-sm font-medium text-muted">Claiming next available contact…</p>
                    </div>
                ) : !person ? (
                    <div className="py-8 text-center space-y-4">
                        <div className="w-14 h-14 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center mx-auto">
                            <CheckCircle2 size={30} />
                        </div>
                        <div>
                            <h3 className="text-lg font-bold text-primary">Queue complete</h3>
                            <p className="text-sm text-muted mt-1">
                                No more eligible contacts left in the current filter
                                {activeColleagues.length > 0 ? ' (contacts currently held by colleagues were skipped)' : ''}.
                            </p>
                        </div>
                        <div className="grid grid-cols-3 gap-2 max-w-xs mx-auto pt-1">
                            <div className="bg-surface-elevated rounded-xl p-2.5 border border-border-subtle">
                                <p className="text-lg font-bold text-status-confirmed tabular-nums">{stats.answered}</p>
                                <p className="text-[11px] text-muted">Answered</p>
                            </div>
                            <div className="bg-surface-elevated rounded-xl p-2.5 border border-border-subtle">
                                <p className="text-lg font-bold text-status-requested tabular-nums">{stats.noAnswer}</p>
                                <p className="text-[11px] text-muted">No answer</p>
                            </div>
                            <div className="bg-surface-elevated rounded-xl p-2.5 border border-border-subtle">
                                <p className="text-lg font-bold text-primary tabular-nums">{stats.skipped}</p>
                                <p className="text-[11px] text-muted">Skipped</p>
                            </div>
                        </div>
                        <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
                            {canGoBack && onGoBack && (
                                <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => { void handleGoBack(); }}
                                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-primary bg-surface-elevated hover:bg-surface border border-border-strong rounded-xl transition-colors cursor-pointer disabled:opacity-50"
                                >
                                    <ArrowLeft size={13} aria-hidden />
                                    Back / Undo last
                                </button>
                            )}
                            {skippedCount > 0 && onCallSkipped && (
                                <button
                                    type="button"
                                    onClick={() => { void onCallSkipped(); }}
                                    className="px-4 py-2 text-xs font-semibold text-primary bg-surface-elevated hover:bg-surface border border-border-strong rounded-xl transition-colors cursor-pointer"
                                >
                                    Revisit {skippedCount} skipped
                                </button>
                            )}
                            <button
                                type="button"
                                onClick={onClose}
                                className="px-5 py-2 text-xs font-bold text-white bg-brand-600 hover:bg-brand-500 rounded-xl transition-colors shadow-xs cursor-pointer"
                            >
                                Done
                            </button>
                        </div>
                    </div>
                ) : (
                    <>
                        {/* Person identity & context */}
                        <div className="flex items-start gap-3">
                            <div className={`w-11 h-11 bg-linear-to-br ${getAvatarGradient(person.id)} rounded-full flex items-center justify-center text-white text-sm font-bold shrink-0`}>
                                {initials}
                            </div>
                            <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-2 flex-wrap">
                                    {onOpenProfile ? (
                                        <button
                                            type="button"
                                            onClick={() => onOpenProfile(person.id)}
                                            className="text-base font-bold text-primary hover:text-brand-500 hover:underline text-left truncate cursor-pointer"
                                        >
                                            {fullDisplayName}
                                        </button>
                                    ) : (
                                        <h3 className="text-base font-bold text-primary truncate">{fullDisplayName}</h3>
                                    )}
                                </div>
                                {person.email?.trim() && (
                                    <button
                                        type="button"
                                        onClick={() => { void handleCopyEmail(); }}
                                        title="Click to copy email"
                                        className="mt-0.5 inline-flex items-center gap-1 max-w-full text-xs text-muted hover:text-primary transition-colors cursor-pointer"
                                    >
                                        <span className="truncate">{person.email}</span>
                                        {emailCopied
                                            ? <Check size={11} className="text-emerald-500 shrink-0" aria-hidden />
                                            : <Copy size={11} className="opacity-60 shrink-0" aria-hidden />}
                                    </button>
                                )}
                                <div className="flex flex-wrap items-center gap-1.5 mt-2">
                                    <TrackingBadge status={person.tracking_status} />
                                    {person.is_working !== null && (
                                        <EmploymentBadge status={person.tracking_status} row={person} />
                                    )}
                                    {(person.call_attempts ?? 0) > 0 && (
                                        <span className="inline-flex items-center text-[11px] font-semibold px-2 py-0.5 rounded-full bg-surface-elevated border border-border-subtle text-primary tabular-nums">
                                            Attempt #{person.call_attempts}
                                        </span>
                                    )}
                                    {person.called_no_answer_at && (
                                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-warning/15 text-status-requested">
                                            <PhoneMissed size={10} /> Last tried {formatDisplayDate(person.called_no_answer_at)}
                                        </span>
                                    )}
                                    {person.tracking_status === 'pending' && person.last_sent_at && (
                                        <span className="text-[11px] text-muted tabular-nums">
                                            Sent {formatDisplayDate(person.last_sent_at)}
                                        </span>
                                    )}
                                </div>
                                {(person.courses?.length || person.completed_date || person.external_ref || person.list_name) && (
                                    <div className="flex flex-wrap items-center gap-1.5 mt-2">
                                        {person.courses?.map(course => (
                                            <span
                                                key={course}
                                                className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-brand-500/10 text-brand-700 dark:text-brand-300"
                                            >
                                                {course}
                                            </span>
                                        ))}
                                        {person.completed_date && (
                                            <span className="text-[11px] text-muted tabular-nums">
                                                Completed {formatDisplayDate(person.completed_date)}
                                            </span>
                                        )}
                                        {person.list_name && (
                                            <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-surface-elevated border border-border-subtle text-muted">
                                                {person.list_name}
                                            </span>
                                        )}
                                        {person.external_ref && (
                                            <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-surface-elevated border border-border-subtle text-muted">
                                                IRIS {person.external_ref}
                                            </span>
                                        )}
                                    </div>
                                )}
                                {(surveyUrl || (person.email?.trim() && onEmailSurvey)) && (
                                    <div className="flex flex-wrap items-center gap-1.5 mt-2.5">
                                        {surveyUrl && (
                                            <button
                                                type="button"
                                                onClick={() => { void handleCopySurveyLink(); }}
                                                className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1 rounded-lg bg-surface-elevated hover:bg-surface border border-border-subtle text-muted hover:text-primary transition-colors cursor-pointer"
                                            >
                                                {surveyCopied ? <Check size={11} className="text-emerald-500" /> : <Link2 size={11} />}
                                                <span>{surveyCopied ? 'Survey link copied' : 'Copy survey link'}</span>
                                            </button>
                                        )}
                                        {person.email?.trim() && onEmailSurvey && (
                                            <button
                                                type="button"
                                                onClick={() => onEmailSurvey(person)}
                                                className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1 rounded-lg bg-surface-elevated hover:bg-surface border border-border-subtle text-muted hover:text-primary transition-colors cursor-pointer"
                                            >
                                                <Mail size={11} />
                                                <span>Email survey</span>
                                            </button>
                                        )}
                                    </div>
                                )}
                            </div>
                        </div>

                        {/* Reserved phone display + dial/copy/edit actions */}
                        <div className="rounded-2xl bg-emerald-500/8 border border-emerald-500/25 p-4 space-y-3">
                            <div className="flex items-center justify-between gap-2">
                                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
                                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" aria-hidden />
                                    Reserved for you
                                </span>
                                <span className="text-[11px] text-muted">
                                    Colleagues skip this person automatically
                                </span>
                            </div>

                            {editingPhone ? (
                                <div className="flex items-center gap-2">
                                    <input
                                        type="tel"
                                        autoFocus
                                        value={phoneDraft}
                                        onChange={e => setPhoneDraft(e.target.value)}
                                        onKeyDown={e => {
                                            if (e.key === 'Enter') {
                                                e.preventDefault();
                                                void handleSavePhoneEdit();
                                            } else if (e.key === 'Escape') {
                                                e.preventDefault();
                                                setEditingPhone(false);
                                                setPhoneDraft(person.phone || '');
                                            }
                                        }}
                                        placeholder="e.g. 087 123 4567"
                                        aria-label="Edit phone number"
                                        className="flex-1 bg-surface text-primary text-sm rounded-xl border border-border-strong px-3 py-2 focus:outline-hidden focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20"
                                    />
                                    <button
                                        type="button"
                                        disabled={savingPhone}
                                        onClick={() => { void handleSavePhoneEdit(); }}
                                        className="px-3 py-2 rounded-xl text-xs font-bold bg-brand-600 hover:bg-brand-500 text-white cursor-pointer disabled:opacity-50"
                                    >
                                        {savingPhone ? <Loader2 size={13} className="animate-spin" /> : 'Save'}
                                    </button>
                                    <button
                                        type="button"
                                        disabled={savingPhone}
                                        onClick={() => {
                                            setEditingPhone(false);
                                            setPhoneDraft(person.phone || '');
                                        }}
                                        className="px-2.5 py-2 rounded-xl text-xs font-semibold text-muted hover:text-primary bg-surface border border-border-subtle cursor-pointer"
                                    >
                                        Cancel
                                    </button>
                                </div>
                            ) : (
                                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                                    <div className="flex items-center gap-2 min-w-0">
                                        <p className="text-2xl font-bold tracking-tight text-primary tabular-nums select-all truncate">
                                            {displayPhone || 'No phone'}
                                        </p>
                                        {onUpdatePhone && (
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setPhoneDraft(person.phone || '');
                                                    setEditingPhone(true);
                                                }}
                                                title="Edit phone number"
                                                aria-label="Edit phone number"
                                                className="p-1.5 rounded-lg text-muted hover:text-primary hover:bg-surface/80 transition-colors cursor-pointer shrink-0"
                                            >
                                                <Pencil size={13} />
                                            </button>
                                        )}
                                    </div>
                                    <div className="flex items-center gap-2 shrink-0">
                                        {telUrl && (
                                            <a
                                                href={telUrl}
                                                className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 h-10 px-4 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-500 text-white shadow-xs transition-all active:scale-[0.98]"
                                            >
                                                <Phone size={14} aria-hidden />
                                                <span>Call</span>
                                            </a>
                                        )}
                                        {displayPhone && (
                                            <button
                                                type="button"
                                                onClick={() => { void handleCopyPhone(); }}
                                                className={`flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 h-10 px-3.5 rounded-xl text-xs font-semibold border transition-all cursor-pointer ${
                                                    phoneCopied
                                                        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35'
                                                        : 'bg-surface text-primary border-border-strong hover:border-brand-500/50'
                                                }`}
                                            >
                                                {phoneCopied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
                                                <span>{phoneCopied ? 'Copied' : 'Copy'}</span>
                                            </button>
                                        )}
                                    </div>
                                </div>
                            )}
                        </div>

                        {/* Inline outcome form */}
                        <form onSubmit={handleSaveAnswer} className="space-y-4">
                            <div>
                                <p id={`${idPrefix}-outcome-label`} className="text-xs font-semibold text-muted uppercase tracking-wider mb-2">
                                    Did they answer? Record employment status
                                </p>
                                <div role="group" aria-labelledby={`${idPrefix}-outcome-label`} className="grid grid-cols-2 gap-2.5">
                                    <button
                                        type="button"
                                        disabled={isBusy}
                                        aria-pressed={answerChoice === 'working'}
                                        onClick={() => setAnswerChoice(prev => prev === 'working' ? null : 'working')}
                                        className={`flex items-center justify-center gap-2 h-11 px-4 rounded-xl text-sm font-semibold border transition-all cursor-pointer disabled:opacity-50 ${
                                            answerChoice === 'working'
                                                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/45 shadow-xs'
                                                : 'bg-background text-primary border-border-strong hover:border-emerald-500/40'
                                        }`}
                                    >
                                        <Briefcase size={15} aria-hidden />
                                        <span>Working</span>
                                    </button>
                                    <button
                                        type="button"
                                        disabled={isBusy}
                                        aria-pressed={answerChoice === 'not_working'}
                                        onClick={() => setAnswerChoice(prev => prev === 'not_working' ? null : 'not_working')}
                                        className={`flex items-center justify-center gap-2 h-11 px-4 rounded-xl text-sm font-semibold border transition-all cursor-pointer disabled:opacity-50 ${
                                            answerChoice === 'not_working'
                                                ? 'bg-orange-500/15 text-orange-700 dark:text-orange-300 border-orange-500/45 shadow-xs'
                                                : 'bg-background text-primary border-border-strong hover:border-orange-500/40'
                                        }`}
                                    >
                                        <UserX size={15} aria-hidden />
                                        <span>Not working</span>
                                    </button>
                                </div>
                            </div>

                            {answerChoice === 'working' && (
                                <div className="space-y-3.5 pt-2 border-t border-border-subtle animate-fadeIn">
                                    <div>
                                        <p className="text-xs font-semibold text-muted mb-1.5 uppercase tracking-wider">
                                            Started Month
                                        </p>
                                        <MonthPicker label="Started month" value={startedMonth} max={maxMonth} onChange={setStartedMonth} />
                                    </div>
                                    <div>
                                        <label htmlFor={`${idPrefix}-field`} className="block text-xs font-semibold text-muted mb-1.5 uppercase tracking-wider">
                                            Field / Sector
                                        </label>
                                        <input
                                            id={`${idPrefix}-field`}
                                            type="text"
                                            value={fieldOfWork}
                                            onChange={e => setFieldOfWork(e.target.value)}
                                            placeholder="e.g. IT, Hospitality, Healthcare..."
                                            className="w-full bg-surface text-primary text-sm rounded-xl border border-border-subtle px-3.5 py-2 focus:outline-hidden focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20 transition-all font-medium placeholder:text-muted/40"
                                        />
                                    </div>
                                    <div>
                                        <p id={`${idPrefix}-emp-type`} className="text-xs font-semibold text-muted mb-2 uppercase tracking-wider">
                                            Employment Type
                                        </p>
                                        <div role="group" aria-labelledby={`${idPrefix}-emp-type`} className="grid grid-cols-2 gap-2">
                                            {EMPLOYMENT_TYPES.map(opt => (
                                                <button
                                                    key={opt.value}
                                                    type="button"
                                                    aria-pressed={employmentType === opt.value}
                                                    onClick={() => setEmploymentType(prev => prev === opt.value ? '' : opt.value)}
                                                    className={`py-2 px-3 rounded-xl text-xs font-semibold border transition-all cursor-pointer ${
                                                        employmentType === opt.value
                                                            ? 'bg-brand-500/15 text-brand-700 dark:text-brand-300 border-brand-500/40 shadow-xs'
                                                            : 'bg-background text-muted border-border-strong hover:text-primary'
                                                    }`}
                                                >
                                                    {opt.label}
                                                </button>
                                            ))}
                                        </div>
                                    </div>
                                </div>
                            )}

                            {/* Call notes + quick chips */}
                            <div className="space-y-1.5">
                                <div className="flex items-center justify-between gap-2 flex-wrap">
                                    <label htmlFor={`${idPrefix}-notes`} className="text-xs font-semibold text-muted uppercase tracking-wider">
                                        Call notes
                                    </label>
                                    <div className="flex flex-wrap items-center gap-1">
                                        {NOTE_CHIPS.map(chip => (
                                            <button
                                                key={chip}
                                                type="button"
                                                disabled={isBusy}
                                                onClick={() => appendNoteChip(chip)}
                                                className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-surface-elevated hover:bg-surface border border-border-subtle text-muted hover:text-primary transition-colors cursor-pointer"
                                            >
                                                + {chip}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                                <textarea
                                    id={`${idPrefix}-notes`}
                                    rows={2}
                                    value={notes}
                                    onChange={e => {
                                        setNotes(e.target.value);
                                        setNotesTouched(true);
                                    }}
                                    placeholder="e.g. Call back after 4pm, left voicemail, wrong number…"
                                    className="w-full bg-surface text-primary text-xs rounded-xl border border-border-subtle px-3 py-2 focus:outline-hidden focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20 transition-all placeholder:text-muted/50 resize-none"
                                />
                            </div>

                            {answerChoice !== null && (
                                <button
                                    type="submit"
                                    disabled={isBusy}
                                    className="w-full h-11 inline-flex items-center justify-center gap-2 rounded-xl text-sm font-bold text-white bg-brand-600 hover:bg-brand-500 shadow-xs transition-all active:scale-[0.99] disabled:opacity-60 cursor-pointer"
                                >
                                    {busyAction === 'save' ? (
                                        <Loader2 size={16} className="animate-spin" />
                                    ) : (
                                        <>
                                            <span>Save &ldquo;{answerChoice === 'working' ? 'Working' : 'Not working'}&rdquo; &amp; Next</span>
                                            <ArrowRight size={15} aria-hidden />
                                        </>
                                    )}
                                </button>
                            )}
                        </form>

                        {error && (
                            <div className="flex items-center gap-2 text-xs text-red-500 bg-red-500/10 border border-red-500/20 rounded-xl px-3 py-2">
                                <AlertCircle size={14} className="shrink-0" />
                                <span>{error}</span>
                            </div>
                        )}
                    </>
                )}
            </div>

            {/* Bottom quick-advance bar while a contact is active */}
            {person && !loadingNext && (
                <div className="px-5 py-3 border-t border-border-subtle bg-surface-elevated/40 space-y-2 shrink-0">
                    <div className="flex items-center gap-2">
                        {canGoBack && onGoBack && (
                            <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => { void handleGoBack(); }}
                                title="Go back and undo the last contact (B)"
                                className="h-10 inline-flex items-center justify-center gap-1 px-3 rounded-xl text-xs font-semibold text-muted hover:text-primary bg-surface hover:bg-surface-elevated border border-border-strong transition-all active:scale-[0.98] disabled:opacity-50 cursor-pointer shrink-0"
                            >
                                {busyAction === 'back'
                                    ? <Loader2 size={14} className="animate-spin" />
                                    : <ArrowLeft size={14} aria-hidden />}
                                <span className="hidden sm:inline">Back</span>
                            </button>
                        )}
                        <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => { void handleNoAnswer(); }}
                            className="flex-1 h-10 inline-flex items-center justify-center gap-2 px-4 rounded-xl text-xs font-bold bg-warning/15 hover:bg-warning/25 text-status-requested border border-warning/35 transition-all active:scale-[0.98] disabled:opacity-50 cursor-pointer"
                        >
                            {busyAction === 'no_answer'
                                ? <Loader2 size={14} className="animate-spin" />
                                : <PhoneMissed size={14} aria-hidden />}
                            <span>No answer → Next</span>
                        </button>
                        <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => { void handleSkip(); }}
                            className="h-10 inline-flex items-center justify-center gap-1.5 px-4 rounded-xl text-xs font-semibold text-muted hover:text-primary bg-surface hover:bg-surface-elevated border border-border-strong transition-all active:scale-[0.98] disabled:opacity-50 cursor-pointer"
                            title="Release this person without marking and move to the next (S)"
                        >
                            {busyAction === 'skip'
                                ? <Loader2 size={14} className="animate-spin" />
                                : <SkipForward size={14} aria-hidden />}
                            <span>Skip</span>
                        </button>
                    </div>
                    <p className="hidden sm:block text-[10px] text-muted text-center">
                        Shortcuts: <kbd className="font-mono font-semibold text-primary">C</kbd> Copy phone ·{' '}
                        <kbd className="font-mono font-semibold text-primary">W</kbd> Working ·{' '}
                        <kbd className="font-mono font-semibold text-primary">U</kbd> Not working ·{' '}
                        <kbd className="font-mono font-semibold text-primary">N</kbd> No answer ·{' '}
                        <kbd className="font-mono font-semibold text-primary">S</kbd> Skip
                        {canGoBack && <> · <kbd className="font-mono font-semibold text-primary">B</kbd> Undo</>}
                        {' · '}<kbd className="font-mono font-semibold text-primary">Ctrl+↵</kbd> Save
                    </p>
                </div>
            )}
        </DialogLayer>
    );
}

