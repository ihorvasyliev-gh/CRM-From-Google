import { AlertTriangle, ArrowDownUp, Check, MapPinSearch, MapPinX, UserRoundSearch, UserRoundX, X } from 'lucide-react';
import { ALL_STATUSES, isEnrollmentStatus, type Course } from '../../lib/types';
import { STATUS_CONFIG } from '../../lib/statusConfig';
import { firstDirection, hasFilters, NO_FILTERS, type AreaListFilter, type IrisStatusFilter, type ListSort, type MissingFieldFilter, type StudentFilters } from './studentListData';

const selectCls = 'h-9 min-w-0 text-sm bg-surface border border-border-subtle rounded-xl pl-2.5 pr-7 text-primary focus:outline-hidden focus:ring-2 focus:ring-brand-500/20 focus:border-brand-400';
const SORT_KEYS: ListSort['key'][] = ['created_at', 'name', 'phone', 'courses', 'iris_id', 'eircode'];

const MISSING_FIELD_CHIPS: { value: MissingFieldFilter; label: string }[] = [
    { value: 'email', label: 'No email' },
    { value: 'phone', label: 'No phone' },
    { value: 'eircode', label: 'No eircode' },
    { value: 'dob', label: 'No DOB' },
];

const IRIS_STATUS_CHIPS: { value: IrisStatusFilter; label: string }[] = [
    { value: 'in_iris', label: 'In IRIS' },
    { value: 'not_in_iris', label: 'Not in IRIS' },
];

/** Who is ours: Cork City, our area of work (migration 115), and eligibility (migration 116) */
const AREA_CHIPS: { value: AreaListFilter; label: string; title: string; activeCls: string }[] = [
    { value: 'outside', label: 'Outside Cork City', title: 'People who live outside Cork City, our area of work', activeCls: 'bg-red-600 border-red-600 text-white' },
    { value: 'not_eligible', label: 'Not eligible', title: 'People marked not eligible: working or studying full-time', activeCls: 'bg-red-600 border-red-600 text-white' },
    { value: 'maybe', label: 'Maybe not eligible', title: 'May work or study full-time (their answer, the outcome survey, a college email or a student address): check in the profile', activeCls: 'bg-amber-500 border-amber-500 text-white' },
    { value: 'hide_not_ours', label: 'Hide not ours', title: 'Hide people who live outside Cork City or are marked not eligible (approved ones stay)', activeCls: 'bg-slate-600 border-slate-600 text-white' },
    { value: 'unknown', label: 'Area unknown', title: "Couldn't tell from the Eircode or address: check by hand in the profile", activeCls: 'bg-amber-500 border-amber-500 text-white' },
];
/** Still understood when an older link or saved view asks for it */
const AREA_LABELS: Record<AreaListFilter, string> = {
    ...Object.fromEntries(AREA_CHIPS.map(c => [c.value, c.label])) as Record<AreaListFilter, string>,
    hide_outside: 'Hide outside',
};

interface Props {
    filters: StudentFilters;
    onChange: (next: StudentFilters) => void;
    courses: Course[];
    sort: ListSort;
    onSort: (next: ListSort) => void;
}

/** Filter chips: each one says what is on and takes it off again */
function FilterChip({ label, value, onRemove }: { label: string; value: string; onRemove: () => void }) {
    return (
        <span className="inline-flex items-center gap-1 max-w-full pl-2.5 pr-1 py-0.5 rounded-full bg-brand-500/10 border border-brand-500/30 text-xs">
            <span className="text-muted shrink-0">{label}:</span>
            <span className="font-semibold text-primary truncate">{value}</span>
            <button
                type="button"
                onClick={onRemove}
                aria-label={`Remove ${label} filter`}
                className="p-1 rounded-full text-muted hover:text-primary hover:bg-black/10 dark:hover:bg-white/10 transition-colors shrink-0"
            >
                <X size={12} />
            </button>
        </span>
    );
}

/**
 * Course, status, "not on any course", IRIS sync, Cork City and data-hygiene filters for the Students page,
 * plus active removable chips with Reset and mobile sort selector.
 */
