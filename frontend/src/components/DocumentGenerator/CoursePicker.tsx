import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { BookOpen, ChevronDown, Search } from 'lucide-react';
import Badge from '../ui/Badge';
import type { Course } from '../../lib/types';

/**
 * Course dropdown with type-to-filter and keyboard control
 * (↑/↓ to move, Enter to pick, Escape to close).
 */
export default function CoursePicker({ courses, counts, countLabel, value, onChange }: {
    courses: Course[];
    counts: Map<string, number>;
    /** "confirmed" / "completed" — shown next to each count. */
    countLabel: string;
    value: string;
    onChange: (courseId: string) => void;
}) {
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState('');
    const [active, setActive] = useState(0);
    const [showArchived, setShowArchived] = useState(false);
    const rootRef = useRef<HTMLDivElement>(null);
    const triggerRef = useRef<HTMLButtonElement>(null);
    const listRef = useRef<HTMLDivElement>(null);
    const listId = useId();
    const selected = courses.find(c => c.id === value);

    const archivedCount = useMemo(() => courses.filter(c => Boolean(c.archived_at)).length, [courses]);
    const baseCourses = useMemo(
        () => (showArchived ? courses : courses.filter(c => !c.archived_at || c.id === value)),
        [courses, showArchived, value],
    );

    const matches = useMemo(() => {
        const q = query.trim().toLowerCase();
        return q ? baseCourses.filter(c => c.name.toLowerCase().includes(q)) : baseCourses;
    }, [baseCourses, query]);

    const safeActive = matches.length > 0 ? Math.min(active, matches.length - 1) : 0;

    const openList = () => {
        setQuery('');
        setActive(Math.max(0, baseCourses.findIndex(c => c.id === value)));
        setOpen(true);
    };
    const closeAndFocusTrigger = () => {
        setOpen(false);
        triggerRef.current?.focus();
    };
    const pick = (course: Course | undefined) => {
        if (!course) return;
        onChange(course.id);
        closeAndFocusTrigger();
    };

    // Close when a pointer interaction lands outside the picker
    useEffect(() => {
        if (!open) return;
        const onPointer = (e: PointerEvent) => { if (!rootRef.current?.contains(e.target as Node)) setOpen(false); };
        document.addEventListener('pointerdown', onPointer);
        return () => document.removeEventListener('pointerdown', onPointer);
    }, [open]);

    useEffect(() => {
        listRef.current?.querySelector(`[data-index="${safeActive}"]`)?.scrollIntoView?.({ block: 'nearest' });
    }, [safeActive, open]);

    const onKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === 'ArrowDown') { e.preventDefault(); setActive(i => Math.min(i + 1, Math.max(0, matches.length - 1))); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(i => Math.max(i - 1, 0)); }
        else if (e.key === 'Enter') { e.preventDefault(); pick(matches[safeActive]); }
        else if (e.key === 'Escape') { e.preventDefault(); closeAndFocusTrigger(); }
    };

    return (
        <div
            ref={rootRef}
            className="relative z-30"
            onBlur={e => {
                if (open && !rootRef.current?.contains(e.relatedTarget as Node | null)) {
                    setOpen(false);
                }
            }}
        >
            <button
                ref={triggerRef}
                type="button"
                onClick={() => (open ? setOpen(false) : openList())}
                onKeyDown={e => {
                    if (e.key === 'ArrowDown' && !open) { e.preventDefault(); openList(); }
                    else if (e.key === 'Escape' && open) { e.preventDefault(); setOpen(false); }
                }}
                aria-haspopup="listbox"
                aria-expanded={open}
                aria-controls={listId}
                className="w-full flex items-center justify-between gap-3 h-11 px-3.5 bg-surface border border-border-subtle rounded-xl text-sm transition-colors hover:border-border-strong focus:outline-hidden focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500"
            >
                <span className="flex items-center gap-2.5 min-w-0">
                    <BookOpen size={16} className="text-muted shrink-0" />
                    <span className={`truncate ${selected ? 'text-primary font-medium' : 'text-muted'}`}>
                        {selected?.name || 'Choose a course...'}
                    </span>
                    {selected?.archived_at && (
                        <Badge tone="neutral" shape="pill" className="shrink-0">Archived</Badge>
                    )}
                </span>
                <ChevronDown size={16} className={`text-muted transition-transform shrink-0 ${open ? 'rotate-180' : ''}`} />
            </button>

            {open && (
                <div
                    tabIndex={-1}
                    className="absolute z-50 top-full left-0 right-0 mt-1.5 bg-surface rounded-xl shadow-float border border-border-subtle p-1 animate-popoverScaleIn origin-top"
                >
                    <div className="relative mb-1">
                        <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted pointer-events-none" />
                        <input
                            autoFocus
                            role="combobox"
                            aria-label="Search courses"
                            aria-expanded={open}
                            aria-controls={listId}
                            aria-activedescendant={matches[safeActive] ? `${listId}-${safeActive}` : undefined}
                            value={query}
                            onChange={e => { setQuery(e.target.value); setActive(0); }}
                            onKeyDown={onKeyDown}
                            placeholder="Search courses…"
                            className="w-full h-9 pl-8 pr-3 bg-surface-elevated/60 border border-border-subtle rounded-lg text-sm text-primary placeholder:text-muted/70 focus:outline-hidden focus:border-brand-500"
                        />
                    </div>
                    <div ref={listRef} id={listId} role="listbox" aria-label="Courses" className="max-h-72 overflow-y-auto">
                        {matches.length === 0 ? (
                            <div className="px-4 py-3 text-sm text-muted text-center">
                                {courses.length === 0 ? `No courses with ${countLabel} participants` : 'No matching courses'}
                            </div>
                        ) : matches.map((c, i) => {
                            const isSelected = c.id === value;
                            return (
                                <div
                                    key={c.id}
                                    id={`${listId}-${i}`}
                                    data-index={i}
                                    role="option"
                                    tabIndex={-1}
                                    aria-selected={isSelected}
                                    onMouseEnter={() => setActive(i)}
                                    onMouseDown={e => e.preventDefault()}
                                    onClick={() => pick(c)}
                                    onKeyDown={e => {
                                        if (e.key === 'Enter' || e.key === ' ') {
                                            e.preventDefault();
                                            pick(c);
                                        }
                                    }}
                                    className={`w-full flex items-center justify-between gap-3 px-3 py-2 rounded-lg text-left text-sm cursor-pointer transition-colors ${
                                        isSelected ? 'text-brand-600 dark:text-brand-400 font-medium' : 'text-primary'
                                    } ${i === safeActive ? 'bg-surface-elevated' : ''}`}
                                >
                                    <span className="flex items-center gap-2 min-w-0">
                                        <span className="truncate">{c.name}</span>
                                        {c.archived_at && (
                                            <Badge tone="neutral" shape="pill" className="shrink-0">Archived</Badge>
                                        )}
                                    </span>
                                    <Badge tone={isSelected ? 'brand' : 'neutral'} shape="pill" className="tabular-nums shrink-0">
                                        {counts.get(c.id) || 0} {countLabel}
                                    </Badge>
                                </div>
                            );
                        })}
                    </div>
                    {archivedCount > 0 && (
                        <div className="border-t border-border-subtle mt-1 pt-1 px-2 pb-0.5 flex items-center justify-between">
                            <button
                                type="button"
                                onMouseDown={e => e.preventDefault()}
                                onClick={() => setShowArchived(prev => !prev)}
                                className="text-xs font-medium text-muted hover:text-primary transition-colors cursor-pointer py-1"
                            >
                                {showArchived ? 'Hide archived courses' : `Show archived (${archivedCount})`}
                            </button>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}
