import { supabase } from '../lib/supabase';
import { fetchAllPages } from '../lib/queries';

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

export async function fetchOutreachListsFn(): Promise<OutreachList[]> {
    const { data, error } = await supabase
        .from('outreach_lists')
        .select('id, name, created_at')
        .order('name');
    if (error) throw error;
    return data || [];
}

export async function fetchOutreachContactsFn(listId: string): Promise<OutreachContact[]> {
    const rows = await fetchAllPages((from, to) => supabase
        .from('outreach_contacts_view')
        .select('*')
        .eq('list_id', listId)
        .order('created_at', { ascending: false })
        .order('id')
        .range(from, to)
    ) as OutreachContact[];
    return rows.map(c => ({
        ...c,
        email: c.email ?? '',
        call_attempts: typeof c.call_attempts === 'number' ? c.call_attempts : 0,
    }));
}