export default function StudentFilterBar({ filters, onChange, courses, sort, onSort }: Props) {
    const visibleCourses = courses.filter(c => !c.archived_at || c.id === filters.courseId);
    const courseName = courses.find(c => c.id === filters.courseId)?.name ?? 'Course';
    const sortValue = `${sort.key}:${sort.dir}`;
    return (
        <div className="space-y-2.5">
            <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
                <select
                    aria-label="Filter by course"
                    value={filters.courseId ?? ''}
                    onChange={e => onChange({ ...filters, courseId: e.target.value || null, noCourses: false })}
                    className={`${selectCls} w-full sm:w-56`}
                >
                    <option value="">All courses</option>
                    {visibleCourses.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
                <select
                    aria-label="Filter by enrollment status"
                    value={filters.status ?? ''}
                    onChange={e => onChange({ ...filters, status: isEnrollmentStatus(e.target.value) ? e.target.value : null, noCourses: false })}
                    className={`${selectCls} w-full sm:w-44`}
                >
                    <option value="">Any status</option>
                    {ALL_STATUSES.map(s => <option key={s} value={s}>{STATUS_CONFIG[s]?.label ?? s}</option>)}
                </select>
                <button
                    type="button"
                    aria-pressed={filters.noCourses}
                    onClick={() => onChange(filters.noCourses ? { ...filters, noCourses: false } : { ...filters, courseId: null, status: null, noCourses: true })}
                    className={`h-9 px-2.5 sm:px-3 min-w-0 truncate rounded-xl text-[13px] sm:text-sm font-medium border transition-colors whitespace-nowrap ${filters.noCourses
                        ? 'bg-brand-500 border-brand-500 text-white'
                        : 'bg-surface border-border-subtle text-primary hover:border-border-strong'}`}
                >
                    Not on any course
                </button>
                {/* Phones have no column headers to sort by */}
                <label className="md:hidden flex items-center gap-1.5 min-w-0 sm:flex-1">
                    <ArrowDownUp size={14} className="text-muted shrink-0" aria-hidden />
                    <span className="sr-only">Sort by</span>
                    <select
                        value={sortValue}
                        onChange={e => {
                            const [key, dir] = e.target.value.split(':') as [ListSort['key'], ListSort['dir']];
                            onSort({ key, dir });
                        }}
                        className={`${selectCls} flex-1 w-full`}
                    >
                        {SORT_KEYS.flatMap(key => {
                            const first = firstDirection(key);
                            const other = first === 'asc' ? 'desc' : 'asc';
                            const words: Record<ListSort['key'], [string, string]> = {
                                created_at: ['Newest first', 'Oldest first'],
                                name: ['Name A–Z', 'Name Z–A'],
                                phone: ['Phone 0–9', 'Phone 9–0'],
                                courses: ['Most courses', 'Fewest courses'],
                                iris_id: ['IRIS ID A–Z', 'IRIS ID Z–A'],
                                eircode: ['Eircode A–Z', 'Eircode Z–A'],
                            };
                            return [
                                <option key={`${key}:${first}`} value={`${key}:${first}`}>{words[key][0]}</option>,
                                <option key={`${key}:${other}`} value={`${key}:${other}`}>{words[key][1]}</option>,
                            ];
                        })}
                    </select>
                </label>
            </div>

            {/* IRIS & hygiene filter chips */}
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Profile hygiene and IRIS filters">
                {IRIS_STATUS_CHIPS.map(chip => {
                    const active = filters.irisStatus === chip.value;
                    const activeCls = chip.value === 'in_iris'
                        ? 'bg-emerald-600 border-emerald-600 text-white'
                        : 'bg-slate-600 border-slate-600 text-white';
                    return (
                        <button
                            key={chip.value}
                            type="button"
                            aria-pressed={active}
                            onClick={() => onChange({ ...filters, irisStatus: active ? null : chip.value })}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium border transition-colors cursor-pointer ${
                                active
                                    ? activeCls
                                    : 'bg-surface-elevated/60 border-border-subtle text-muted hover:text-primary hover:border-border-strong'
                            }`}
                        >
                            {chip.value === 'in_iris' && <Check size={11} aria-hidden />}
                            {chip.label}
                        </button>
                    );
                })}
                <span className="h-3.5 w-px bg-border-subtle mx-0.5 hidden sm:inline-block" aria-hidden />
                {AREA_CHIPS.map(chip => {
                    const active = filters.area === chip.value;
                    return (
                        <button
                            key={chip.value}
                            type="button"
                            aria-pressed={active}
                            title={chip.title}
                            onClick={() => onChange({ ...filters, area: active ? null : chip.value })}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium border transition-colors cursor-pointer ${
                                active
                                    ? chip.activeCls
                                    : 'bg-surface-elevated/60 border-border-subtle text-muted hover:text-primary hover:border-border-strong'
                            }`}
                        >
                            {chip.value === 'outside' && <MapPinX size={11} aria-hidden />}
                            {chip.value === 'unknown' && <MapPinSearch size={11} aria-hidden />}
                            {chip.value === 'not_eligible' && <UserRoundX size={11} aria-hidden />}
                            {chip.value === 'maybe' && <UserRoundSearch size={11} aria-hidden />}
                            {chip.label}
                        </button>
                    );
                })}
                <span className="h-3.5 w-px bg-border-subtle mx-0.5 hidden sm:inline-block" aria-hidden />
                {MISSING_FIELD_CHIPS.map(chip => {
                    const active = filters.missingField === chip.value;
                    return (
                        <button
                            key={chip.value}
                            type="button"
                            aria-pressed={active}
                            onClick={() => onChange({ ...filters, missingField: active ? null : chip.value })}
                            className={`px-2.5 py-1 rounded-full text-xs font-medium border transition-colors cursor-pointer ${
                                active
                                    ? 'bg-amber-500 border-amber-500 text-white'
                                    : 'bg-surface-elevated/60 border-border-subtle text-muted hover:text-primary hover:border-border-strong'
                            }`}
                        >
                            {chip.label}
                        </button>
                    );
                })}
                <button
                    type="button"
                    aria-pressed={!!filters.hasFlags}
                    onClick={() => onChange({ ...filters, hasFlags: !filters.hasFlags })}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium border transition-colors cursor-pointer ${
                        filters.hasFlags
                            ? 'bg-orange-600 border-orange-600 text-white'
                            : 'bg-surface-elevated/60 border-border-subtle text-muted hover:text-primary hover:border-border-strong'
                    }`}
                >
                    <AlertTriangle size={11} /> Has flags
                </button>
            </div>

            {hasFilters(filters) && (
                <div className="flex flex-wrap items-center gap-1.5" aria-label="Filters in use">
                    {filters.courseId && <FilterChip label="Course" value={courseName} onRemove={() => onChange({ ...filters, courseId: null })} />}
                    {filters.status && <FilterChip label="Status" value={STATUS_CONFIG[filters.status]?.label ?? filters.status} onRemove={() => onChange({ ...filters, status: null })} />}
                    {filters.noCourses && <FilterChip label="Courses" value="None" onRemove={() => onChange({ ...filters, noCourses: false })} />}
                    {filters.irisStatus && (
                        <FilterChip
                            label="IRIS"
                            value={filters.irisStatus === 'in_iris' ? 'In IRIS' : 'Not in IRIS'}
                            onRemove={() => onChange({ ...filters, irisStatus: null })}
                        />
                    )}
                    {filters.missingField && (
                        <FilterChip
                            label="Missing"
                            value={MISSING_FIELD_CHIPS.find(c => c.value === filters.missingField)?.label ?? filters.missingField}
                            onRemove={() => onChange({ ...filters, missingField: null })}
                        />
                    )}
                    {filters.hasFlags && <FilterChip label="Flags" value="Has flags" onRemove={() => onChange({ ...filters, hasFlags: false })} />}
                    {filters.area && (
                        <FilterChip
                            label="Who"
                            value={AREA_LABELS[filters.area] ?? filters.area}
                            onRemove={() => onChange({ ...filters, area: null })}
                        />
                    )}
                    <button
                        type="button"
                        onClick={() => onChange(NO_FILTERS)}
                        className="text-xs font-semibold text-muted hover:text-primary px-2 py-1 rounded-lg hover:bg-surface-elevated transition-colors"
                    >
                        Reset filters
                    </button>
                </div>
            )}
        </div>
    );
}
