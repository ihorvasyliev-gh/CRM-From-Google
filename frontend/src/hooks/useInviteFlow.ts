import { useState, useCallback, useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';
import type { EnrollmentRow } from './useEnrollments';
import { daysBetween, formatDateLong, formatDateLongWithWeekday, formatDayDateShort, normalizeDateList, todayISO } from '../lib/dateUtils';
import {
    buildEmailBodyHtml,
    buildEmailSubject,
    buildInviteFollowUpHtml,
    buildInviteFollowUpSubject,
    buildRescheduleNoticeHtml,
    buildRescheduleNoticeSubject,
} from '../lib/emailTemplates';
import type { QueryClient } from '@tanstack/react-query';
import { fullName, getCoursePill, type Course, type CourseEmailInfo } from '../lib/types';
import { takeEnrollmentSnapshot } from '../lib/enrollmentStatus';
import { registerBoardUndo, undoStatusChange, UNDO_TOAST_MS } from '../lib/statusUndo';
import type { ShowToast, ToastData } from '../lib/toast';
import { setReminderSentStatus } from '../lib/reminders';
import { fetchOptedOutEmails, partitionByOptOut, skippedNote } from '../lib/emailOptOut';
import { formatWhatsAppInviteMessage } from '../lib/contactUtils';
import { getInviteDeadline, formatTimeLeft } from '../lib/inviteDeadline';
import {
    emptySession, normalizeSession, SESSION_COLUMNS, sessionDays, sessionFromRow, sessionHasSchedule, sessionToRow, subjectDateLabel,
    type CourseSession,
} from '../lib/courseSessions';
import { COURSE_SESSIONS_QUERY_KEY } from './useCourseSessions';
import { cancelListReload, refreshCachedEnrollments, restoreCachedRows } from '../lib/enrollmentCache';
import { openMailtoOrHelper } from '../lib/mailtoHelper';
import { courseEmailTemplatesKey, fetchCourseEmailTemplates } from '../lib/queries';
import { pluralize } from '../lib/plural';

export interface DateStats {
    pending: number;
    confirmed: number;
}

interface UseInviteFlowProps {
    enrollments: EnrollmentRow[];
    setEnrollments: React.Dispatch<React.SetStateAction<EnrollmentRow[]>>;
    clearSelection: () => void;
    showToast: ShowToast;
}

/** The course's own text for the email course card (reads cached ['courses'] / ['course_email_templates', id] first). */
async function fetchCourseInfo(courseId: string | undefined, queryClient?: QueryClient): Promise<CourseEmailInfo | null> {
    if (!courseId) return null;
    const cached = queryClient?.getQueryData<Course[]>(['courses'])?.find(c => c.id === courseId);
    if (cached && cached.email_templates !== undefined) {
        return cached.email_templates ?? null;
    }
    const cachedTemplates = queryClient?.getQueryData<CourseEmailInfo | null>(courseEmailTemplatesKey(courseId));
    if (cachedTemplates !== undefined) return cachedTemplates;
    try {
        const info = await fetchCourseEmailTemplates(courseId);
        queryClient?.setQueryData(courseEmailTemplatesKey(courseId), info);
        queryClient?.setQueryData<Course[]>(['courses'], prev =>
            prev ? prev.map(c => (c.id === courseId ? { ...c, email_templates: info } : c)) : prev,
        );
        return info;
    } catch (err) {
        console.warn('Course email text unavailable (is migration 68 applied?):', err);
        return null;
    }
}

/** Time, place and days of one course date (none if not set or migration 79 isn't applied). */
async function fetchSession(courseId: string | undefined, date: string): Promise<CourseSession | null> {
    if (!courseId || !date) return null;
    try {
        const { data, error } = await supabase
            .from('invite_dates')
            .select(SESSION_COLUMNS)
            .eq('course_id', courseId)
            .eq('invite_date', date)
            .maybeSingle();
        if (error) throw error;
        const session = data ? sessionFromRow(data) : null;
        return sessionHasSchedule(session) ? session : null;
    } catch (err) {
        console.warn('Course date schedule unavailable (is migration 79 applied?):', err);
        return null;
    }
}

/** Statuses an invitation replaces only when the organizer chose such a row knowingly. */
const PLACED_STATUSES = ['confirmed', 'completed'];

/** Who an invitation is for. placedIds: those who already had a place when the dialog opened. */
interface InviteTarget {
    ids: string[];
    bulk: boolean;
    placedIds: string[];
    /** The enrollments being invited, as they were when the dialog opened */
    people: EnrollmentRow[];
}

/** Time & place of an invitation that aren't tied to one course date. */
type SessionDefaults = Pick<CourseSession, 'start_time' | 'end_time' | 'location'>;
const NO_DEFAULTS: SessionDefaults = { start_time: null, end_time: null, location: null };

/** A start time that isn't before its end time (both HH:MM). */
const badRange = (start: string | null | undefined, end: string | null | undefined) => !!start && !!end && start >= end;

/** Why the schedule can't be saved, or null. */
export function scheduleProblem(sessions: CourseSession[]): string | null {
    for (const s of sessions) {
        if (badRange(s.start_time, s.end_time)) return 'The end time must be after the start time.';
        if (sessionDays(s).some(d => badRange(d.start ?? s.start_time, d.end ?? s.end_time))) return 'A day ends before it starts — check its time.';
    }
    return null;
}

/** Short token link to the confirmation page; null if a multi-date link can't be made. */
async function createConfirmLink(courseId: string | undefined, dates: string[]): Promise<string | null> {
    const isMulti = dates.length > 1;
    try {
        const { data: token, error } = isMulti
            ? await supabase.rpc('create_confirmation_token_multi', { p_course_id: courseId, p_course_dates: dates })
            : await supabase.rpc('create_confirmation_token', { p_course_id: courseId, p_course_date: dates[0] });
        if (!error && token) return `${window.location.origin}/c/${token}`;
        if (isMulti) {
            console.error('Multi-date token generation failed:', error);
            return null;
        }
    } catch (err) {
        console.error('Token generation failed, using long URL:', err);
        if (isMulti) return null;
    }
    // The legacy long URL can carry only one date
    return `${window.location.origin}/confirm?course_id=${courseId || ''}&date=${dates[0]}`;
}

/** Put the HTML email on the clipboard and open a BCC draft in the mail client (or bulk helper when too long). */
async function copyHtmlAndOpenDraft(
    htmlBody: string,
    emails: (string | null | undefined)[],
    subject: string,
    note: string,
    showToast: ShowToast,
    toastOptions?: Pick<ToastData, 'action' | 'duration'>,
) {
    let copied = true;
    try {
        await navigator.clipboard.write([new ClipboardItem({
            'text/html': new Blob([htmlBody], { type: 'text/html' }),
            'text/plain': new Blob(['Please view this email in an HTML-compatible client.'], { type: 'text/plain' }),
        })]);
    } catch (err) {
        console.error('Failed to copy HTML to clipboard:', err);
        copied = false;
    }

    const { openedDirectly } = openMailtoOrHelper({
        emails,
        subject,
        html: htmlBody,
        title: subject,
    });

    if (!openedDirectly) {
        const msg = `Too many recipients for a single mailto link — opened batch & webmail helper${note}`;
        if (toastOptions) showToast(msg, 'info', toastOptions);
        else showToast(msg, 'info');
    } else if (copied) {
        const msg = `HTML template copied! Press Ctrl+V in your email client.${note}`;
        if (toastOptions) showToast(msg, 'success', toastOptions);
        else showToast(msg, 'success');
    } else {
        if (toastOptions) showToast('Could not copy HTML to clipboard.', 'error', toastOptions);
        else showToast('Could not copy HTML to clipboard.', 'error');
    }
}

function noEmailNote(count: number): string {
    return count > 0 ? ` · ${count} without email skipped` : '';
}

export interface ReminderSentTarget {
    courseId: string;
    courseName: string;
    date: string;
    dayBefore: boolean;
}

/**
 * Attendance reminder for confirmed people (one course + date): copies the email and opens
 * a BCC draft. Status stays unchanged. Returns false if nothing was sent.
 * A course that is tomorrow (any time of day) gets the "day before" text instead.
 */
export async function sendReminderEmail(
    selected: EnrollmentRow[],
    showToast: ShowToast,
    onMarkSent?: (target: ReminderSentTarget) => void,
): Promise<boolean> {
    const confirmed = selected.filter(e => e.status === 'confirmed');
    if (confirmed.length === 0) {
        showToast('Reminders go to confirmed people — none selected.', 'error');
        return false;
    }
    // Date the person confirmed for (older rows only have the invited date)
    const courseDate = (e: EnrollmentRow) => (e.confirmed_date || e.invited_date || '').split('T')[0];
    // One email = one course card, so everyone must share the course and date
    if (new Set(confirmed.map(e => `${e.course_id}|${courseDate(e)}`)).size > 1) {
        showToast('Select people from one course and the same date to send a reminder.', 'error');
        return false;
    }

    const withEmail = confirmed.filter(e => !!e.students?.email?.trim());
    const missingEmailCount = confirmed.length - withEmail.length;
    if (withEmail.length === 0) {
        showToast('None of the confirmed people have an email address — no reminder sent.', 'error');
        return false;
    }

    let optedOut: Set<string>;
    try {
        optedOut = await fetchOptedOutEmails(withEmail.map(e => e.students?.email));
    } catch (err) {
        console.error('Failed to check the unsubscribe list:', err);
        showToast('Could not check the unsubscribe list. Please try again.', 'error');
        return false;
    }
    const { allowed, skipped } = partitionByOptOut(withEmail, e => e.students?.email, optedOut);
    if (allowed.length === 0) {
        showToast(
            missingEmailCount > 0
                ? 'Everyone selected has unsubscribed or has no email — no reminder sent.'
                : 'Everyone selected has unsubscribed from emails — no reminder sent.',
            'error',
        );
        return false;
    }

    const first = allowed[0];
    const date = courseDate(first);
    const courseName = getCoursePill(first);
    const [courseInfo, session] = await Promise.all([fetchCourseInfo(first.course_id), fetchSession(first.course_id, date)]);
    // Multi-day courses are reminded about before their first day (the date they are kept under)
    const dayBefore = Boolean(date && daysBetween(todayISO(), date) === 1);
    const kind = dayBefore ? 'reminder_tomorrow' : 'reminder';
    const htmlBody = buildEmailBodyHtml(courseName, date ? formatDateLongWithWeekday(date) : '', undefined, undefined, undefined, Boolean(first.courses?.requires_english), kind, courseInfo, session ? [session] : null);

    const notConfirmed = selected.length - confirmed.length;
    const note = skippedNote(skipped.length)
        + noEmailNote(missingEmailCount)
        + (notConfirmed ? ` · ${notConfirmed} not confirmed skipped` : '')
        + (kind === 'reminder_tomorrow' ? ' · course is tomorrow — day-before text used' : '');
    const subjectDate = session ? subjectDateLabel([session]) : date ? formatDateLong(date) : '';
    const markTarget = onMarkSent && first.course_id && date
        ? { courseId: first.course_id, courseName, date, dayBefore }
        : null;
    await copyHtmlAndOpenDraft(
        htmlBody,
        allowed.map(e => e.students?.email),
        buildEmailSubject(courseName, subjectDate, undefined, kind),
        note,
        showToast,
        markTarget
            ? {
                duration: 9000,
                action: {
                    label: 'Mark reminder sent',
                    kind: 'default',
                    onClick: () => onMarkSent?.(markTarget),
                },
            }
            : undefined,
    );
    return true;
}

/**
 * Gentle follow-up email for invited people who haven't responded yet.
 * Reuses/creates their /c/:token link and leaves `invited_at` untouched.
 */
export async function sendFollowUpEmail(selected: EnrollmentRow[], showToast: ShowToast): Promise<boolean> {
    const invited = selected.filter(e => e.status === 'invited');
    if (invited.length === 0) {
        showToast('Follow-up emails go to invited people — none selected.', 'error');
        return false;
    }
    const datesOf = (e: EnrollmentRow) => {
        const list = e.invited_dates?.length
            ? normalizeDateList(e.invited_dates.map(d => d.split('T')[0]))
            : e.invited_date
                ? [e.invited_date.split('T')[0]]
                : [];
        return list;
    };
    const keys = new Set(invited.map(e => `${e.course_id}|${datesOf(e).join(',')}`));
    if (keys.size > 1) {
        showToast('Select invited people from one course and the same invited dates to send a follow-up.', 'error');
        return false;
    }
    const first = invited[0];
    const dates = datesOf(first);
    if (!first.course_id || dates.length === 0) {
        showToast('No invited course date found for the selected people.', 'error');
        return false;
    }

    const withEmail = invited.filter(e => !!e.students?.email?.trim());
    const missingEmailCount = invited.length - withEmail.length;
    if (withEmail.length === 0) {
        showToast('None of the selected invited people have an email address.', 'error');
        return false;
    }

    let optedOut: Set<string>;
    try {
        optedOut = await fetchOptedOutEmails(withEmail.map(e => e.students?.email));
    } catch (err) {
        console.error('Failed to check the unsubscribe list:', err);
        showToast('Could not check the unsubscribe list. Please try again.', 'error');
        return false;
    }
    const { allowed, skipped } = partitionByOptOut(withEmail, e => e.students?.email, optedOut);
    if (allowed.length === 0) {
        showToast('Everyone selected has unsubscribed or has no email — no follow-up sent.', 'error');
        return false;
    }

    const confirmLink = await createConfirmLink(first.course_id, dates);
    if (!confirmLink) {
        showToast('Could not create the confirmation link.', 'error');
        return false;
    }
    const [courseInfo, ...fetchedSessions] = await Promise.all([
        fetchCourseInfo(first.course_id),
        ...dates.map(d => fetchSession(first.course_id, d)),
    ]);
    const sessions = dates.map((d, i) => fetchedSessions[i] ?? emptySession(d));
    const courseName = getCoursePill(first);
    const subjectDate = subjectDateLabel(sessions);

    // Compute remaining deadline label from the first person if still active
    const deadline = getInviteDeadline(first.invited_at, first.response_days, Date.now());
    const remainingLabel = deadline && !deadline.isExpired ? formatTimeLeft(deadline.remainingMs) : undefined;

    const htmlBody = buildInviteFollowUpHtml(
        courseName,
        dates.map(formatDateLongWithWeekday),
        confirmLink,
        remainingLabel,
        courseInfo,
        sessions,
    );
    const notInvited = selected.length - invited.length;
    const note = skippedNote(skipped.length)
        + noEmailNote(missingEmailCount)
        + (notInvited ? ` · ${notInvited} not invited skipped` : '');

    await copyHtmlAndOpenDraft(
        htmlBody,
        allowed.map(e => e.students?.email),
        buildInviteFollowUpSubject(courseName, subjectDate),
        note,
        showToast,
    );
    return true;
}

/**
 * Sends a reschedule notice email to confirmed participants whose course date changed.
 */
export async function sendRescheduleNoticeEmail(
    people: EnrollmentRow[],
    oldDate: string | null,
    newDate: string,
    showToast: ShowToast,
): Promise<boolean> {
    if (people.length === 0 || !newDate) return false;
    const withEmail = people.filter(e => !!e.students?.email?.trim());
    const missingEmailCount = people.length - withEmail.length;
    if (withEmail.length === 0) {
        showToast('No email addresses on file for these participants.', 'error');
        return false;
    }
    let optedOut: Set<string>;
    try {
        optedOut = await fetchOptedOutEmails(withEmail.map(e => e.students?.email));
    } catch {
        showToast('Could not check the unsubscribe list.', 'error');
        return false;
    }
    const { allowed, skipped } = partitionByOptOut(withEmail, e => e.students?.email, optedOut);
    if (allowed.length === 0) {
        showToast('Everyone selected has unsubscribed from emails.', 'error');
        return false;
    }
    const first = allowed[0];
    const courseName = getCoursePill(first);
    const session = await fetchSession(first.course_id, newDate);
    const htmlBody = buildRescheduleNoticeHtml(
        courseName,
        oldDate ? formatDayDateShort(oldDate) : null,
        formatDateLongWithWeekday(newDate),
        session,
    );
    await copyHtmlAndOpenDraft(
        htmlBody,
        allowed.map(e => e.students?.email),
        buildRescheduleNoticeSubject(courseName, formatDateLong(newDate)),
        skippedNote(skipped.length) + noEmailNote(missingEmailCount),
        showToast,
    );
    return true;
}

/**
 * Extracts a shared upcoming invited date (or multi-date list) when re-inviting people who are
 * already invited to a future course date, so the modal starts from their current date instead of
 * jumping to another cohort.
 */
function sharedUpcomingInviteDates(chosen: readonly EnrollmentRow[], today: string): string[] | null {
    if (chosen.length === 0 || !chosen.every(e => e.status === 'invited')) return null;
    const dateLists = chosen.map(e => {
        const list = e.invited_dates && e.invited_dates.length > 1
            ? normalizeDateList(e.invited_dates.map(d => d.split('T')[0]))
            : e.invited_date
                ? [e.invited_date.split('T')[0]]
                : [];
        return list.filter(d => d >= today);
    });
    if (dateLists.some(l => l.length === 0)) return null;
    const firstKey = dateLists[0].join(',');
    if (dateLists.every(l => l.join(',') === firstKey)) return dateLists[0];
    return null;
}

export function useInviteFlow({
    enrollments,
    setEnrollments,
    clearSelection,
    showToast
}: UseInviteFlowProps) {
    const queryClient = useQueryClient();
    const [inviteDateTarget, setInviteDateTarget] = useState<InviteTarget | null>(null);
    const [inviteDate, setInviteDate] = useState(todayISO());
    // Multi-date mode: several groups of the same course, the student picks one date
    const [multiDate, setMultiDate] = useState(false);
    const [inviteDates, setInviteDates] = useState<string[]>([]);
    const [responseDays, setResponseDays] = useState(7);
    const [savedInviteDates, setSavedInviteDates] = useState<string[]>([]);
    const [targetCourseId, setTargetCourseId] = useState<string | null>(null);
    // Time, place and days of each course date: as saved, and as edited in this dialog
    const [savedSessions, setSavedSessions] = useState<Record<string, CourseSession>>({});
    const [sessionDrafts, setSessionDrafts] = useState<Record<string, CourseSession>>({});
    // Time & place a new course date starts with: the course's latest, then whatever was last typed
    const [sessionDefaults, setSessionDefaults] = useState<SessionDefaults>(NO_DEFAULTS);
    // False until migration 79 adds the schedule columns
    const [scheduleSupported, setScheduleSupported] = useState(true);
    const [submitting, setSubmitting] = useState(false);
    const [reminding, setReminding] = useState(false);
    const [followingUp, setFollowingUp] = useState(false);
    const [copyingLink, setCopyingLink] = useState(false);
    const [copyingWhatsApp, setCopyingWhatsApp] = useState(false);
    const [targetCourseInfo, setTargetCourseInfo] = useState<CourseEmailInfo | null>(null);
    const [lastInviteEmail, setLastInviteEmail] = useState<{
        courseName: string;
        subject: string;
        htmlBody: string;
        emails: (string | null | undefined)[];
    } | null>(null);

    const fetchSeqRef = useRef(0);

    /** The course's upcoming dates; the next one is preselected unless a date was preset or picked meanwhile. */
    function showSavedDates(upcoming: string[], keepPreset = false) {
        setSavedInviteDates(upcoming);
        if (!keepPreset && upcoming.length) {
            setInviteDate(prev => (prev === todayISO() ? upcoming[0] : prev));
        }
    }

    async function fetchCourseDates(courseId: string, keepPreset = false) {
        const seq = ++fetchSeqRef.current;
        if (courseId !== targetCourseId) {
            setSavedInviteDates([]);
        }
        setTargetCourseId(courseId);
        const today = todayISO();
        const { data, error } = await supabase
            .from('invite_dates')
            .select(SESSION_COLUMNS)
            .eq('course_id', courseId)
            .order('invite_date', { ascending: true });
        if (seq !== fetchSeqRef.current) return;
        if (error) {
            console.warn('Course date schedules unavailable (is migration 79 applied?):', error);
            setScheduleSupported(false);
            const { data: plain } = await supabase
                .from('invite_dates')
                .select('invite_date')
                .eq('course_id', courseId)
                .gte('invite_date', today)
                .order('invite_date', { ascending: true });
            if (seq !== fetchSeqRef.current) return;
            showSavedDates(plain ? plain.map((d: { invite_date: string }) => d.invite_date) : [], keepPreset);
            return;
        }
        setScheduleSupported(true);
        const sessions = (data || []).map(sessionFromRow).filter((s): s is CourseSession => !!s);
        showSavedDates(sessions.map(s => s.date).filter(d => d >= today), keepPreset);
        setSavedSessions(Object.fromEntries(sessions.map(s => [s.date, s])));
        // The course's latest date with a time or place sets the defaults for a new date
        const latest = [...sessions].reverse().find(s => s.start_time || s.end_time || s.location);
        setSessionDefaults(latest ? { start_time: latest.start_time, end_time: latest.end_time, location: latest.location } : NO_DEFAULTS);
    }

    function openInviteModal(ids: string[], bulk: boolean) {
        const chosen = enrollments.filter(e => ids.includes(e.id));
        // One invitation has one confirmation link and one set of dates, both for a single course
        if (new Set(chosen.map(e => e.course_id)).size > 1) {
            showToast('Select people from one course to invite: the confirmation link works for one course only.', 'error');
            return;
        }
        // The board asks before re-inviting people who have a place; anyone else who
        // confirms while this dialog is open keeps their place (see inviteMutation)
        const placedIds = chosen.filter(e => PLACED_STATUSES.includes(e.status)).map(e => e.id);
        const today = todayISO();
        const preset = sharedUpcomingInviteDates(chosen, today);
        setInviteDateTarget({ ids, bulk, placedIds, people: chosen });
        if (preset && preset.length > 1) {
            setMultiDate(true);
            setInviteDates(preset);
            setInviteDate(preset[0]);
        } else if (preset && preset.length === 1) {
            setMultiDate(false);
            setInviteDates([]);
            setInviteDate(preset[0]);
        } else {
            setMultiDate(false);
            setInviteDates([]);
            setInviteDate(today);
        }
        setResponseDays(chosen.length === 1 && chosen[0].response_days ? chosen[0].response_days : 7);
        setSavedSessions({});
        setSessionDrafts({});
        setSessionDefaults(NO_DEFAULTS);
        const first = enrollments.find(e => ids.includes(e.id));
        if (first && first.course_id) {
            fetchCourseDates(first.course_id, !!preset);
        } else {
            setTargetCourseId(null);
            setSavedInviteDates([]);
        }
    }

    /** The course date as it will be saved: edited here, else as saved, else a new one with the defaults. */
    function sessionFor(date: string): CourseSession {
        const saved = savedSessions[date];
        return sessionDrafts[date]
            ?? (sessionHasSchedule(saved) ? saved : { ...emptySession(date), ...sessionDefaults });
    }

    /** Edit a course date's time, place or days; a new time or place also becomes the default for new dates. */
    function updateSession(date: string, patch: Partial<Omit<CourseSession, 'date'>>) {
        if (!date) return;
        const next = { ...sessionFor(date), ...patch, date };
        setSessionDrafts(prev => ({ ...prev, [date]: next }));
        if ('start_time' in patch || 'end_time' in patch || 'location' in patch) {
            setSessionDefaults({ start_time: next.start_time, end_time: next.end_time, location: next.location });
        }
    }

    const getDateStats = useCallback((dateStr: string, courseIdOverride?: string | null): DateStats => {
        if (!dateStr) return { pending: 0, confirmed: 0 };
        const cleanDate = dateStr.split('T')[0];
        const effectiveCourseId = courseIdOverride !== undefined ? courseIdOverride : targetCourseId;
        const now = Date.now();

        let pending = 0;
        let confirmed = 0;

        for (const e of enrollments) {
            if (effectiveCourseId && e.course_id !== effectiveCourseId) continue;

            const invitedD = e.invited_date ? e.invited_date.split('T')[0] : null;
            const confirmedD = e.confirmed_date ? e.confirmed_date.split('T')[0] : null;
            // A multi-date invite is pending on every offered date
            const offeredDates = e.invited_dates && e.invited_dates.length > 0
                ? e.invited_dates.map(d => d.split('T')[0])
                : (invitedD ? [invitedD] : []);

            // Pending: status 'invited', offered date matches, and deadline not expired
            if (e.status === 'invited' && offeredDates.includes(cleanDate)) {
                const days = e.response_days ?? 7;
                const isExpired = e.invited_at
                    ? new Date(e.invited_at).getTime() + days * 24 * 60 * 60 * 1000 < now
                    : false;
                if (!isExpired) {
                    pending++;
                }
            }

            // Confirmed: status 'confirmed' and matching date
            if (e.status === 'confirmed') {
                if (confirmedD === cleanDate || (!confirmedD && invitedD === cleanDate)) {
                    confirmed++;
                }
            }
        }

        return { pending, confirmed };
    }, [enrollments, targetCourseId]);

    // Per-date participant limit of the course being invited to (null = unlimited)
    const targetMaxCapacity = targetCourseId
        ? enrollments.find(e => e.course_id === targetCourseId)?.courses?.max_capacity ?? null
        : null;

    function toggleInviteDate(date: string) {
        if (!date) return;
        setInviteDates(prev => prev.includes(date)
            ? prev.filter(d => d !== date)
            : normalizeDateList([...prev, date]));
    }

    const handleToggleMultiDate = useCallback((enabled: boolean) => {
        setMultiDate(enabled);
        if (enabled) {
            setInviteDates(prev => (prev.length === 0 && inviteDate ? [inviteDate] : prev));
        } else {
            setInviteDates(prev => {
                if (prev.length > 0) setInviteDate(prev[0]);
                return prev;
            });
        }
    }, [inviteDate]);

    // The dates the invitation will offer: one in single mode, 2+ in multi-date mode
    const selectedDates = multiDate ? inviteDates : (inviteDate ? [inviteDate] : []);
    const selectedSessions = scheduleSupported ? selectedDates.map(d => normalizeSession(sessionFor(d))) : [];
    const scheduleError = scheduleProblem(selectedSessions);
    // Places this course used before, newest first
    const locationSuggestions = [...new Set(Object.values(savedSessions).reverse().map(x => x.location).filter((l): l is string => !!l))];
    const canInvite = (multiDate ? inviteDates.length >= 2 : !!inviteDate) && !scheduleError;

    function buildInvitePayload(dates: string[], days: number) {
        const list = normalizeDateList(dates);
        return {
            status: 'invited',
            invited_date: list[0],
            invited_dates: list.length > 1 ? list : null,
            confirmed_date: null,
            invited_at: new Date().toISOString(),
            response_days: days,
        };
    }

    /** Takes an invitation back: status and dates as they were, and the days each person had to answer. */
    async function undoInvite(before: EnrollmentRow[]) {
        const undone = await undoStatusChange({
            queryClient, setEnrollments, showToast,
            undo: { snapshots: before.map(takeEnrollmentSnapshot), removed: [] },
            doneMessage: 'Invitation undone',
        });
        if (!undone) return;
        // response_days is not a status field: put it back separately
        const byDays = new Map<number | null, string[]>();
        before.forEach(e => byDays.set(e.response_days, [...(byDays.get(e.response_days) ?? []), e.id]));
        await Promise.all([...byDays].map(([days, ids]) => supabase.from('enrollments').update({ response_days: days }).in('id', ids)));
        void refreshCachedEnrollments(queryClient, before.map(e => e.id));
    }

    async function persistInviteDates(courseId: string | undefined, dates: string[], sessions: CourseSession[]) {
        if (!courseId) return;
        const plainRows = normalizeDateList(dates).map(d => ({ course_id: courseId, invite_date: d }));
        const { error: sessionError } = sessions.length > 0
            ? await supabase.from('invite_dates').upsert(sessions.map(s => sessionToRow(courseId, s)), { onConflict: 'course_id,invite_date' })
            : await supabase.from('invite_dates').upsert(plainRows, { onConflict: 'course_id,invite_date' });
        if (sessionError && sessions.length > 0) {
            console.error('Saving the course date schedule failed:', sessionError);
            await supabase.from('invite_dates').upsert(plainRows, { onConflict: 'course_id,invite_date' });
            showToast('Time & place were not saved (is migration 79 applied?)', 'error');
        }
    }

    const inviteMutation = useMutation({
        mutationFn: async ({ ids, placedIds, dates, days, sessions }: { ids: string[], placedIds: string[], dates: string[], days: number, sessions: CourseSession[] }) => {
            const first = enrollments.find(e => ids.includes(e.id));
            await persistInviteDates(first?.course_id, dates, sessions);

            const updatePayload = buildInvitePayload(dates, days);

            // A person who confirms after the dialog opened keeps their place: only the rows
            // that had one at that point (chosen knowingly) may lose it
            const placed = `(${PLACED_STATUSES.join(',')})`;
            const query = supabase
                .from('enrollments')
                .update(updatePayload)
                .in('id', ids);
            const { data, error } = await (placedIds.length > 0
                ? query.or(`status.not.in.${placed},id.in.(${placedIds.join(',')})`)
                : query.not('status', 'in', placed)
            ).select('id');
            if (error) throw error;

            const written = new Set((data ?? []).map((row: { id: string }) => row.id));
            return { ids: ids.filter(id => written.has(id)), skipped: ids.filter(id => !written.has(id)), updatePayload };
        },
        onMutate: async ({ ids, dates, days }) => {
            cancelListReload(queryClient);
            const previousEnrollments = queryClient.getQueryData<EnrollmentRow[]>(['enrollments']);

            const updatePayload = buildInvitePayload(dates, days);

            setEnrollments(prev => prev.map(e =>
                ids.includes(e.id) ? { ...e, ...updatePayload } as EnrollmentRow : e
            ));
            // The rows as they were, for Undo
            const before = (previousEnrollments ?? []).filter(e => ids.includes(e.id));
            return { previousEnrollments, before };
        },
        onSuccess: (data, _variables, context) => {
            clearSelection();
            queryClient.invalidateQueries({ queryKey: COURSE_SESSIONS_QUERY_KEY });
            // They were shown as invited straight away: put back what the database has
            if (data.skipped.length > 0) void refreshCachedEnrollments(queryClient, data.skipped);
            const kept = data.skipped.length > 0 ? ` · ${data.skipped.length} confirmed meanwhile and kept their place` : '';
            const invited = (context?.before ?? []).filter(e => data.ids.includes(e.id));
            const who = invited.length === 1 ? (fullName(invited[0].students) || '1 enrollment') : pluralize(data.ids.length, 'enrollment');
            const message = `${who} → Invited${kept}`;
            if (invited.length === 0) showToast(message, 'success');
            else {
                const runUndo = () => { void undoInvite(invited); };
                registerBoardUndo(runUndo, UNDO_TOAST_MS);
                showToast(message, 'success', {
                    action: { label: 'Undo', kind: 'undo', onClick: runUndo },
                    duration: UNDO_TOAST_MS,
                });
            }
        },
        onError: (_err, variables, context) => {
            if (context?.previousEnrollments) {
                restoreCachedRows(queryClient, context.previousEnrollments, variables.ids);
            } else {
                queryClient.invalidateQueries({ queryKey: ['enrollments'] });
            }
            showToast('Error updating status', 'error');
        }
    });

    async function handleInviteWithDate() {
        if (!inviteDateTarget || !canInvite || submitting) return;
        const { ids, placedIds } = inviteDateTarget;
        setSubmitting(true);
        try {
            inviteMutation.mutate({ ids, placedIds, dates: selectedDates, days: responseDays, sessions: selectedSessions });
            setInviteDateTarget(null);
        } finally {
            setSubmitting(false);
        }
    }

    async function handleInviteAndEmail() {
        if (!inviteDateTarget || !canInvite || submitting) return;
        setSubmitting(true);
        try {
            const targetEnrollments = enrollments.filter(e => inviteDateTarget.ids.includes(e.id));
            // Skip people without an email address (matching Outcomes: use Just Invite + Copy confirm link for WhatsApp/phone)
            const withEmail = targetEnrollments.filter(e => !!e.students?.email?.trim());
            const missingEmailCount = targetEnrollments.length - withEmail.length;
            if (withEmail.length === 0) {
                showToast('None of the selected students have an email — use Just Invite and contact by phone or WhatsApp.', 'error');
                return;
            }

            // People who unsubscribed stay in the CRM but are neither invited nor emailed
            let optedOut: Set<string>;
            try {
                optedOut = await fetchOptedOutEmails(withEmail.map(e => e.students?.email));
            } catch (err) {
                console.error('Failed to check the unsubscribe list:', err);
                showToast('Could not check the unsubscribe list. Please try again.', 'error');
                return;
            }
            const { allowed: selectedEnrollments, skipped } = partitionByOptOut(withEmail, e => e.students?.email, optedOut);
            if (selectedEnrollments.length === 0) {
                showToast(
                    missingEmailCount > 0
                        ? 'Everyone selected has unsubscribed or has no email — nobody was invited.'
                        : 'Everyone selected has unsubscribed from emails — nobody was invited.',
                    'error',
                );
                return;
            }
            const ids = selectedEnrollments.map(e => e.id);
            const dates = normalizeDateList(selectedDates);

            const first = selectedEnrollments[0];
            const courseName = first ? getCoursePill(first) : 'Course';
            const sessions = selectedSessions.length > 0 ? selectedSessions : dates.map(emptySession);
            const dateFormatted = subjectDateLabel(sessions);

            const [confirmLink, courseInfo] = await Promise.all([
                createConfirmLink(first?.course_id, dates),
                fetchCourseInfo(first?.course_id, queryClient),
            ]);
            if (!confirmLink) {
                showToast('Could not create the multi-date confirmation link. Is migration 59 applied?', 'error');
                return;
            }

            // Await the database update so mailto navigation doesn't abort the HTTP request
            let invited: string[];
            try {
                ({ ids: invited } = await inviteMutation.mutateAsync({ ids, placedIds: inviteDateTarget.placedIds, dates, days: responseDays, sessions: selectedSessions }));
            } catch (err) {
                console.error('Failed to complete invite mutation:', err);
                return;
            }
            // Whoever confirmed while the dialog was open needs no invitation
            const recipients = selectedEnrollments.filter(e => invited.includes(e.id));
            if (recipients.length === 0) {
                setInviteDateTarget(null);
                return;
            }
            const keptNote = recipients.length < selectedEnrollments.length
                ? ` · ${selectedEnrollments.length - recipients.length} confirmed meanwhile, not emailed`
                : '';

            const requiresEnglish = Boolean(first?.courses?.requires_english);
            const htmlBody = buildEmailBodyHtml(courseName, dates.map(formatDateLongWithWeekday), confirmLink, undefined, responseDays, requiresEnglish, 'invite', courseInfo, sessions);
            const subject = buildEmailSubject(courseName, dateFormatted);
            const recipientEmails = recipients.map(e => e.students?.email);
            setLastInviteEmail({ courseName, subject, htmlBody, emails: recipientEmails });
            await copyHtmlAndOpenDraft(
                htmlBody,
                recipientEmails,
                subject,
                skippedNote(skipped.length) + noEmailNote(missingEmailCount) + keptNote,
                showToast,
            );
            setInviteDateTarget(null);
        } finally {
            setSubmitting(false);
        }
    }

    /** Re-copies HTML & opens draft for the most recently sent invitation without re-mutating invited_at. */
    async function reopenLastInviteEmail() {
        if (!lastInviteEmail) return;
        await copyHtmlAndOpenDraft(
            lastInviteEmail.htmlBody,
            lastInviteEmail.emails,
            lastInviteEmail.subject,
            '',
            showToast,
        );
    }

    const dismissLastInviteEmail = useCallback(() => setLastInviteEmail(null), []);

    /** Lazily fetches course email text when the user expands the live Email Preview in InviteDateModal. */
    const loadPreviewCourseInfo = useCallback(async () => {
        const courseId = targetCourseId ?? inviteDateTarget?.people[0]?.course_id;
        if (!courseId) return;
        const info = await fetchCourseInfo(courseId, queryClient);
        setTargetCourseInfo(info);
    }, [targetCourseId, inviteDateTarget, queryClient]);

    /** Creates a short confirmation link for the chosen date(s) and copies it (handy for WhatsApp/SMS). */
    async function handleCopyConfirmLink(): Promise<boolean> {
        if (!inviteDateTarget || !canInvite || copyingLink) return false;
        setCopyingLink(true);
        try {
            const dates = normalizeDateList(selectedDates);
            const courseId = targetCourseId ?? inviteDateTarget.people[0]?.course_id;
            await persistInviteDates(courseId, dates, selectedSessions);
            const confirmLink = await createConfirmLink(courseId, dates);
            if (!confirmLink) {
                showToast('Could not create the confirmation link.', 'error');
                return false;
            }
            await navigator.clipboard.writeText(confirmLink);
            queryClient.invalidateQueries({ queryKey: COURSE_SESSIONS_QUERY_KEY });
            showToast('Confirmation link copied! Paste it in WhatsApp or SMS.', 'success');
            return true;
        } catch (err) {
            console.error('Failed to copy confirmation link:', err);
            showToast('Could not copy confirmation link.', 'error');
            return false;
        } finally {
            setCopyingLink(false);
        }
    }

    /** Copies a ready-to-send WhatsApp/SMS invitation message with course, dates, time, venue, deadline & /c/:token link. */
    async function handleCopyWhatsAppMessage(): Promise<boolean> {
        if (!inviteDateTarget || !canInvite || copyingWhatsApp) return false;
        setCopyingWhatsApp(true);
        try {
            const dates = normalizeDateList(selectedDates);
            const first = inviteDateTarget.people[0];
            const courseId = targetCourseId ?? first?.course_id;
            const courseName = first ? getCoursePill(first) : 'Course';
            await persistInviteDates(courseId, dates, selectedSessions);
            const confirmLink = await createConfirmLink(courseId, dates);
            if (!confirmLink) {
                showToast('Could not create the confirmation link.', 'error');
                return false;
            }
            const sessions = selectedSessions.length > 0 ? selectedSessions : dates.map(emptySession);
            const msg = formatWhatsAppInviteMessage({
                courseName,
                dates,
                sessions,
                responseDays,
                confirmLink,
            });
            await navigator.clipboard.writeText(msg);
            queryClient.invalidateQueries({ queryKey: COURSE_SESSIONS_QUERY_KEY });
            showToast('WhatsApp/SMS invitation message copied!', 'success');
            return true;
        } catch (err) {
            console.error('Failed to copy WhatsApp message:', err);
            showToast('Could not copy WhatsApp message.', 'error');
            return false;
        } finally {
            setCopyingWhatsApp(false);
        }
    }

    /** Copies a short /c/:token link directly for a course + date(s) cohort (used from date-group headers & StudentDetail). */
    const handleCopyCohortConfirmLink = useCallback(async (courseId: string, dates: string[]): Promise<string | null> => {
        const cleanDates = normalizeDateList(dates);
        if (!courseId || cleanDates.length === 0) return null;
        try {
            const confirmLink = await createConfirmLink(courseId, cleanDates);
            if (!confirmLink) {
                showToast('Could not create confirmation link.', 'error');
                return null;
            }
            await navigator.clipboard.writeText(confirmLink);
            showToast('Confirmation link copied!', 'success');
            return confirmLink;
        } catch (err) {
            console.error('Failed to copy cohort confirm link:', err);
            showToast('Could not copy confirmation link.', 'error');
            return null;
        }
    }, [showToast]);

    /** Remind the selected confirmed people that their course is coming up. */
    async function handleSendReminder(ids: string[]) {
        if (reminding) return;
        setReminding(true);
        try {
            const onMarkSent = ({ courseId, courseName, date, dayBefore }: ReminderSentTarget) => {
                void setReminderSentStatus(queryClient, courseId, date, dayBefore, true).then(res => {
                    if (!res.ok) {
                        showToast(`Could not save reminder status (is migration ${res.migration} applied?)`, 'error');
                        return;
                    }
                    showToast(`Marked ${courseName} reminder as sent`, 'success', {
                        duration: 8000,
                        action: {
                            label: 'Undo',
                            kind: 'undo',
                            onClick: () => {
                                void setReminderSentStatus(queryClient, courseId, date, dayBefore, false).then(r => {
                                    if (r.ok) showToast('Reminder restored to pending', 'info');
                                });
                            },
                        },
                    });
                });
            };
            if (await sendReminderEmail(enrollments.filter(e => ids.includes(e.id)), showToast, onMarkSent)) clearSelection();
        } finally {
            setReminding(false);
        }
    }

    /** Gentle follow-up email for invited people without resetting their invited_at deadline. */
    async function handleSendFollowUp(ids: string[]) {
        if (followingUp) return;
        setFollowingUp(true);
        try {
            if (await sendFollowUpEmail(enrollments.filter(e => ids.includes(e.id)), showToast)) clearSelection();
        } finally {
            setFollowingUp(false);
        }
    }

    return {
        inviteDateTarget,
        setInviteDateTarget,
        inviteDate,
        setInviteDate,
        multiDate,
        setMultiDate: handleToggleMultiDate,
        inviteDates,
        toggleInviteDate,
        selectedDates,
        selectedSessions,
        canInvite,
        submitting,
        reminding,
        followingUp,
        copyingLink,
        copyingWhatsApp,
        scheduleSupported,
        scheduleError,
        sessionFor,
        updateSession,
        locationSuggestions,
        responseDays,
        setResponseDays,
        savedInviteDates,
        targetCourseId,
        targetCourseInfo,
        targetMaxCapacity,
        lastInviteEmail,
        loadPreviewCourseInfo,
        reopenLastInviteEmail,
        dismissLastInviteEmail,
        fetchCourseDates,
        getDateStats,
        openInviteModal,
        handleInviteWithDate,
        handleInviteAndEmail,
        handleCopyConfirmLink,
        handleCopyWhatsAppMessage,
        handleCopyCohortConfirmLink,
        handleSendReminder,
        handleSendFollowUp,
    };
}

/** Everything the invite dialogs need from useInviteFlow. */
export type InviteFlow = ReturnType<typeof useInviteFlow>;
