import { useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import type { StudentFlag } from '../../lib/types';
import DialogLayer from '../ui/DialogLayer';

interface StudentFlagModalProps {
    open: boolean;
    target: { studentId: string; studentName: string; initialCourseId?: string };
    flags: StudentFlag[];
    courses: { id: string; name: string }[];
    onAddFlag: (courseId: string, comment: string) => void;
    onRemoveFlag: (flagId: string) => void;
    onClose: () => void;
}

const FLAG_REASON_PRESETS = ['No-show', 'Cancelled late', 'Failed exam', 'Needs interpreter'] as const;

/** Flags a student as not having passed a course (with a comment), and lists or removes the existing flags. */
export default function StudentFlagModal({ open, target, flags, courses, onAddFlag, onRemoveFlag, onClose }: StudentFlagModalProps) {
    // Mounted per opening (keyed by the board), so the form starts from the card's course when provided
    const [flagCourseId, setFlagCourseId] = useState(() => target.initialCourseId || '');
    const [flagComment, setFlagComment] = useState('');
    return (
        <DialogLayer
            open={open}
            onClose={onClose}
            label="Student Flags"
            className="z-70 flex items-center justify-center"
            panelClassName="bg-surface rounded-2xl shadow-float border border-border-subtle p-6 w-full max-w-md mx-4"
        >
            <div className="flex items-center gap-3 mb-5">
                <div className="p-2.5 bg-orange-500/10 rounded-xl text-orange-500">
                    <AlertTriangle size={22} />
                </div>
                <div>
                    <h3 className="font-bold text-primary">Student Flags</h3>
                    <p className="text-xs text-muted mt-0.5">
                        Manage flags for {target.studentName}
                    </p>
                </div>
            </div>

            {/* Existing flags */}
            {(() => {
                const existing = flags;
                if (existing.length === 0) return null;
                return (
                    <div className="mb-5">
                        <p className="text-xs font-medium text-muted mb-2">Existing flags</p>
                        <div className="space-y-1.5">
                            {existing.map(flag => (
                                <div key={flag.id} className="flex items-start gap-2 bg-orange-500/5 border border-orange-500/20 rounded-lg px-3 py-2">
                                    <AlertTriangle size={13} className="text-orange-400 mt-0.5 shrink-0" />
                                    <div className="flex-1 min-w-0">
                                        <p className="text-xs font-semibold text-primary">{flag.courses?.name || 'Unknown course'}</p>
                                        {flag.comment && (
                                            <p className="text-xs text-muted mt-0.5">{flag.comment}</p>
                                        )}
                                    </div>
                                    <button
                                        onClick={() => onRemoveFlag(flag.id)}
                                        className="p-1 text-muted hover:text-red-500 hover:bg-red-500/10 rounded-md transition-all shrink-0"
                                        aria-label="Remove flag"
                                    >
                                        <X size={12} />
                                    </button>
                                </div>
                            ))}
                        </div>
                    </div>
                );
            })()}

            {/* Add new flag */}
            <div className="border-t border-border-subtle pt-4">
                <label htmlFor="flag-course" className="block text-xs font-medium text-muted mb-2">Add new flag</label>
                <select
                    id="flag-course"
                    name="flagCourse"
                    value={flagCourseId}
                    onChange={e => setFlagCourseId(e.target.value)}
                    className="w-full px-4 py-2.5 border border-border-subtle rounded-xl text-sm focus:ring-2 focus:ring-orange-500/20 focus:border-orange-400 bg-surface mb-2"
                >
                    <option value="">Select course...</option>
                    {courses.map(c => (
                        <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                </select>

                <div className="flex flex-wrap gap-1.5 mb-2">
                    {FLAG_REASON_PRESETS.map(preset => {
                        const active = flagComment.toLowerCase().includes(preset.toLowerCase());
                        return (
                            <button
                                key={preset}
                                type="button"
                                onClick={() => setFlagComment(prev => {
                                    const trimmed = prev.trim();
                                    if (!trimmed) return preset;
                                    if (trimmed.toLowerCase().includes(preset.toLowerCase())) return prev;
                                    return `${trimmed} — ${preset}`;
                                })}
                                className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border transition-colors cursor-pointer ${
                                    active
                                        ? 'bg-orange-500/15 border-orange-500/40 text-orange-600 dark:text-orange-400'
                                        : 'bg-surface-elevated border-border-subtle text-muted hover:text-primary hover:border-orange-400/50'
                                }`}
                            >
                                {preset}
                            </button>
                        );
                    })}
                </div>

                <textarea
                    id="flag-comment"
                    name="flagComment"
                    value={flagComment}
                    onChange={e => setFlagComment(e.target.value)}
                    placeholder="Reason (optional)..."
                    className="w-full px-4 py-3 border border-border-subtle rounded-xl text-sm focus:ring-2 focus:ring-orange-500/20 focus:border-orange-400 bg-surface min-h-[80px] resize-none"
                />

                <div className="flex gap-3 mt-4">
                    <button
                        onClick={() => onClose()}
                        className="flex-1 px-4 py-2.5 text-sm font-medium text-muted hover:text-primary bg-surface-elevated hover:bg-surface border border-border-subtle rounded-xl transition-all"
                    >
                        Close
                    </button>
                    <button
                        onClick={() => {
                            if (!flagCourseId) return;
                            onAddFlag(flagCourseId, flagComment);
                            setFlagCourseId(target.initialCourseId || '');
                            setFlagComment('');
                        }}
                        disabled={!flagCourseId}
                        className="flex-1 px-4 py-2.5 text-sm font-semibold text-white bg-orange-500 hover:bg-orange-600 rounded-xl transition-all shadow-xs disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                        Add Flag
                    </button>
                </div>
            </div>
        </DialogLayer>
    );
}
