import { supabase } from './supabase';
import type { GraduateRow } from '../hooks/useOutcomes';

/** Before migration 90 the column doesn't exist: say what to do instead of a raw database error. */
export function callMarkErrorMessage(error: { code?: string; message?: string } | null | undefined): string {
    const msg = error?.message ?? '';
    if (error?.code === '42703' || error?.code === 'PGRST204' || msg.includes('called_no_answer_at')) {
        return 'Run migration 90 in the Supabase SQL editor first, then try again.';
    }
    return 'Could not save the call mark. Try again.';
}

function isMissingMigration104Column(error: { code?: string; message?: string } | null | undefined): boolean {
    if (!error) return false;
    const msg = error.message ?? '';
    return (error.code === '42703' || error.code === 'PGRST204')
        && (msg.includes('call_attempts') || msg.includes('notes'));
}

export interface CallMarkOptions {
    notes?: string | null;
    /** Increment call_attempts when setting a non-null calledAt timestamp (default true). */
    incrementAttempt?: boolean;
    /** Explicit call_attempts value (e.g. when restoring from Undo). */
    callAttempts?: number;
}

/**
 * Marks (or clears) "called, no answer" for a graduate. The tracking status stays as it is:
 * a graduate with no survey row yet gets one with status 'not_contacted', which still reads as Not Contacted.
 */
export async function setGraduateCallMark(
    grad: GraduateRow,
    calledAt: string | null,
    options?: CallMarkOptions,
) {
    if (grad.tracking_status === 'not_contacted' && calledAt) {
        // Adds the row only if it's missing, so a survey sent meanwhile is never undone
        const { error } = await supabase
            .from('employment_status')
            .upsert(
                { student_id: grad.student_id, email: grad.email, status: 'not_contacted' },
                { onConflict: 'student_id', ignoreDuplicates: true },
            );
        if (error) throw error;
    }

    const payload: Record<string, unknown> = { called_no_answer_at: calledAt };
    if (options?.callAttempts !== undefined) {
        payload.call_attempts = options.callAttempts;
    } else if (calledAt && options?.incrementAttempt !== false) {
        payload.call_attempts = (grad.call_attempts ?? 0) + 1;
    }
    if (options?.notes !== undefined) {
        payload.notes = options.notes;
    }

    const { error } = await supabase
        .from('employment_status')
        .update(payload)
        .eq('student_id', grad.student_id);
    if (error) {
        if (isMissingMigration104Column(error)) {
            const { error: fallbackError } = await supabase
                .from('employment_status')
                .update({ called_no_answer_at: calledAt })
                .eq('student_id', grad.student_id);
            if (fallbackError) throw fallbackError;
            return;
        }
        throw error;
    }
}

/** Marks (or clears) "called, no answer" for a contact in an external list; the status stays as it is. */
export async function setContactCallMark(
    contactId: string,
    calledAt: string | null,
    options?: CallMarkOptions & { currentAttempts?: number },
) {
    const payload: Record<string, unknown> = { called_no_answer_at: calledAt };
    if (options?.callAttempts !== undefined) {
        payload.call_attempts = options.callAttempts;
    } else if (calledAt && options?.incrementAttempt !== false && options?.currentAttempts !== undefined) {
        payload.call_attempts = options.currentAttempts + 1;
    }
    if (options?.notes !== undefined) {
        payload.notes = options.notes;
    }

    const { error } = await supabase
        .from('outreach_contacts')
        .update(payload)
        .eq('id', contactId);
    if (error) {
        if (isMissingMigration104Column(error)) {
            const fallbackPayload: Record<string, unknown> = { called_no_answer_at: calledAt };
            if (options?.notes !== undefined) fallbackPayload.notes = options.notes;
            const { error: fallbackError } = await supabase
                .from('outreach_contacts')
                .update(fallbackPayload)
                .eq('id', contactId);
            if (fallbackError) throw fallbackError;
            return;
        }
        throw error;
    }
}
