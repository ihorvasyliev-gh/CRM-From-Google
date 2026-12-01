import { useEffect, useId, useState } from 'react';
import {
    AlertCircle,
    ArrowRight,
    Briefcase,
    Check,
    CheckCircle2,
    Copy,
    Info,
    Loader2,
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
import { formatDisplayDate } from '../lib/dateUtils';
import { getAvatarGradient } from '../lib/types';
import { errorMessage } from '../lib/errors';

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
    onOpenProfile?: (id: string) => void;
    onSaveOutcome: (person: CallModePerson, values: OutcomeValues) => Promise<void>;
    onMarkNoAnswer: (person: CallModePerson) => Promise<void>;
    onSkip: (person: CallModePerson) => Promise<void>;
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
    onOpenProfile,
    onSaveOutcome,
    onMarkNoAnswer,
    onSkip,
    onCallSkipped,
    onClose,
}: OutcomeCallModeModalProps) {
    const idPrefix = useId();
    const [answerChoice, setAnswerChoice] = useState<'working' | 'not_working' | null>(null);
    const [startedMonth, setStartedMonth] = useState('');
    const [fieldOfWork, setFieldOfWork] = useState('');
    const [employmentType, setEmploymentType] = useState('');
    const [busyAction, setBusyAction] = useState<'save' | 'no_answer' | 'skip' | null>(null);
    const [error, setError] = useState('');
    const [phoneCopied, setPhoneCopied] = useState(false);

    const personId = person?.id ?? null;

    // Reset inline form whenever the modal moves to a new person
    useEffect(() => {
        setAnswerChoice(null);
        setStartedMonth(person?.started_month || '');
        setFieldOfWork(person?.field_of_work || '');
        setEmploymentType(person?.employment_type || '');
        setError('');
        setPhoneCopied(false);
        setBusyAction(null);
    }, [personId, person?.started_month, person?.field_of_work, person?.employment_type]);

    useEffect(() => {
        if (!phoneCopied) return;
        const timer = setTimeout(() => setPhoneCopied(false), 1600);
        return () => clearTimeout(timer);
    }, [phoneCopied]);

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

    async function handleCopyPhone() {
        if (!displayPhone) return;
        try {
            await navigator.clipboard?.writeText(displayPhone);
            setPhoneCopied(true);
        } catch {
            // Number stays selectable right on the card
        }
    }

    async function handleSaveAnswer(e: React.FormEvent) {
        e.preventDefault();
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
            });
        } catch (err) {
            console.error(err);
            setError(errorMessage(err, 'Could not save the outcome. Try again.'));
        } finally {
            setBusyAction(null);
        }
    }

    async function handleNoAnswer() {
        if (!person || isBusy) return;
        setBusyAction('no_answer');
        setError('');
        try {
            await onMarkNoAnswer(person);
        } catch (err) {
            console.error(err);
            setError(errorMessage(err, 'Could not mark no answer. Try again.'));
        } finally {
            setBusyAction(null);
        }
    }

    async function handleSkip() {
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
    }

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
                    <p className="text-xs text-muted mt-0.5 tabular-nums">
                        Done this session: <span className="font-semibold text-primary">{doneCount}</span>
                        {' · '}
                        Left in queue: <span className="font-semibold text-primary">{remainingCount}</span>
                    </p>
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
                                    <p className="text-xs text-muted truncate mt-0.5">{person.email}</p>
                                )}
                                <div className="flex flex-wrap items-center gap-1.5 mt-2">
                                    <TrackingBadge status={person.tracking_status} />
                                    {person.is_working !== null && (
                                        <EmploymentBadge status={person.tracking_status} row={person} />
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
                            </div>
                        </div>

                        {/* Reserved phone display + dial/copy actions */}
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

                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                                <p className="text-2xl font-bold tracking-tight text-primary tabular-nums select-all">
                                    {displayPhone || 'No phone'}
                                </p>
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
                                        <MonthPicker label="Started month" value={startedMonth} onChange={setStartedMonth} />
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
                <div className="px-5 py-3.5 border-t border-border-subtle bg-surface-elevated/40 flex items-center gap-2.5 shrink-0">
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
                        title="Release this person without marking and move to the next"
                    >
                        {busyAction === 'skip'
                            ? <Loader2 size={14} className="animate-spin" />
                            : <SkipForward size={14} aria-hidden />}
                        <span>Skip</span>
                    </button>
                </div>
            )}
        </DialogLayer>
    );
}
