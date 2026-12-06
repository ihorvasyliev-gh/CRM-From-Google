import { memo, useState } from 'react';
import {
    BookOpen,
    Calendar,
    Check,
    ChevronDown,
    Clock,
    Flag,
    ListChecks,
    MessageSquare,
    Pin,
    RotateCcw,
    Trash2,
    User,
    UserCheck,
} from 'lucide-react';
import { formatShortDate, todayISO } from '../../lib/dateUtils';
import { fullName } from '../../lib/types';
import {
    addDaysISO,
    adminShortName,
    checklistProgress,
    formatDueLabel,
    getDueState,
    nextMondayISO,
    nextPriority,
    type AdminProfile,
    type AdminTodo,
} from '../../lib/todos';
import type { UpdateTodoInput } from '../../hooks/useTodos';
import { IconButton } from '../ui/Button';
import AdminAvatar from './AdminAvatar';
import { CATEGORY_META, formatRelativeTimestamp, PRIORITY_META } from './todoMeta';

export interface TodoRowProps {
    todo: AdminTodo;
    profilesById: ReadonlyMap<string, AdminProfile>;
    currentUserId?: string;
    today?: string;
    nextMon?: string;
    selected?: boolean;
    focused?: boolean;
    onToggleSelect?: (todo: AdminTodo, shiftKey: boolean) => void;
    onOpen: (todo: AdminTodo) => void;
    onToggleDone: (todo: AdminTodo) => void;
    onToggleInProgress: (todo: AdminTodo) => void;
    onTogglePin: (todo: AdminTodo) => void;
    onQuickUpdate?: (todo: AdminTodo, patch: UpdateTodoInput['patch']) => void;
    onToggleChecklistItem?: (todo: AdminTodo, itemId: string) => void;
    onDelete: (todo: AdminTodo) => void;
    onOpenCourse?: (courseId: string, courseDate?: string | null) => void;
    onOpenStudent?: (studentId: string) => void;
    measureRef?: (node: Element | null) => void;
    dataIndex?: number;
}

