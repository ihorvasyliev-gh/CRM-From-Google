// ─── CRM Roster → PDF Forms SheetData bridge ───
// Builds a virtual SheetData object with the same standard column headers as Participants.xlsx
// so PDF Forms auto-mapping, column_aliases, date filters, and row review work identically
// without an intermediate Excel export/upload roundtrip.

import { formatDateDMY } from '../dateUtils';
import type { SheetData } from './types';

export interface CrmRosterRecord {
    firstName: string;
    lastName: string;
    email?: string | null;
    phone?: string | null;
    address?: string | null;
    eircode?: string | null;
    dob?: string | null;
    courseName?: string | null;
    courseDate?: string | null;
    variant?: string | null;
    registeredAt?: string | null;
}

export const CRM_ROSTER_HEADERS: readonly string[] = [
    'First Name',
    'Last Name',
    'Full Name',
    'Email',
    'Phone',
    'Address',
    'Eircode',
    'Date of Birth',
    'Course',
    'Course Date',
    'Language',
    'Registered Date',
] as const;

function formatIsoToDmy(iso: string | null | undefined): string {
    if (!iso) return '';
    const trimmed = iso.trim();
    if (!trimmed) return '';
    return formatDateDMY(trimmed) || '';
}

/** Convert CRM enrollment/student records into a PDF Forms SheetData table sorted A–Z by surname. */
export function buildCrmRosterSheet(
    records: readonly CrmRosterRecord[],
    options: { courseName: string; dateLabel?: string; statusLabel?: string },
): SheetData {
    const sorted = [...records].sort((a, b) => {
        const ka = `${a.lastName || ''} ${a.firstName || ''}`.trim();
        const kb = `${b.lastName || ''} ${b.firstName || ''}`.trim();
        return ka.localeCompare(kb, 'en', { sensitivity: 'base' });
    });

    const rows = sorted.map(rec => {
        const first = (rec.firstName ?? '').trim();
        const last = (rec.lastName ?? '').trim();
        const full = [first, last].filter(Boolean).join(' ');
        return [
            first,
            last,
            full,
            (rec.email ?? '').trim(),
            (rec.phone ?? '').trim(),
            (rec.address ?? '').trim(),
            (rec.eircode ?? '').trim(),
            formatIsoToDmy(rec.dob),
            (rec.courseName ?? options.courseName ?? '').trim(),
            formatIsoToDmy(rec.courseDate),
            (rec.variant ?? '').trim(),
            formatIsoToDmy(rec.registeredAt),
        ];
    });

    const parts = [
        options.courseName.trim() || 'CRM Roster',
        options.dateLabel?.trim(),
        options.statusLabel?.trim(),
    ].filter(Boolean);

    return {
        headers: [...CRM_ROSTER_HEADERS],
        rows,
        rowNumbers: rows.map((_, i) => i + 2),
        fileName: `CRM · ${parts.join(' · ')}`,
        sheetName: 'CRM Roster',
        hiddenRows: [],
        skippedRows: 0,
        namesFrom: { kind: 'row', row: 1, auto: true },
    };
}
