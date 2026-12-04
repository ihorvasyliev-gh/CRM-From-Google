import type { OutreachContact } from '../hooks/useOutreach';
import type { GraduateRow } from '../hooks/useOutcomes';
import { formatDateDMY, formatLocalDate } from './dateUtils';
import { employmentTypeLabel, hasOutcomeAnswer } from './employmentTypes';
import { darkHeader, downloadXlsx, valueCells } from './excelExport';

const STATUS_LABELS: Record<OutreachContact['status'], string> = {
    not_contacted: 'Not contacted',
    pending: 'Pending',
    responded: 'Responded',
};

function formatMonth(value: string | null): string {
    if (!value) return '';
    const date = new Date(`${value}-01`);
    return Number.isNaN(date.getTime()) ? value : formatLocalDate(date, { month: 'short', year: 'numeric' }, 'en-GB');
}

const COLUMNS = [
    { header: 'First Name', width: 18 },
    { header: 'Last Name', width: 20 },
    { header: 'Email', width: 30 },
    { header: 'Phone', width: 16 },
    { header: 'IRIS ID', width: 14 },
    { header: 'In CRM', width: 10 },
    { header: 'Status', width: 15 },
    { header: 'Working', width: 10 },
    { header: 'Started', width: 12 },
    { header: 'Where', width: 26 },
    { header: 'Type of work', width: 14 },
    { header: 'Invited', width: 12 },
    { header: 'Responded', width: 12 },
    { header: 'Called, no answer', width: 16 },
    { header: 'Call Attempts', width: 14 },
    { header: 'Notes', width: 32 },
];

/** One spreadsheet row per contact, ready for reporting (e.g. back to IRIS). */
function outreachExportRow(c: OutreachContact): (string | number)[] {
    const answered = c.status !== 'not_contacted' && hasOutcomeAnswer({ tracking_status: c.status, is_working: c.is_working });
    return [
        c.first_name,
        c.last_name,
        c.email || '',
        c.phone || '',
        c.external_ref || '',
        c.in_crm ? 'Yes' : 'No',
        STATUS_LABELS[c.status],
        !answered || c.is_working === null ? '' : c.is_working ? 'Yes' : 'No',
        c.is_working ? formatMonth(c.started_month) : '',
        c.is_working ? c.field_of_work || '' : '',
        c.is_working ? employmentTypeLabel(c.employment_type) : '',
        c.last_invited_at ? formatDateDMY(c.last_invited_at) : '',
        c.last_responded_at ? formatDateDMY(c.last_responded_at) : '',
        c.status !== 'responded' && c.called_no_answer_at ? formatDateDMY(c.called_no_answer_at) : '',
        c.call_attempts ?? 0,
        c.notes || '',
    ];
}

export async function exportOutreachListToExcel(listName: string, contacts: OutreachContact[]): Promise<void> {
    const date = new Date().toISOString().slice(0, 10);
    await downloadXlsx([{
        name: listName.substring(0, 25) || 'List',
        rows: [
            darkHeader(COLUMNS.map(col => col.header)),
            ...contacts.map(c => valueCells(outreachExportRow(c))),
        ],
        widths: COLUMNS.map(col => col.width),
        stickyRows: 1,
        filterRow: 0,
    }], `${listName.replace(/[^\w-]+/g, '_')}_outcomes_${date}.xlsx`);
}

const GRADUATE_COLUMNS = [
    { header: 'First Name', width: 18 },
    { header: 'Last Name', width: 20 },
    { header: 'Email', width: 30 },
    { header: 'Phone', width: 16 },
    { header: 'Courses', width: 32 },
    { header: 'Completed', width: 13 },
    { header: 'Status', width: 15 },
    { header: 'Working', width: 10 },
    { header: 'Started', width: 12 },
    { header: 'Where', width: 26 },
    { header: 'Type of work', width: 14 },
    { header: 'Invited', width: 12 },
    { header: 'Responded', width: 12 },
    { header: 'Called, no answer', width: 16 },
    { header: 'Call Attempts', width: 14 },
    { header: 'Notes', width: 32 },
];

function graduateExportRow(g: GraduateRow, completedDate?: string | null): (string | number)[] {
    const answered = g.tracking_status !== 'not_contacted' && hasOutcomeAnswer(g);
    const comp = completedDate !== undefined ? completedDate : g.last_completed_date;
    return [
        g.first_name,
        g.last_name,
        g.email || '',
        g.phone || '',
        g.courses.join(', '),
        comp ? formatDateDMY(comp) : '',
        STATUS_LABELS[g.tracking_status],
        !answered || g.is_working === null ? '' : g.is_working ? 'Yes' : 'No',
        g.is_working ? formatMonth(g.started_month) : '',
        g.is_working ? g.field_of_work || '' : '',
        g.is_working ? employmentTypeLabel(g.employment_type) : '',
        g.last_sent_at ? formatDateDMY(g.last_sent_at) : '',
        g.status_updated_at ? formatDateDMY(g.status_updated_at) : '',
        g.tracking_status !== 'responded' && g.called_no_answer_at ? formatDateDMY(g.called_no_answer_at) : '',
        g.call_attempts ?? 0,
        g.notes || '',
    ];
}

export async function exportGraduatesToExcel(
    graduates: GraduateRow[],
    options?: { courseFilter?: string; getCompletedDate?: (g: GraduateRow) => string | null },
): Promise<void> {
    const date = new Date().toISOString().slice(0, 10);
    const suffix = options?.courseFilter && options.courseFilter !== 'all'
        ? `_${options.courseFilter.replace(/[^\w-]+/g, '_')}`
        : '';
    await downloadXlsx([{
        name: 'CRM Graduates',
        rows: [
            darkHeader(GRADUATE_COLUMNS.map(col => col.header)),
            ...graduates.map(g => valueCells(graduateExportRow(g, options?.getCompletedDate?.(g)))),
        ],
        widths: GRADUATE_COLUMNS.map(col => col.width),
        stickyRows: 1,
        filterRow: 0,
    }], `CRM_Graduates${suffix}_outcomes_${date}.xlsx`);
}