const TodoRow = memo(function TodoRow({
    todo,
    profilesById,
    currentUserId,
    today: todayProp,
    nextMon: nextMonProp,
    selected = false,
    focused = false,
    onToggleSelect,
    onOpen,
    onToggleDone,
    onToggleInProgress,
    onTogglePin,
    onQuickUpdate,
    onToggleChecklistItem,
    onDelete,
    onOpenCourse,
    onOpenStudent,
    measureRef,
    dataIndex,
}: TodoRowProps) {
    const [checklistExpanded, setChecklistExpanded] = useState(false);

    const isDone = todo.status === 'done';
    const isInProgress = todo.status === 'in_progress';
    const today = todayProp ?? todayISO();
    const dueState = getDueState(todo.due_date, todo.status, today);
    const dueLabel = formatDueLabel(todo.due_date, todo.status, today);
    const cat = CATEGORY_META[todo.category];
    const CatIcon = cat.icon;
    const priority = PRIORITY_META[todo.priority];
    const PriorityIcon = priority.icon;
    const progress = checklistProgress(todo.checklist);

    const assignee = todo.assignee_id ? profilesById.get(todo.assignee_id) : null;
    const author = todo.created_by ? profilesById.get(todo.created_by) : null;
    const completer = todo.completed_by ? profilesById.get(todo.completed_by) : null;

    const duePillCls =
        dueState === 'overdue'
            ? 'bg-danger/10 text-status-rejected border-danger/25'
            : dueState === 'today'
                ? 'bg-warning/15 text-status-requested border-warning/30'
                : 'bg-surface-elevated text-muted border-border-subtle';

    const canAssignMe = !isDone && Boolean(currentUserId) && Boolean(onQuickUpdate) && todo.assignee_id !== currentUserId;
    const nextDuePlusOne = !isDone && onQuickUpdate
        ? addDaysISO(todo.due_date && todo.due_date >= today ? todo.due_date : today, 1)
        : '';
    const nextMon = nextMonProp ?? (!isDone && onQuickUpdate ? nextMondayISO(today) : '');

    return (
        <li
            ref={measureRef}
            data-index={dataIndex}
            className={`group relative flex items-start gap-2.5 sm:gap-3 px-3.5 sm:px-4 py-3 transition-colors hover:bg-surface-elevated/50 ${
                selected ? 'bg-brand-500/8' : todo.is_pinned && !isDone ? 'bg-amber-500/[0.03]' : ''
            } ${focused ? 'ring-2 ring-inset ring-brand-500/40 bg-surface-elevated/40' : ''}`}
        >
            {/* Optional bulk select checkbox */}
            {onToggleSelect && (
                <input
                    type="checkbox"
                    checked={selected}
                    onClick={e => {
                        e.stopPropagation();
                        if (e.shiftKey) window.getSelection?.()?.removeAllRanges();
                        onToggleSelect(todo, e.shiftKey);
                    }}
                    onChange={() => { /* handled in onClick to capture shiftKey */ }}
                    aria-label={`Select "${todo.title}"`}
                    className={`mt-1 w-3.5 h-3.5 rounded-sm accent-brand-500 cursor-pointer shrink-0 transition-opacity ${
                        selected ? 'opacity-100' : 'opacity-40 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100'
                    }`}
                />
            )}

            {/* Complete Checkbox */}
            <button
                type="button"
                onClick={() => onToggleDone(todo)}
                aria-label={isDone ? `Mark "${todo.title}" as open` : `Mark "${todo.title}" as done`}
                aria-pressed={isDone}
                className={`mt-0.5 flex items-center justify-center w-5 h-5 rounded-md border-2 transition-all shrink-0 cursor-pointer focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500/40 ${
                    isDone
                        ? 'bg-success border-success text-white'
                        : isInProgress
                            ? 'border-brand-500 bg-brand-500/10 hover:bg-brand-500/20 text-transparent hover:text-brand-500'
                            : 'border-border-strong bg-surface hover:border-brand-500 text-transparent hover:text-brand-500/70'
                }`}
            >
                <Check size={12} strokeWidth={3} />
            </button>

            {/* Main Clickable Content */}
            <div className="flex-1 min-w-0">
                <div className="flex items-start gap-2">
                    <button
                        type="button"
                        onClick={() => onOpen(todo)}
                        className="text-left flex-1 min-w-0 group/title cursor-pointer focus-visible:outline-hidden"
                    >
                        <div className="flex items-center gap-1.5 flex-wrap">
                            {todo.is_pinned && !isDone && (
                                <Pin size={12} className="text-amber-500 shrink-0" aria-label="Pinned" />
                            )}
                            <span
                                className={`text-sm font-semibold leading-snug group-hover/title:text-brand-600 dark:group-hover/title:text-brand-400 transition-colors ${
                                    isDone ? 'line-through text-muted' : 'text-primary'
                                }`}
                            >
                                {todo.title}
                            </span>
                        </div>
                        {todo.description && (
                            <p className="text-xs text-muted line-clamp-1 mt-0.5">{todo.description}</p>
                        )}
                    </button>
                </div>

                {/* Pills & Metadata Row */}
                <div className="flex flex-wrap items-center gap-1.5 mt-2">
                    {/* Category */}
                    <span className={`inline-flex items-center gap-1 px-2 h-5 rounded-md text-[11px] font-semibold border ${cat.pillCls}`}>
                        <CatIcon size={11} />
                        {cat.shortLabel}
                    </span>

                    {/* In Progress badge */}
                    {isInProgress && (
                        <span className="inline-flex items-center gap-1 px-2 h-5 rounded-md text-[11px] font-semibold border bg-brand-500/10 text-brand-600 dark:text-brand-400 border-brand-500/25">
                            <Clock size={11} />
                            In Progress
                        </span>
                    )}

                    {/* Priority (clickable to cycle) */}
                    {!isDone && todo.priority !== 'normal' && (
                        onQuickUpdate ? (
                            <button
                                type="button"
                                onClick={() => onQuickUpdate(todo, { priority: nextPriority(todo.priority) })}
                                title="Click to cycle priority"
                                className={`inline-flex items-center gap-1 px-2 h-5 rounded-md text-[11px] font-semibold border cursor-pointer hover:opacity-85 transition-opacity ${priority.pillCls}`}
                            >
                                {PriorityIcon && <PriorityIcon size={11} />}
                                {priority.label}
                            </button>
                        ) : (
                            <span className={`inline-flex items-center gap-1 px-2 h-5 rounded-md text-[11px] font-semibold border ${priority.pillCls}`}>
                                {PriorityIcon && <PriorityIcon size={11} />}
                                {priority.label}
                            </span>
                        )
                    )}

                    {/* Due Date */}
                    {todo.due_date && (
                        <span className={`inline-flex items-center gap-1 px-2 h-5 rounded-md text-[11px] font-semibold border tabular-nums ${duePillCls}`}>
                            <Calendar size={11} />
                            {dueLabel}
                        </span>
                    )}

                    {/* Checklist Progress (click to expand mini-checklist inline) */}
                    {progress.total > 0 && (
                        <button
                            type="button"
                            onClick={() => {
                                if (onToggleChecklistItem) setChecklistExpanded(e => !e);
                                else onOpen(todo);
                            }}
                            aria-expanded={onToggleChecklistItem ? checklistExpanded : undefined}
                            className={`inline-flex items-center gap-1 px-2 h-5 rounded-md text-[11px] font-semibold border tabular-nums cursor-pointer transition-colors ${
                                progress.done === progress.total
                                    ? 'bg-success/10 text-status-confirmed border-success/25'
                                    : 'bg-surface-elevated text-muted border-border-subtle hover:text-primary'
                            }`}
                            title={onToggleChecklistItem ? 'Toggle inline checklist' : 'Open checklist'}
                        >
                            <ListChecks size={11} />
                            {progress.done}/{progress.total}
                            {onToggleChecklistItem && (
                                <ChevronDown size={10} className={`transition-transform ${checklistExpanded ? 'rotate-180' : ''}`} />
                            )}
                        </button>
                    )}

                    {/* Comments count */}
                    {todo.comment_count > 0 && (
                        <button
                            type="button"
                            onClick={() => onOpen(todo)}
                            className="inline-flex items-center gap-1 px-2 h-5 rounded-md text-[11px] font-semibold border bg-surface-elevated text-muted border-border-subtle hover:text-primary cursor-pointer tabular-nums"
                            title={`${todo.comment_count} comment${todo.comment_count === 1 ? '' : 's'}`}
                        >
                            <MessageSquare size={11} />
                            {todo.comment_count}
                        </button>
                    )}

                    {/* Linked Course (+ optional Date) */}
                    {todo.course_id && todo.courses && (
                        <button
                            type="button"
                            onClick={() => onOpenCourse?.(todo.course_id!, todo.course_date)}
                            className="inline-flex items-center gap-1 px-2 h-5 rounded-md text-[11px] font-semibold border bg-brand-500/8 text-brand-600 dark:text-brand-400 border-brand-500/20 hover:bg-brand-500/15 transition-colors cursor-pointer max-w-[220px]"
                            title="Open course on Enrollment Board"
                        >
                            <BookOpen size={11} className="shrink-0" />
                            <span className="truncate">
                                {todo.courses.name}
                                {todo.course_date ? ` · ${formatShortDate(todo.course_date)}` : ''}
                            </span>
                        </button>
                    )}

                    {/* Linked Student */}
                    {todo.student_id && todo.students && (
                        <button
                            type="button"
                            onClick={() => onOpenStudent?.(todo.student_id!)}
                            className="inline-flex items-center gap-1 px-2 h-5 rounded-md text-[11px] font-semibold border bg-info/10 text-status-invited border-info/25 hover:bg-info/20 transition-colors cursor-pointer max-w-[180px]"
                            title="Open student details"
                        >
                            <User size={11} className="shrink-0" />
                            <span className="truncate">{fullName(todo.students) || 'Student'}</span>
                        </button>
                    )}

                    {/* Inline quick triage buttons (hover/focus on desktop) */}
                    {!isDone && onQuickUpdate && (
                        <div className="hidden md:inline-flex items-center gap-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
                            {canAssignMe && (
                                <button
                                    type="button"
                                    onClick={() => onQuickUpdate(todo, { assignee_id: currentUserId! })}
                                    className="inline-flex items-center gap-1 px-1.5 h-5 rounded-md text-[11px] font-semibold bg-surface hover:bg-brand-500/10 text-muted hover:text-brand-600 dark:hover:text-brand-400 border border-border-subtle cursor-pointer transition-colors"
                                    title="Assign to me"
                                >
                                    <UserCheck size={10} />
                                    Me
                                </button>
                            )}
                            <button
                                type="button"
                                onClick={() => onQuickUpdate(todo, { due_date: nextDuePlusOne })}
                                className="px-1.5 h-5 rounded-md text-[11px] font-semibold bg-surface hover:bg-surface-elevated text-muted hover:text-primary border border-border-subtle cursor-pointer transition-colors"
                                title={`Reschedule to ${formatShortDate(nextDuePlusOne)}`}
                            >
                                +1d
                            </button>
                            <button
                                type="button"
                                onClick={() => onQuickUpdate(todo, { due_date: nextMon })}
                                className="px-1.5 h-5 rounded-md text-[11px] font-semibold bg-surface hover:bg-surface-elevated text-muted hover:text-primary border border-border-subtle cursor-pointer transition-colors"
                                title={`Reschedule to Next Mon (${formatShortDate(nextMon)})`}
                            >
                                Next Mon
                            </button>
                            {todo.priority === 'normal' && (
                                <button
                                    type="button"
                                    onClick={() => onQuickUpdate(todo, { priority: nextPriority(todo.priority) })}
                                    className="inline-flex items-center gap-0.5 px-1.5 h-5 rounded-md text-[11px] font-semibold bg-surface hover:bg-amber-500/10 text-muted hover:text-status-requested border border-border-subtle cursor-pointer transition-colors"
                                    title="Raise priority"
                                >
                                    <Flag size={10} />
                                </button>
                            )}
                        </div>
                    )}

                    {/* Assignee + Author / Completed audit */}
                    <div className="inline-flex items-center gap-2 ml-auto text-[11px] text-muted">
                        {todo.assignee_id && (
                            <span className="inline-flex items-center gap-1 text-primary font-medium">
                                <AdminAvatar profile={assignee} seed={todo.assignee_id} />
                                <span>{adminShortName(assignee)}</span>
                            </span>
                        )}
                        <span className="hidden sm:inline">
                            {isDone && todo.completed_at
                                ? `Done by ${adminShortName(completer)} · ${formatRelativeTimestamp(todo.completed_at)}`
                                : `Added by ${adminShortName(author)} · ${formatRelativeTimestamp(todo.created_at)}`}
                        </span>
                    </div>
                </div>

                {/* Expandable inline mini-checklist */}
                {checklistExpanded && onToggleChecklistItem && todo.checklist.length > 0 && (
                    <ul className="mt-2.5 pl-1 space-y-1 border-l-2 border-border-subtle">
                        {todo.checklist.map(item => (
                            <li key={item.id} className="flex items-center gap-2 pl-2 py-0.5 text-xs">
                                <button
                                    type="button"
                                    onClick={() => onToggleChecklistItem(todo, item.id)}
                                    aria-label={item.done ? `Uncheck "${item.text}"` : `Check "${item.text}"`}
                                    aria-pressed={item.done}
                                    className={`flex items-center justify-center w-3.5 h-3.5 rounded-sm border transition-colors shrink-0 cursor-pointer ${
                                        item.done
                                            ? 'bg-success border-success text-white'
                                            : 'border-border-strong hover:border-brand-500 text-transparent'
                                    }`}
                                >
                                    <Check size={9} strokeWidth={3} />
                                </button>
                                <span className={item.done ? 'line-through text-muted' : 'text-primary'}>
                                    {item.text}
                                </span>
                            </li>
                        ))}
                    </ul>
                )}
            </div>

            {/* Quick Row Actions */}
            <div className="flex items-center gap-0.5 shrink-0 sm:opacity-70 sm:group-hover:opacity-100 sm:focus-within:opacity-100 transition-opacity">
                {!isDone ? (
                    <>
                        <IconButton
                            size="sm"
                            tone="brand"
                            active={isInProgress}
                            label={isInProgress ? 'Move back to Open' : 'Mark In Progress'}
                            onClick={() => onToggleInProgress(todo)}
                        >
                            <Clock size={14} />
                        </IconButton>
                        <IconButton
                            size="sm"
                            active={todo.is_pinned}
                            label={todo.is_pinned ? 'Unpin' : 'Pin to top'}
                            onClick={() => onTogglePin(todo)}
                        >
                            <Pin size={14} />
                        </IconButton>
                    </>
                ) : (
                    <IconButton
                        size="sm"
                        tone="brand"
                        label="Reopen task"
                        onClick={() => onToggleDone(todo)}
                    >
                        <RotateCcw size={14} />
                    </IconButton>
                )}
                <IconButton
                    size="sm"
                    tone="danger"
                    label="Delete to-do"
                    onClick={() => onDelete(todo)}
                >
                    <Trash2 size={14} />
                </IconButton>
            </div>
        </li>
    );
});

export default TodoRow;
