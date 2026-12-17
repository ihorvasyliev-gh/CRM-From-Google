import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { setStudentArea, SERVICE_AREA_NAME, type AreaChoice } from '../lib/serviceArea';
import { areaRowView } from './studentAreaView';
import { applyStudentChange } from '../lib/studentCache';
import { showToast } from '../lib/toast';
import type { Student } from '../lib/types';

const DONE_MESSAGES: Record<AreaChoice, string> = {
    auto: 'Area follows the Eircode again',
    inside: `Marked as living in ${SERVICE_AREA_NAME}`,
    outside: `Marked as living outside ${SERVICE_AREA_NAME}`,
    approve: 'Approved to join from outside the area',
    unapprove: 'Approval taken back',
};

/** The profile's Cork City row: where the student lives, and the hand-set choices. */
export default function StudentAreaRow({ student, onUpdated }: { student: Student; onUpdated?: (student: Student) => void }) {
    const queryClient = useQueryClient();
    const [saving, setSaving] = useState<AreaChoice | null>(null);
    const view = areaRowView(student);
    if (!view) return null;
    const Icon = view.icon;

    const choose = async (choice: AreaChoice) => {
        if (saving) return;
        setSaving(choice);
        try {
            const row = await setStudentArea(student.id, choice);
            const updated = applyStudentChange(queryClient, row) ?? { ...student, ...row };
            onUpdated?.(updated);
            showToast(DONE_MESSAGES[choice], 'success');
        } catch (err) {
            showToast(err instanceof Error ? err.message : 'Could not save the area', 'error');
        } finally {
            setSaving(null);
        }
    };

    return (
        <div className="flex items-start gap-3 p-2.5 rounded-xl" data-testid="student-area-row">
            <span className={`mt-0.5 shrink-0 ${view.iconCls}`}><Icon size={14} aria-hidden /></span>
            <div className="flex-1 min-w-0">
                <span className="block text-xs text-muted font-medium">{SERVICE_AREA_NAME}</span>
                <span className="block text-sm text-primary">{view.title}</span>
                {view.detail && <span className="block text-[11px] text-muted mt-0.5">{view.detail}</span>}
                {view.actions.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 mt-1.5">
                        {view.actions.map(a => (
                            <button
                                key={a.choice}
                                type="button"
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
            </div>
        </div>
    );
}
