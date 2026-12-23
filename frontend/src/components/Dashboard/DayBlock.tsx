import { formatLocalDate } from '../../lib/dateUtils';

/** A course day as a small calendar leaf; days within a week are filled so the near ones stand out. */
export default function DayBlock({ date, soon = false, className = '' }: { date: string; soon?: boolean; className?: string }) {
    const d = new Date(`${date}T12:00:00`);
    return (
        <span
            data-testid="day-block"
            className={`flex flex-col items-center justify-center w-12 h-14 rounded-xl shrink-0 ${
                soon ? 'bg-brand-500 text-white shadow-glow-sm' : 'bg-brand-500/10 text-brand-600 dark:text-brand-400'
            } ${className}`}
        >
            <span className="text-[11px] leading-3 font-medium">{formatLocalDate(d, { weekday: 'short' })}</span>
            <span className="text-xl leading-6 font-bold tabular-nums tracking-tight">{d.getDate()}</span>
            <span className="text-[11px] leading-3 font-medium">{formatLocalDate(d, { month: 'short' })}</span>
        </span>
    );
}
