import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { setStudentEligibility, type EligibilityChoice } from '../lib/eligibility';
import { eligibilityRowView } from './studentEligibilityView';
import { applyStudentChange } from '../lib/studentCache';
import { showToast } from '../lib/toast';
import type { Student } from '../lib/types';

const DONE_MESSAGES: Record<EligibilityChoice, string> = {
    working: 'Marked not eligible: working',
    student: 'Marked not eligible: student',
    other: 'Marked not eligible',
    clear: 'Mark taken off',
    ok: 'Checked: eligible',
    recheck: 'The hint shows again',
};

/** The profile's Eligibility row: works or studies full-time? Hints, and the hand-set mark. */
export default function StudentEligibilityRow({ student, onUpdated }: { student: Student; onUpdated?: (student: Student) => void }) {
    const queryClient = useQueryClient();
    const [saving, setSaving] = useState<EligibilityChoice | null>(null);
    const view = eligibilityRowView(student);
    if (!view) return null;
    const Icon = view.icon;

    const choose = async (choice: EligibilityChoice) => {
        if (saving) return;
        setSaving(choice);
        try {
            const row = await setStudentEligibility(student.id, choice);
            const updated = applyStudentChange(queryClient, row) ?? { ...student, ...row };
            onUpdated?.(updated);
            showToast(DONE_MESSAGES[choice], 'success');
        } catch (err) {
            showToast(err instanceof Error ? err.message : 'Could not save', 'error');
        } finally {
            setSaving(null);
        }
    };

    return (
        <div className="flex items-start gap-3 p-2.5 rounded-xl" data-testid="student-eligibility-row">
            <span className={`mt-0.5 shrink-0 ${view.iconCls}`}><Icon size={14} aria-hidden /></span>
            <div className="flex-1 min-w-0">
                <span className="block text-xs text-muted font-medium">Eligibility</span>
                <span className="block text-sm text-primary">{view.title}</span>
                {view.detail && <span className="block text-[11px] text-muted mt-0.5">{view.detail}</span>}
                {view.actions.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 mt-1.5">
                        {view.actions.map(a => (
                            <button
                                key={a.choice}
                                type="button"
                                title={a.title}
                                disabled={!!saving}
                                onClick={() => { void choose(a.choice); }}
                                className={a.cls}
                            >
                                {saving === a.choice && <Loader2 size={11} className="animate-spin mr-1" aria-hidden />}
                                {a.label}
                            </button>
                        ))}
                    </div>
                )}
                {view.facts.length > 0 && (
                    <dl className="mt-2 space-y-0.5 text-[11px]">
                        {view.facts.map(f => (
                            <div key={f.label} className="flex gap-1.5 min-w-0">
                                <dt className="text-muted shrink-0">{f.label}:</dt>
                                <dd className="text-primary min-w-0 break-words">{f.value}</dd>
                            </div>
                        ))}
                    </dl>
                )}
            </div>
        </div>
    );
}
