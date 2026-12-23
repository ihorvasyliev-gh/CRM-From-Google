import { ReactNode } from 'react';
import { Clock, Send, CheckCircle, GraduationCap, LogOut, Ban } from 'lucide-react';

// The status lists themselves (PIPELINE_STATUSES, ALL_STATUSES…) live in types.ts

/**
 * STATUS COLOR MAP
 * ─────────────────────────────────────────────────────────────────
 *  requested  → 🟡 Amber   — "waiting / pending"
 *  invited    → 🔵 Sky     — "outreach sent / in dialogue"
 *  confirmed  → 🟢 Emerald — "approved / confirmed"
 *  completed  → 🟣 Violet  — "graduated / milestone achieved"
 *  withdrawn  → ⚫ Slate   — "inactive / dropped"
 *  rejected   → 🔴 Red     — "declined / blocked"
 * ─────────────────────────────────────────────────────────────────
 * CSS utility classes (bg, border, text) come from index.css
 * so a single source of truth governs every component.
 */
export const STATUS_CONFIG: Record<string, {
    label: string;
    icon: ReactNode;
    color: string;     // text colour class  (text-status-*)
    bg: string;        // background class   (bg-<token>/10)
    border: string;    // border class       (border-<token>/30)
    pillBg: string;    // pill utility class (status-pill-*)
    wash: string;      // start of the soft colour wash behind a stage's heading (bg-linear-to-b)
}> = {
    // ── 🟡 Requested ────────────────────────────────────────────
    requested: {
        label:    'Requested',
        icon:     <Clock size={14} />,
        color:    'text-status-requested',
        bg:       'bg-warning/10',
        border:   'border-warning/30',
        pillBg:   'status-pill-requested',
        wash:     'from-warning/15',
    },
    // ── 🔵 Invited ──────────────────────────────────────────────
    invited: {
        label:    'Invited',
        icon:     <Send size={14} />,
        color:    'text-status-invited',
        bg:       'bg-info/10',
        border:   'border-info/30',
        pillBg:   'status-pill-invited',
        wash:     'from-info/15',
    },
    // ── 🟢 Confirmed ────────────────────────────────────────────
    confirmed: {
        label:    'Confirmed',
        icon:     <CheckCircle size={14} />,
        color:    'text-status-confirmed',
        bg:       'bg-success/10',
        border:   'border-success/30',
        pillBg:   'status-pill-confirmed',
        wash:     'from-success/15',
    },
    // ── 🟣 Completed ────────────────────────────────────────────
    completed: {
        label:    'Completed',
        icon:     <GraduationCap size={14} />,
        color:    'text-status-completed',
        bg:       'bg-[oklch(var(--status-completed)/0.10)]',
        border:   'border-[oklch(var(--status-completed)/0.30)]',
        pillBg:   'status-pill-completed',
        wash:     'from-[oklch(var(--status-completed)/0.15)]',
    },
    // ── ⚫ Withdrawn ─────────────────────────────────────────────
    withdrawn: {
        label:    'Withdrawn',
        icon:     <LogOut size={14} />,
        color:    'text-status-withdrawn',
        bg:       'bg-muted/10',
        border:   'border-muted/20',
        pillBg:   'status-pill-withdrawn',
        wash:     'from-muted/10',
    },
    // ── 🔴 Rejected ─────────────────────────────────────────────
    rejected: {
        label:    'Rejected',
        icon:     <Ban size={14} />,
        color:    'text-status-rejected',
        bg:       'bg-danger/10',
        border:   'border-danger/30',
        pillBg:   'status-pill-rejected',
        wash:     'from-danger/15',
    },
};
