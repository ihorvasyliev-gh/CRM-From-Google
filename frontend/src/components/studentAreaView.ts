// ─── The profile's Cork City row: what it says and offers for a student ───
import { MapPin, MapPinCheck, MapPinHouse, MapPinSearch, MapPinX } from 'lucide-react';
import { areaSourceText, SERVICE_AREA_NAME, type AreaChoice } from '../lib/serviceArea';
import type { Student } from '../lib/types';

const actionBtn = 'inline-flex items-center h-7 px-2 text-[11px] font-semibold rounded-lg border transition-colors disabled:opacity-50 cursor-pointer';
const neutralBtn = `${actionBtn} text-primary bg-surface hover:bg-surface-elevated border-border-subtle`;
const approveBtn = `${actionBtn} text-status-confirmed bg-emerald-500/10 hover:bg-emerald-500/20 border-emerald-500/25`;

export interface AreaRowView {
    icon: typeof MapPin;
    iconCls: string;
    title: string;
    detail: string | null;
    actions: { choice: AreaChoice; label: string; cls: string }[];
}

/** What the row says and offers for this student. */
export function areaRowView(student: Student): AreaRowView | null {
    // Before migration 115 the columns don't exist: no row
    if (student.area === undefined && student.area_auto === undefined) return null;

    const byHand = !!student.area_override;
    const source = byHand ? 'set by hand' : areaSourceText(student);
    const backToAuto = byHand ? [{ choice: 'auto' as const, label: 'Use the Eircode', cls: neutralBtn }] : [];

    switch (student.area) {
        case 'inside':
            return {
                icon: MapPinHouse,
                iconCls: 'text-status-confirmed',
                title: `Lives in ${SERVICE_AREA_NAME}`,
                detail: source,
                actions: [...backToAuto, ...(byHand ? [] : [{ choice: 'outside' as const, label: 'Lives outside', cls: neutralBtn }])],
            };
        case 'outside':
            return {
                icon: MapPinX,
                iconCls: 'text-status-rejected',
                title: `Lives outside ${SERVICE_AREA_NAME}`,
                detail: source,
                actions: [
                    { choice: 'approve', label: 'Take anyway', cls: approveBtn },
                    ...(byHand ? backToAuto : [{ choice: 'inside' as const, label: `Lives in ${SERVICE_AREA_NAME}`, cls: neutralBtn }]),
                ],
            };
        case 'approved':
            return {
                icon: MapPinCheck,
                iconCls: 'text-muted',
                title: `Outside ${SERVICE_AREA_NAME} · approved to join`,
                detail: source,
                actions: [{ choice: 'unapprove', label: 'Undo approval', cls: neutralBtn }, ...backToAuto],
            };
        case 'unknown':
            return {
                icon: MapPinSearch,
                iconCls: 'text-status-requested',
                title: 'Area unknown',
                detail: 'Couldn\'t place the Eircode or address. Check them, then choose:',
                actions: [
                    { choice: 'inside', label: `Lives in ${SERVICE_AREA_NAME}`, cls: neutralBtn },
                    { choice: 'outside', label: 'Lives outside', cls: neutralBtn },
                ],
            };
        default:
            return {
                icon: MapPin,
                iconCls: 'text-muted',
                title: 'Area not checked yet',
                detail: student.eircode || student.address
                    ? 'The Eircode is checked within a few minutes'
                    : 'Add an Eircode or address, or choose:',
                actions: [
                    { choice: 'inside', label: `Lives in ${SERVICE_AREA_NAME}`, cls: neutralBtn },
                    { choice: 'outside', label: 'Lives outside', cls: neutralBtn },
                ],
            };
    }
}
