// ─── The profile's Eligibility row: what it says and offers for a student ───
import { UserRoundCheck, UserRoundSearch, UserRoundX } from 'lucide-react';
import { eligibilityBadgeInfo, hintSourceText, NOT_ELIGIBLE_REASONS, situationLabel, type EligibilityChoice } from '../lib/eligibility';
import { formatDateDMY } from '../lib/dateUtils';
import type { Student } from '../lib/types';

const actionBtn = 'inline-flex items-center h-7 px-2 text-[11px] font-semibold rounded-lg border transition-colors disabled:opacity-50 cursor-pointer';
const neutralBtn = `${actionBtn} text-primary bg-surface hover:bg-surface-elevated border-border-subtle`;
const approveBtn = `${actionBtn} text-status-confirmed bg-emerald-500/10 hover:bg-emerald-500/20 border-emerald-500/25`;
const dangerBtn = `${actionBtn} text-status-rejected bg-danger/10 hover:bg-danger/15 border-danger/25`;

export interface EligibilityRowView {
    icon: typeof UserRoundX;
    iconCls: string;
    title: string;
    detail: string | null;
    actions: { choice: EligibilityChoice; label: string; cls: string; title?: string }[];
    /** What we know from the person: their answer on the confirmation page, how they heard about us */
    facts: { label: string; value: string }[];
}

const markActions = NOT_ELIGIBLE_REASONS.map(r => ({ choice: r.value, label: r.label, cls: neutralBtn, title: `Not eligible: ${r.title.toLowerCase()}` }));

/** What the row says and offers for this student. */
export function eligibilityRowView(student: Student): EligibilityRowView | null {
    // Before migration 116 the columns don't exist: no row
    if (student.eligibility === undefined && student.not_eligible === undefined) return null;

    const facts: EligibilityRowView['facts'] = [];
    const situation = situationLabel(student.situation);
    if (situation) {
        const when = student.situation_at ? ` · ${formatDateDMY(student.situation_at)}` : '';
        facts.push({ label: 'Their situation', value: `${situation}${when}` });
    }
    if (student.heard_about?.trim()) facts.push({ label: 'Heard about us', value: student.heard_about.trim() });

    const hintText = student.eligibility_hint ? hintSourceText(student) : null;

    if (student.not_eligible) {
        const info = eligibilityBadgeInfo('not_eligible', student.not_eligible);
        return {
            icon: UserRoundX,
            iconCls: 'text-status-rejected',
            title: info?.longLabel ?? 'Not eligible',
            detail: hintText ? `Marked by hand · ${hintText}` : 'Marked by hand',
            actions: [{ choice: 'clear', label: 'Eligible after all', cls: approveBtn }],
            facts,
        };
    }

    if (student.eligibility_hint && !student.eligibility_ok) {
        const info = eligibilityBadgeInfo('maybe', student.eligibility_hint);
        return {
            icon: UserRoundSearch,
            iconCls: 'text-status-requested',
            title: info?.longLabel ?? 'Check',
            detail: hintText,
            actions: [
                { choice: student.eligibility_hint, label: 'Not eligible', cls: dangerBtn },
                { choice: 'ok', label: "They're fine", cls: approveBtn },
            ],
            facts,
        };
    }

    if (student.eligibility_hint && student.eligibility_ok) {
        return {
            icon: UserRoundCheck,
            iconCls: 'text-muted',
            title: 'Checked: eligible',
            detail: hintText ? `${hintText} (checked by hand)` : null,
            actions: [{ choice: 'recheck', label: 'Undo', cls: neutralBtn }],
            facts,
        };
    }

    return {
        icon: UserRoundCheck,
        iconCls: 'text-muted',
        title: 'No concerns',
        detail: 'Not one of ours? Mark them:',
        actions: markActions,
        facts,
    };
}
