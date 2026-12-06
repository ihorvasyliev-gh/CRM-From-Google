import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { RealtimePostgresUpdatePayload } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';
import { showNotification } from '../lib/notifications';
import { useAuth } from '../contexts/AuthContext';
import { getUserRole } from '../lib/roles';
import { subscribeWithRetry } from '../lib/realtimeSync';
import {
    isGlobalRealtimeActive,
    subscribeGlobalRealtimeOwner,
    subscribeGlobalRealtimeTable,
    type RealtimeTablePayload,
} from '../lib/realtimeBus';
import { ENROLLMENTS_KEY, isPartialList } from '../lib/enrollmentCache';
import type { EnrollmentRow } from './useEnrollments';
import { fullName } from '../lib/types';
import { formatDisplayDate } from '../lib/dateUtils';
import { toast } from '../lib/toast';
import { isRecentLocalConfirmation, pushNotificationEvent } from '../lib/notificationCenter';
import type { NavigateFn } from '../lib/navigation';

/** A confirmation is new if it was stamped in the update itself (confirmation flows set confirmed_at = now()). */
const NEW_CONFIRMATION_WINDOW_MS = 2 * 60 * 1000;

/**
 * Whether an UPDATE of a confirmed enrollment is the confirmation itself rather than a later edit
 * (notes, priority, reminder…). Realtime sends only the primary key as the old row (the table has
 * no REPLICA IDENTITY FULL), so the old status can't be compared; both timestamps here come from
 * the database, so the browser's clock doesn't matter.
 */
export function isNewConfirmation(payload: Pick<RealtimePostgresUpdatePayload<{ confirmed_at: string | null }>, 'commit_timestamp' | 'new'>): boolean {
    const confirmedAt = Date.parse(payload.new.confirmed_at ?? '');
    const committedAt = Date.parse(payload.commit_timestamp);
    if (Number.isNaN(confirmedAt) || Number.isNaN(committedAt)) return false;
    return Math.abs(committedAt - confirmedAt) <= NEW_CONFIRMATION_WINDOW_MS;
}

export interface ConfirmationNotifierOptions {
    onNavigate?: NavigateFn;
    onOpenStudentDetail?: (studentId: string) => void;
}

/**
 * Listens for enrollment confirmations via the shared root `global_sync` Realtime channel
 * (falling back to a dedicated channel only when mounted standalone in isolation):
 * - ignores manual confirmations made in this browser tab (no self-push spam)
 * - reuses cached `['enrollments']` rows & cohort counts to avoid redundant DB queries
 * - records online confirmations in the Header NotificationBell + shows an in-app toast
 * - fires a clickable native browser notification when permission is granted
 * - detects when a cohort reaches its `max_capacity` and alerts the coordinator
 */
