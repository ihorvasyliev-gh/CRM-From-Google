import { supabase } from '../lib/supabase';
import { fetchAllPages } from '../lib/queries';
import { computeOutcomeStats, type OutcomeStats } from '../lib/employmentTypes';

/** A named external list, e.g. "Action 11" (clients registered in IRIS). */
export interface OutreachList {
    id: string;
    name: string;
    created_at: string;
}

export interface OutreachContact {
    id: string;
    list_id: string;
    first_name: string;
    last_name: string;
    email: string;
    phone: string | null;
    external_ref: string | null;
    notes: string | null;
    status: 'not_contacted' | 'pending' | 'responded';
    is_working: boolean | null;
    started_month: string | null;
    field_of_work: string | null;
    employment_type: string | null;
    last_invited_at: string | null;
    last_responded_at: string | null;
    /** Phoned and didn't pick up (migration 90); the status is left as it was */
    called_no_answer_at?: string | null;
    /** Number of unanswered call attempts (migration 104) */
    call_attempts?: number;
    created_at: string;
    /** The same email also belongs to a CRM student */
    in_crm: boolean;
    /** CRM employment_status.status for matching email, if any (migration 104) */
    crm_outcome_status?: 'not_contacted' | 'pending' | 'responded' | null;
    /** CRM employment_status.is_working when responded in CRM (migration 104) */
    crm_is_working?: boolean | null;
}

export interface OutreachListSummaryItem {
    id: string;
    name: string;
    stats: OutcomeStats;
    inCrmCount: number;
}

function isMissingRpc(error: { code?: string; message?: string } | null | undefined): boolean {
    if (!error) return false;
    if (error.code === 'PGRST202' || error.code === '42883') return true;
    const msg = (error.message ?? '').toLowerCase();
    return msg.includes('could not find the function') || msg.includes('does not exist');
}

export async function fetchOutreachListsFn(): Promise<OutreachList[]> {
    const { data, error } = await supabase
        .from('outreach_lists')
        .select('id, name, created_at')
        .order('name');
    if (error) throw error;
    return data || [];
}

function normalizeOutreachRows(rows: OutreachContact[]): OutreachContact[] {
    return rows.map(c => ({
        ...c,
        email: c.email ?? '',
        call_attempts: typeof c.call_attempts === 'number' ? c.call_attempts : 0,
    }));
}

/**
 * Fetches all contacts in an external outreach list using the set-based
 * `get_outreach_contacts(p_list_id)` RPC (migration 110 — avoids 3xN per-row
 * SECURITY DEFINER lookups in `outreach_contacts_view`). Falls back seamlessly
 * to `outreach_contacts_view` until migration 110 is applied.
 */
export async function fetchOutreachContactsFn(listId: string): Promise<OutreachContact[]> {
    const rpcFn = (supabase as { rpc?: unknown }).rpc;
    if (typeof rpcFn === 'function') {
        try {
            const rows = await fetchAllPages<OutreachContact>((from, to) => {
                const req = supabase.rpc('get_outreach_contacts', { p_list_id: listId }) as unknown as {
                    range?: (f: number, t: number) => PromiseLike<{ data: OutreachContact[] | null; error: unknown }>;
                } & PromiseLike<{ data: OutreachContact[] | null; error: unknown }>;
                return typeof req?.range === 'function' ? req.range(from, to) : req;
            });
            return normalizeOutreachRows(rows);
        } catch (err) {
            if (!isMissingRpc(err as { code?: string; message?: string })) {
                throw err;
            }
        }
    }

    const rows = await fetchAllPages((from, to) => supabase
        .from('outreach_contacts_view')
        .select('*')
        .eq('list_id', listId)
        .order('created_at', { ascending: false })
        .order('id')
        .range(from, to)
    ) as OutreachContact[];
    return normalizeOutreachRows(rows);
}

interface RawOutreachListSummaryRow {
    list_id: string;
    list_name: string;
    total: number;
    not_contacted: number;
    pending: number;
    responded: number;
    answered: number;
    working: number;
    not_working: number;
    resent_not_working: number;
    in_crm_count: number;
}

/**
 * Single-query summary of every External List for Analytics (migration 110),
 * replacing N+1 full scans of `outreach_contacts`. Falls back cleanly if RPC is absent.
 */
export async function fetchOutreachListsSummaryFn(): Promise<OutreachListSummaryItem[]> {
    const rpcFn = (supabase as { rpc?: unknown }).rpc;
    if (typeof rpcFn === 'function') {
        const { data, error } = await supabase.rpc('get_outreach_lists_summary');
        if (!error && Array.isArray(data)) {
            return (data as RawOutreachListSummaryRow[]).map(row => {
                const total = Number(row.total ?? 0);
                const notContacted = Number(row.not_contacted ?? 0);
                const pending = Number(row.pending ?? 0);
                const responded = Number(row.responded ?? 0);
                const answered = Number(row.answered ?? 0);
                const working = Number(row.working ?? 0);
                const notWorking = Number(row.not_working ?? 0);
                const resentNotWorking = Number(row.resent_not_working ?? 0);
                const asked = pending + responded;
                const responseRate = asked > 0 ? Math.round((answered / asked) * 100) : 0;
                const employmentRate = answered > 0 ? Math.round((working / answered) * 100) : 0;
                return {
                    id: row.list_id,
                    name: row.list_name,
                    inCrmCount: Number(row.in_crm_count ?? 0),
                    stats: {
                        total,
                        asked,
                        notContacted,
                        pending,
                        responded,
                        answered,
                        working,
                        notWorking,
                        resentNotWorking,
                        responseRate,
                        employmentRate,
                    },
                };
            });
        }
        if (error && !isMissingRpc(error)) {
            throw error;
        }
    }

    const lists = await fetchOutreachListsFn();
    return Promise.all(
        lists.map(async list => {
            const contacts = await fetchOutreachContactsFn(list.id);
            const stats = computeOutcomeStats(contacts.map(c => ({ tracking_status: c.status, is_working: c.is_working })));
            const inCrmCount = contacts.filter(c => c.in_crm).length;
            return { id: list.id, name: list.name, stats, inCrmCount };
        }),
    );
}
