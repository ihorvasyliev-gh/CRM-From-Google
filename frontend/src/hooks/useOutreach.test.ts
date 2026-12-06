import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchOutreachContactsFn, fetchOutreachListsSummaryFn } from './useOutreach';
import { supabase } from '../lib/supabase';

vi.mock('../lib/supabase', () => ({
    supabase: {
        rpc: vi.fn(),
        from: vi.fn(),
    },
}));

const mockRpc = vi.mocked(supabase.rpc);
const mockFrom = vi.mocked(supabase.from);

describe('useOutreach RPC hot paths & fallbacks', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('fetchOutreachContactsFn uses get_outreach_contacts RPC when migration 110 is applied', async () => {
        const rows = [
            { id: 'c-1', list_id: 'list-1', first_name: 'Olena', last_name: 'Koval', email: 'olena@example.ie', status: 'responded', is_working: true, in_crm: true },
        ];
        mockRpc.mockResolvedValueOnce({ data: rows, error: null } as never);

        const result = await fetchOutreachContactsFn('list-1');

        expect(mockRpc).toHaveBeenCalledWith('get_outreach_contacts', { p_list_id: 'list-1' });
        expect(mockFrom).not.toHaveBeenCalled();
        expect(result).toEqual([
            {
                ...rows[0],
                call_attempts: 0,
            },
        ]);
    });

    it('fetchOutreachContactsFn falls back to outreach_contacts_view when RPC is missing (PGRST202)', async () => {
        mockRpc.mockResolvedValueOnce({
            data: null,
            error: { code: 'PGRST202', message: 'Could not find the function public.get_outreach_contacts' },
        } as never);

        const rows = [{ id: 'c-2', list_id: 'list-1', first_name: 'John', last_name: 'Murphy', status: 'pending' }];
        const range = vi.fn().mockResolvedValueOnce({ data: rows, error: null });
        const order2 = vi.fn().mockReturnValue({ range });
        const order1 = vi.fn().mockReturnValue({ order: order2 });
        const eq = vi.fn().mockReturnValue({ order: order1 });
        const select = vi.fn().mockReturnValue({ eq });
        mockFrom.mockReturnValue({ select } as never);

        const result = await fetchOutreachContactsFn('list-1');

        expect(mockFrom).toHaveBeenCalledWith('outreach_contacts_view');
        expect(eq).toHaveBeenCalledWith('list_id', 'list-1');
        expect(result).toEqual([
            {
                ...rows[0],
                email: '',
                call_attempts: 0,
            },
        ]);
    });

    it('fetchOutreachListsSummaryFn uses single get_outreach_lists_summary RPC when migration 110 is applied', async () => {
        mockRpc.mockResolvedValueOnce({
            data: [
                {
                    list_id: 'list-1',
                    list_name: 'Action 11',
                    total: 120,
                    not_contacted: 20,
                    pending: 30,
                    responded: 70,
                    answered: 75,
                    working: 45,
                    not_working: 30,
                    resent_not_working: 5,
                    in_crm_count: 14,
                },
            ],
            error: null,
        } as never);

        const result = await fetchOutreachListsSummaryFn();

        expect(mockRpc).toHaveBeenCalledWith('get_outreach_lists_summary');
        expect(mockFrom).not.toHaveBeenCalled();
        expect(result).toEqual([
            {
                id: 'list-1',
                name: 'Action 11',
                stats: {
                    total: 120,
                    notContacted: 20,
                    asked: 100,
                    pending: 30,
                    responded: 70,
                    answered: 75,
                    working: 45,
                    notWorking: 30,
                    resentNotWorking: 5,
                    responseRate: 75,
                    employmentRate: 60,
                },
                inCrmCount: 14,
            },
        ]);
    });
});