export function useConfirmationNotifier(options: ConfirmationNotifierOptions = {}) {
    const { user } = useAuth();
    const queryClient = useQueryClient();
    const globalActive = useSyncExternalStore(subscribeGlobalRealtimeOwner, isGlobalRealtimeActive);
    // Track IDs we've already notified to avoid duplicates from optimistic updates
    const notifiedIds = useRef<Set<string>>(new Set());
    const notifiedFullKeys = useRef<Set<string>>(new Set());
    const optionsRef = useRef(options);

    useEffect(() => {
        optionsRef.current = options;
    }, [options]);

    useEffect(() => {
        if (!user) return;
        // Only admins receive enrollment confirmation notifications
        if (getUserRole(user) !== 'admin') return;

        const handleEnrollmentUpdate = async (payload: RealtimeTablePayload) => {
            if (payload.eventType && payload.eventType !== 'UPDATE') return;
            const next = payload.new as {
                id?: string;
                status?: string;
                confirmed_at?: string | null;
                confirmed_date?: string | null;
            } | undefined;
            if (!next?.id || next.status !== 'confirmed') return;

            if (!isNewConfirmation({
                commit_timestamp: payload.commit_timestamp ?? '',
                new: { confirmed_at: next.confirmed_at ?? null },
            })) {
                return;
            }

            const id = next.id;
            // Skip confirmations performed manually by this admin tab
            if (isRecentLocalConfirmation(id)) return;
            // De-duplicate
            if (notifiedIds.current.has(id)) return;
            notifiedIds.current.add(id);

            // Reuse the already-cached enrollment row when available (avoids extra DB round-trip)
            const cachedList = queryClient.getQueryData<EnrollmentRow[]>(ENROLLMENTS_KEY);
            const cachedRow = cachedList?.find(e => e.id === id);

            let row: {
                student_id?: string | null;
                course_id?: string | null;
                confirmed_date?: string | null;
                students: { first_name: string; last_name: string } | null;
                courses: { name: string; max_capacity?: number | null } | null;
            } | null = null;

            if (cachedRow?.students && cachedRow?.courses) {
                row = {
                    student_id: cachedRow.student_id,
                    course_id: cachedRow.course_id,
                    confirmed_date: next.confirmed_date ?? cachedRow.confirmed_date ?? null,
                    students: cachedRow.students,
                    courses: cachedRow.courses,
                };
            } else {
                const { data } = await supabase
                    .from('enrollments')
                    .select('student_id, course_id, confirmed_date, students(first_name, last_name), courses(name, max_capacity)')
                    .eq('id', id)
                    .single();
                if (!data) return;
                row = data as unknown as NonNullable<typeof row>;
            }

            const studentName = fullName(row.students) || 'A student';
            const courseName = row.courses?.name || 'a course';
            const courseDate = row.confirmed_date ? row.confirmed_date.split('T')[0] : undefined;
            const dateLabel = courseDate ? ` (${formatDisplayDate(courseDate)})` : '';
            const body = `${studentName} confirmed for ${courseName}${dateLabel}`;

            const openTarget = () => {
                if (row.course_id) {
                    optionsRef.current.onNavigate?.('enrollments', {
                        courseId: row.course_id,
                        ...(courseDate ? { courseDate } : {}),
                        status: 'confirmed',
                    });
                } else if (row.student_id) {
                    optionsRef.current.onOpenStudentDetail?.(row.student_id);
                }
            };

            pushNotificationEvent({
                id: `confirm-${id}`,
                kind: 'confirmation',
                title: 'Enrollment Confirmed',
                body,
                navTab: row.course_id ? 'enrollments' : undefined,
                navState: row.course_id
                    ? { courseId: row.course_id, ...(courseDate ? { courseDate } : {}), status: 'confirmed' }
                    : undefined,
                studentId: row.course_id ? undefined : (row.student_id ?? undefined),
            });

            toast.success(body, {
                action: {
                    label: 'Open',
                    kind: 'navigate',
                    onClick: openTarget,
                },
            });

            const notif = showNotification('✅ Enrollment Confirmed', {
                body,
                icon: '/icon-192.png',
                tag: `confirm-${id}`, // prevents duplicate system notifications
            });
            if (notif) {
                notif.onclick = () => {
                    window.focus();
                    openTarget();
                };
            }

            // Check if this confirmation filled the cohort to 100% capacity
            const maxCapacity = row.courses?.max_capacity ?? null;
            if (maxCapacity && maxCapacity > 0 && row.course_id && courseDate) {
                const fullKey = `${row.course_id}|${courseDate}`;
                if (!notifiedFullKeys.current.has(fullKey)) {
                    let count: number | null;
                    if (cachedList && !isPartialList()) {
                        let cachedCount = 0;
                        let sawThisRow = false;
                        for (const e of cachedList) {
                            if (e.course_id !== row.course_id) continue;
                            if (e.id === id) {
                                sawThisRow = true;
                                cachedCount += 1;
                                continue;
                            }
                            if ((e.status === 'confirmed' || e.status === 'completed') && e.confirmed_date?.slice(0, 10) === courseDate) {
                                cachedCount += 1;
                            }
                        }
                        count = sawThisRow ? cachedCount : cachedCount + 1;
                    } else {
                        const res = await supabase
                            .from('enrollments')
                            .select('id', { count: 'exact', head: true })
                            .eq('course_id', row.course_id)
                            .eq('confirmed_date', courseDate)
                            .in('status', ['confirmed', 'completed']);
                        count = res.count;
                    }
                    if (typeof count === 'number' && count >= maxCapacity) {
                        notifiedFullKeys.current.add(fullKey);
                        const fullBody = `${courseName}${dateLabel} is now full (${count}/${maxCapacity})`;
                        pushNotificationEvent({
                            id: `cohort-full-${fullKey}`,
                            kind: 'cohort_full',
                            title: 'Cohort Full!',
                            body: fullBody,
                            navTab: 'enrollments',
                            navState: { courseId: row.course_id, courseDate, status: 'confirmed' },
                        });
                        toast.info(fullBody, {
                            action: {
                                label: 'View cohort',
                                kind: 'navigate',
                                onClick: () => optionsRef.current.onNavigate?.('enrollments', {
                                    courseId: row.course_id!,
                                    courseDate,
                                    status: 'confirmed',
                                }),
                            },
                        });
                    }
                }
            }

            // Keep the set from growing indefinitely using FIFO eviction
            if (notifiedIds.current.size > 500) {
                const oldestId = notifiedIds.current.values().next().value;
                if (oldestId) notifiedIds.current.delete(oldestId);
            }
        };

        if (globalActive) {
            return subscribeGlobalRealtimeTable('enrollments', payload => {
                void handleEnrollmentUpdate(payload);
            });
        }

        return subscribeWithRetry(() => supabase
            .channel('confirmation_notifier')
            .on<{ id: string; status?: string; confirmed_at: string | null; confirmed_date?: string | null }>(
                'postgres_changes',
                {
                    event: 'UPDATE',
                    schema: 'public',
                    table: 'enrollments',
                    filter: 'status=eq.confirmed',
                },
                (payload) => {
                    void handleEnrollmentUpdate({
                        eventType: 'UPDATE',
                        commit_timestamp: payload.commit_timestamp,
                        new: { ...payload.new, status: 'confirmed' },
                    });
                }
            ), 'confirmation_notifier');
    }, [user, globalActive, queryClient]);
}
