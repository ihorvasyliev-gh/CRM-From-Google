import { useState } from 'react';
import { AlertTriangle, CheckCircle, Loader2 } from 'lucide-react';
import { useCourseDates } from '../hooks/useCourseDates';
import { formatDayDateShort, normalizeDateList, todayISO } from '../lib/dateUtils';
import { placesOf, whenLabel } from '../lib/publicSchedule';
import { DateInput } from './ui/DatePicker';

interface Props {
    courseName: string;
    /** Dates this person was invited to */
    invitedDates: string[];
    busy: boolean;
    onConfirm: (date: string) => void;
    onCancel: () => void;
}

/** Course date to confirm someone for, inside their enrollment card: the invited dates, then the course's other upcoming ones. */
export default function StudentEnrollmentConfirm({ courseName, invitedDates, busy, onConfirm, onCancel }: Props) {
    const { data: courseDates, isLoading } = useCourseDates();
    const [picked, setPicked] = useState<string | null>(null);

    const course = courseDates?.[courseName.trim()];
    const confirmedOn = new Map(course?.dates.map(d => [d.session.date, d.confirmed]) ?? []);
    const today = todayISO();
    const invited = normalizeDateList(invitedDates.map(d => d.slice(0, 10)));
    const options = normalizeDateList([...invited.filter(d => d >= today), ...confirmedOn.keys()]);

    // The soonest date they were invited to, otherwise the soonest one with a place left
    const suggested = options.find(d => invited.includes(d))
        ?? options.find(d => placesOf(course?.capacity ?? null, confirmedOn.get(d) ?? 0).state !== 'full')
        ?? '';
    const date = picked ?? (isLoading ? '' : suggested);
    const isFull = !!date && placesOf(course?.capacity ?? null, confirmedOn.get(date) ?? 0).state === 'full';

    return (
        <div role="group" aria-label="Confirm for a course date" className="p-2.5 rounded-xl bg-success/5 border border-success/25 space-y-2">
            <p className="text-xs font-semibold text-primary">Confirm for which date?</p>
            {options.length > 0 && (
                <div className="space-y-1 max-h-44 overflow-y-auto">
                    {options.map(d => {
                        const confirmed = confirmedOn.get(d);
                        const full = placesOf(course?.capacity ?? null, confirmed ?? 0).state === 'full';
                        const selected = d === date;
                        return (
                            <button
                                key={d}
                                type="button"
                                aria-pressed={selected}
                                onClick={() => setPicked(d)}
                                className={`w-full flex items-center gap-2 px-2.5 h-8 rounded-lg border text-xs text-left transition-colors ${
                                    selected ? 'bg-success/10 border-emerald-500 text-primary' : 'bg-surface border-border-subtle text-muted hover:border-border-strong'
                                }`}
                            >
                                <span className="font-semibold text-primary whitespace-nowrap">{formatDayDateShort(d)}</span>
                                <span className="truncate">{invited.includes(d) ? 'Invited' : whenLabel(d)}</span>
                                {confirmed !== undefined && (
                                    <span className={`ml-auto shrink-0 tabular-nums font-medium ${full ? 'text-status-rejected' : ''}`}>
                                        {course?.capacity == null ? confirmed : `${confirmed}/${course.capacity}`}{full ? ' full' : ' confirmed'}
                                    </span>
                                )}
                            </button>
                        );
                    })}
                </div>
            )}
            <DateInput
                value={options.includes(date) ? '' : date}
                onChange={setPicked}
                placeholder={options.length > 0 ? 'Another date…' : 'Select date'}
                className="w-full px-2.5 py-1.5 text-xs bg-surface border border-border-subtle rounded-lg text-primary"
            />
            {isFull && (
                <p role="alert" className="flex items-start gap-1.5 text-xs font-medium text-status-requested">
                    <AlertTriangle size={13} className="shrink-0 mt-px" />
                    This date is already full. You can still confirm.
                </p>
            )}
            <div className="flex justify-end gap-1.5">
                <button type="button" onClick={onCancel} disabled={busy} className="px-2.5 h-8 text-xs font-medium text-muted hover:text-primary rounded-lg disabled:opacity-50">Cancel</button>
                <button
                    type="button"
                    onClick={() => onConfirm(date)}
                    disabled={!date || busy}
                    className="inline-flex items-center gap-1.5 px-3 h-8 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg disabled:opacity-50 disabled:cursor-not-allowed"
                >
                    {busy ? <Loader2 size={12} className="animate-spin" /> : <CheckCircle size={12} />}
                    {date ? `Confirm for ${formatDayDateShort(date)}` : 'Confirm'}
                </button>
            </div>
        </div>
    );
}
