// ─── Email opt-outs (unsubscribe list) ─────────────────────────
// People who asked not to receive emails. They stay in the database but are
// left out of every mailing: course invitations, outcome and outreach surveys.
// Table: email_opt_outs (migration 62).
import type { QueryClient } from '@tanstack/react-query';
import { supabase } from './supabase';
import { fetchAllPages } from './queries';

export const EMAIL_OPT_OUTS_KEY = ['email_opt_outs'] as const;
const OPT_OUT_CACHE_FRESH_MS = 5 * 60 * 1000;

let optOutQueryClient: QueryClient | null = null;

/** Registers the app's QueryClient so fetchOptedOutEmails can reuse the live ['email_opt_outs'] cache. */
export function configureEmailOptOutCache(client: QueryClient | null): void {
    optOutQueryClient = client;
}

export interface EmailOptOut {
    email: string;
    note: string | null;
    opted_out_at: string;
}

export function normalizeEmail(email: string | null | undefined): string {
    return (email ?? '').trim().toLowerCase();
}

/** PostgREST / Postgres codes for "the table doesn't exist yet" (migration 62 not applied). */
function isMissingTable(error: { code?: string } | null): boolean {
    return error?.code === 'PGRST205' || error?.code === '42P01';
}

const CHUNK = 100;

function readCachedOptOuts(): Set<string> | null {
    if (!optOutQueryClient) return null;
    const rows = optOutQueryClient.getQueryData<EmailOptOut[]>(EMAIL_OPT_OUTS_KEY);
    const state = optOutQueryClient.getQueryState(EMAIL_OPT_OUTS_KEY);
    if (!rows || !state || state.isInvalidated || !state.dataUpdatedAt) return null;
    if (Date.now() - state.dataUpdatedAt >= OPT_OUT_CACHE_FRESH_MS) return null;
    return new Set(rows.map(row => normalizeEmail(row.email)).filter(Boolean));
}

/**
 * Which of these emails have unsubscribed? Returns normalized addresses.
 * Reuses the live React Query `['email_opt_outs']` cache when fresh (0 network round-trips);
 * otherwise queries Supabase directly in chunks. Before migration 62 is applied nobody is
 * treated as unsubscribed; any other error is thrown so a mailing never silently ignores the list.
 */
export async function fetchOptedOutEmails(emails: (string | null | undefined)[]): Promise<Set<string>> {
    const unique = [...new Set(emails.map(normalizeEmail).filter(Boolean))];
    if (unique.length === 0) return new Set<string>();

    const cached = readCachedOptOuts();
    if (cached) {
        const optedOut = new Set<string>();
        for (const addr of unique) {
            if (cached.has(addr)) optedOut.add(addr);
        }
        return optedOut;
    }

    const optedOut = new Set<string>();
    for (let i = 0; i < unique.length; i += CHUNK) {
        const { data, error } = await supabase
            .from('email_opt_outs')
            .select('email')
            .in('email', unique.slice(i, i + CHUNK));
        if (error) {
            if (isMissingTable(error)) return optedOut;
            throw error;
        }
        (data ?? []).forEach((row: { email: string }) => optedOut.add(row.email));
    }
    return optedOut;
}

/** Split recipients into those we may email and those who unsubscribed. */
export function partitionByOptOut<T>(
    items: T[],
    getEmail: (item: T) => string | null | undefined,
    optedOut: Set<string>,
): { allowed: T[]; skipped: T[] } {
    const allowed: T[] = [];
    const skipped: T[] = [];
    for (const item of items) {
        (optedOut.has(normalizeEmail(getEmail(item))) ? skipped : allowed).push(item);
    }
    return { allowed, skipped };
}

/** Short note for toasts, e.g. " · 2 unsubscribed skipped". */
export function skippedNote(count: number): string {
    return count > 0 ? ` · ${count} unsubscribed skipped` : '';
}

export async function listEmailOptOuts(): Promise<EmailOptOut[]> {
    return fetchAllPages<EmailOptOut>((from, to) => {
        type QueryLike = PromiseLike<{ data: EmailOptOut[] | null; error: unknown }> & {
            order?: (col: string) => QueryLike;
            range?: (f: number, t: number) => PromiseLike<{ data: EmailOptOut[] | null; error: unknown }>;
        };
        let q = supabase
            .from('email_opt_outs')
            .select('email, note, opted_out_at')
            .order('opted_out_at', { ascending: false }) as unknown as QueryLike;
        if (typeof q?.order === 'function') q = q.order('email');
        return typeof q?.range === 'function' ? q.range(from, to) : q;
    });
}

/** Same as listEmailOptOuts, but returns [] before migration 62 is applied (for UI badges). */
export async function listEmailOptOutsSafe(): Promise<EmailOptOut[]> {
    try {
        return await listEmailOptOuts();
    } catch (error) {
        if (isMissingTable(error as { code?: string } | null)) return [];
        throw error;
    }
}

export interface OptOutResult {
    email: string;
    students: number;
    contacts: number;
}

export async function optOutEmail(email: string, note?: string): Promise<OptOutResult> {
    const normalized = normalizeEmail(email);
    const cleanedNote = note?.trim() || null;
    const { data, error } = await supabase.rpc('opt_out_email', { p_email: normalized, p_note: cleanedNote });
    if (error) throw error;
    if (optOutQueryClient) {
        optOutQueryClient.setQueryData<EmailOptOut[]>(EMAIL_OPT_OUTS_KEY, old => {
            if (!old) return old;
            const filtered = old.filter(o => normalizeEmail(o.email) !== normalized);
            return [{ email: normalized, note: cleanedNote, opted_out_at: new Date().toISOString() }, ...filtered];
        });
    }
    return data as OptOutResult;
}

export async function optInEmail(email: string): Promise<void> {
    const normalized = normalizeEmail(email);
    const { error } = await supabase.rpc('opt_in_email', { p_email: normalized });
    if (error) throw error;
    if (optOutQueryClient) {
        optOutQueryClient.setQueryData<EmailOptOut[]>(EMAIL_OPT_OUTS_KEY, old =>
            old ? old.filter(o => normalizeEmail(o.email) !== normalized) : old,
        );
    }
}

/** Update or clear the note on an existing opt-out without altering `opted_out_at`. */
export async function updateEmailOptOutNote(email: string, note?: string | null): Promise<void> {
    const cleaned = note?.trim() || null;
    const { error } = await supabase
        .from('email_opt_outs')
        .update({ note: cleaned })
        .eq('email', normalizeEmail(email));
    if (error) throw error;
}

