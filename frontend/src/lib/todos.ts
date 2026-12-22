import { todayISO } from './dateUtils';

export const TODO_CATEGORIES = ['general', 'booking', 'course', 'student', 'finance', 'note'] as const;
export type TodoCategory = typeof TODO_CATEGORIES[number];

export const TODO_STATUSES = ['open', 'in_progress', 'done'] as const;
export type TodoStatus = typeof TODO_STATUSES[number];

export const TODO_PRIORITIES = ['normal', 'high', 'urgent'] as const;
export type TodoPriority = typeof TODO_PRIORITIES[number];

export interface TodoChecklistItem {
    id: string;
    text: string;
    done: boolean;
}

export interface AdminProfile {
    id: string;
    email: string;
    full_name: string | null;
}

export interface TodoLinkedCourse {
    id: string;
    name: string;
}

export interface TodoLinkedStudent {
    id: string;
    first_name: string;
    last_name: string;
}

export interface AdminTodo {
    id: string;
    title: string;
    description: string;
    category: TodoCategory;
    status: TodoStatus;
    priority: TodoPriority;
    is_pinned: boolean;
    due_date: string | null;
    course_id: string | null;
    course_date: string | null;
    student_id: string | null;
    checklist: TodoChecklistItem[];
    assignee_id: string | null;
    created_by: string | null;
    completed_by: string | null;
    completed_at: string | null;
    created_at: string;
    updated_at: string;
    courses?: TodoLinkedCourse | null;
    students?: TodoLinkedStudent | null;
    comment_count: number;
}

export interface AdminTodoComment {
    id: string;
    todo_id: string;
    body: string;
    created_by: string | null;
    created_at: string;
}

export interface TodoTemplate {
    id: string;
    label: string;
    description: string;
    category: TodoCategory;
    priority: TodoPriority;
    defaultTitle: string;
    checklist: string[];
}

export const TODO_TEMPLATES: readonly TodoTemplate[] = [
    {
        id: 'course-booking',
        label: 'Course Booking Checklist',
        description: 'End-to-end setup for an upcoming course run',
        category: 'booking',
        priority: 'high',
        defaultTitle: 'Course setup & bookings — ',
        checklist: [
            'Book venue / room',
            'Confirm trainer & dates',
            'Arrange catering / refreshments',
            'Send student invitations',
            'Submit cheque requisition / invoice',
            'Print attendance sheet & SICAP forms',
        ],
    },
    {
        id: 'venue-trainer',
        label: 'Venue / Trainer Booking',
        description: 'Record who booked a room, trainer or equipment',
        category: 'booking',
        priority: 'normal',
        defaultTitle: 'Booked venue / trainer for ',
        checklist: [
            'Confirmation email received',
            'Time & address added to course session',
            'Quote / invoice requested',
        ],
    },
    {
        id: 'student-followup',
        label: 'Student Follow-Up',
        description: 'Call back, collect docs or confirm attendance',
        category: 'student',
        priority: 'normal',
        defaultTitle: 'Follow up with student — ',
        checklist: [
            'Call / email student',
            'Update enrollment or outcome in CRM',
        ],
    },
    {
        id: 'sicap-finance',
        label: 'SICAP / Invoice Prep',
        description: 'Track supplier invoice, quotes & cheque requisition',
        category: 'finance',
        priority: 'normal',
        defaultTitle: 'Invoice & cheque requisition — ',
        checklist: [
            'Verify supplier invoice details',
            'Check 3-quote threshold if needed',
            'Create cheque requisition in CRM',
            'Mark paid once cheque / EFT clears',
        ],
    },
];

export type DueState = 'overdue' | 'today' | 'tomorrow' | 'upcoming' | null;

export interface TodoFilterState {
    tab: 'active' | 'done';
    search: string;
    category: 'all' | TodoCategory;
    assignee: 'all' | 'mine' | 'unassigned' | string;
    focus: 'all' | 'in_progress' | 'overdue' | 'due_soon' | 'pinned';
}

export function normalizeChecklist(raw: unknown): TodoChecklistItem[] {
    if (!Array.isArray(raw)) return [];
    const items: TodoChecklistItem[] = [];
    for (let i = 0; i < raw.length; i++) {
        const entry = raw[i];
        if (!entry || typeof entry !== 'object') continue;
        const rec = entry as Record<string, unknown>;
        const text = typeof rec.text === 'string' ? rec.text.trim() : '';
        if (!text) continue;
        const id = typeof rec.id === 'string' && rec.id ? rec.id : `item-${i}`;
        items.push({ id, text, done: Boolean(rec.done) });
    }
    return items;
}

export function createChecklistItem(text: string): TodoChecklistItem {
    const id =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `chk-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    return { id, text: text.trim(), done: false };
}

export function checklistProgress(items: readonly TodoChecklistItem[]): { done: number; total: number } {
    let done = 0;
    for (const item of items) {
        if (item.done) done++;
    }
    return { done, total: items.length };
}

export function adminDisplayName(profile: AdminProfile | null | undefined): string {
    if (!profile) return 'Admin';
    const name = profile.full_name?.trim();
    if (name) return name;
    const local = profile.email.split('@')[0]?.trim();
    return local || profile.email || 'Admin';
}

export function adminShortName(profile: AdminProfile | null | undefined): string {
    const full = adminDisplayName(profile);
    return full.split(/\s+/)[0] || full;
}

export function adminInitials(profile: AdminProfile | null | undefined): string {
    const label = adminDisplayName(profile);
    const parts = label.split(/[\s._-]+/).filter(Boolean);
    if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
    return label.slice(0, 2).toUpperCase() || 'AD';
}

export function addDaysISO(iso: string, days: number): string {
    const [y, m, d] = iso.split('-').map(Number);
    const dt = new Date(y, (m || 1) - 1, (d || 1) + days);
    const yyyy = dt.getFullYear();
    const mm = String(dt.getMonth() + 1).padStart(2, '0');
    const dd = String(dt.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
}

export function getDueState(dueDate: string | null | undefined, status: TodoStatus, today = todayISO()): DueState {
    if (!dueDate || status === 'done') return null;
    const key = dueDate.slice(0, 10);
    if (key < today) return 'overdue';
    if (key === today) return 'today';
    if (key === addDaysISO(today, 1)) return 'tomorrow';
    return 'upcoming';
}

const SHORT_DUE_FMT = new Intl.DateTimeFormat('en-IE', { day: 'numeric', month: 'short' });
const SHORT_DUE_YEAR_FMT = new Intl.DateTimeFormat('en-IE', { day: 'numeric', month: 'short', year: 'numeric' });

export function formatShortDueDate(iso: string, today = todayISO()): string {
    const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
    if (!y || !m || !d) return iso;
    const dt = new Date(y, m - 1, d);
    const currentYear = Number(today.slice(0, 4));
    return (y !== currentYear ? SHORT_DUE_YEAR_FMT : SHORT_DUE_FMT).format(dt);
}

export function formatDueLabel(dueDate: string | null | undefined, status: TodoStatus, today = todayISO()): string {
    if (!dueDate) return '';
    const state = getDueState(dueDate, status, today);
    if (state === 'today') return 'Today';
    if (state === 'tomorrow') return 'Tomorrow';
    const short = formatShortDueDate(dueDate, today);
    if (state === 'overdue') return `Overdue · ${short}`;
    return short;
}

const PRIORITY_RANK: Record<TodoPriority, number> = {
    urgent: 0,
    high: 1,
    normal: 2,
};

const STATUS_ACTIVE_RANK: Record<TodoStatus, number> = {
    in_progress: 0,
    open: 1,
    done: 2,
};

const cmpText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function sortTodos(todos: readonly AdminTodo[], tab: 'active' | 'done', today = todayISO()): AdminTodo[] {
    const len = todos.length;
    if (len <= 1) return [...todos];

    if (tab === 'done') {
        const keyed = new Array<{ todo: AdminTodo; ts: string }>(len);
        for (let i = 0; i < len; i++) {
            const todo = todos[i];
            keyed[i] = { todo, ts: todo.completed_at ?? todo.updated_at };
        }
        keyed.sort((a, b) => cmpText(b.ts, a.ts));
        return keyed.map(k => k.todo);
    }

    const keyed = new Array<{
        todo: AdminTodo;
        pinned: boolean;
        overdue: number;
        priority: number;
        dueKey: string | null;
        statusRank: number;
        createdAt: string;
    }>(len);

    for (let i = 0; i < len; i++) {
        const todo = todos[i];
        const dueKey = todo.due_date ? todo.due_date.slice(0, 10) : null;
        keyed[i] = {
            todo,
            pinned: todo.is_pinned,
            overdue: dueKey !== null && todo.status !== 'done' && dueKey < today ? 0 : 1,
            priority: PRIORITY_RANK[todo.priority],
            dueKey,
            statusRank: STATUS_ACTIVE_RANK[todo.status],
            createdAt: todo.created_at,
        };
    }

    keyed.sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        if (a.overdue !== b.overdue) return a.overdue - b.overdue;
        if (a.priority !== b.priority) return a.priority - b.priority;
        if (a.dueKey && b.dueKey && a.dueKey !== b.dueKey) {
            return cmpText(a.dueKey, b.dueKey);
        }
        if (a.dueKey !== b.dueKey) return a.dueKey ? -1 : 1;
        if (a.statusRank !== b.statusRank) return a.statusRank - b.statusRank;
        return cmpText(b.createdAt, a.createdAt);
    });
    return keyed.map(k => k.todo);
}

export function filterTodos(
    todos: readonly AdminTodo[],
    filters: TodoFilterState,
    currentUserId: string | undefined,
    profilesById: ReadonlyMap<string, AdminProfile>,
    today = todayISO(),
): AdminTodo[] {
    const q = filters.search.trim().toLowerCase();
    const terms = q ? q.split(/\s+/).filter(Boolean) : null;
    const weekCutoff = filters.tab === 'active' && filters.focus === 'due_soon' ? addDaysISO(today, 7) : '';

    const matched: AdminTodo[] = [];
    for (let i = 0; i < todos.length; i++) {
        const todo = todos[i];
        const isDone = todo.status === 'done';
        if (filters.tab === 'active' && isDone) continue;
        if (filters.tab === 'done' && !isDone) continue;

        if (filters.category !== 'all' && todo.category !== filters.category) continue;

        if (filters.assignee === 'mine') {
            if (!currentUserId || todo.assignee_id !== currentUserId) continue;
        } else if (filters.assignee === 'unassigned') {
            if (todo.assignee_id !== null) continue;
        } else if (filters.assignee !== 'all') {
            if (todo.assignee_id !== filters.assignee) continue;
        }

        if (filters.tab === 'active') {
            if (filters.focus === 'in_progress' && todo.status !== 'in_progress') continue;
            if (filters.focus === 'pinned' && !todo.is_pinned) continue;
            if (filters.focus === 'overdue') {
                if (!todo.due_date || todo.due_date.slice(0, 10) >= today) continue;
            }
            if (filters.focus === 'due_soon') {
                if (!isDueSoon(todo, today, weekCutoff)) continue;
            }
        }

        if (terms) {
            const studentText = todo.students ? `${todo.students.first_name} ${todo.students.last_name}` : '';
            const courseText = todo.courses?.name ?? '';
            const assigneeText = todo.assignee_id ? adminDisplayName(profilesById.get(todo.assignee_id)) : '';
            const authorText = todo.created_by ? adminDisplayName(profilesById.get(todo.created_by)) : '';
            const checklistText = todo.checklist.length > 0 ? todo.checklist.map(c => c.text).join(' ') : '';
            const haystack = `${todo.title} ${todo.description} ${courseText} ${studentText} ${assigneeText} ${authorText} ${checklistText}`.toLowerCase();
            let allMatch = true;
            for (let j = 0; j < terms.length; j++) {
                if (!haystack.includes(terms[j])) {
                    allMatch = false;
                    break;
                }
            }
            if (!allMatch) continue;
        }

        matched.push(todo);
    }

    return sortTodos(matched, filters.tab, today);
}

export interface TodoBadgeStats {
    openCount: number;
    inProgressCount: number;
    overdueCount: number;
    dueTodayCount: number;
    urgentCount: number;
    pinnedCount: number;
    doneCount: number;
}

export function computeTodoStats(todos: readonly AdminTodo[], today = todayISO()): TodoBadgeStats {
    let openCount = 0;
    let inProgressCount = 0;
    let overdueCount = 0;
    let dueTodayCount = 0;
    let urgentCount = 0;
    let pinnedCount = 0;
    let doneCount = 0;

    for (const todo of todos) {
        if (todo.status === 'done') {
            doneCount++;
            continue;
        }
        openCount++;
        if (todo.status === 'in_progress') inProgressCount++;
        if (todo.is_pinned) pinnedCount++;
        if (todo.priority === 'urgent') urgentCount++;
        const due = getDueState(todo.due_date, todo.status, today);
        if (due === 'overdue') overdueCount++;
        else if (due === 'today') dueTodayCount++;
    }

    return { openCount, inProgressCount, overdueCount, dueTodayCount, urgentCount, pinnedCount, doneCount };
}

/** Top active items for the Dashboard card: pinned, overdue, due today, urgent, then newest. */
export function selectDashboardTodos(todos: readonly AdminTodo[], today = todayISO(), limit = 5): AdminTodo[] {
    const active = todos.filter(t => t.status !== 'done');
    return sortTodos(active, 'active', today).slice(0, limit);
}

/** ISO date string for the next Monday strictly after `from`. */
export function nextMondayISO(from = todayISO()): string {
    const [y, m, d] = from.slice(0, 10).split('-').map(Number);
    const dt = new Date(y, (m || 1) - 1, d || 1);
    const day = dt.getDay(); // 0 = Sun, 1 = Mon, ...
    const delta = day === 0 ? 1 : (8 - day);
    return addDaysISO(from.slice(0, 10), delta);
}

/** Due from today up to `weekCutoff`; overdue ones have their own filter. */
function isDueSoon(todo: AdminTodo, today: string, weekCutoff: string): boolean {
    const due = todo.due_date?.slice(0, 10);
    return !!due && due >= today && due <= weekCutoff;
}

/** Active todos due from today to today + 7 days (matches the `due_soon` filter exactly). */
export function countDueSoonTodos(todos: readonly AdminTodo[], today = todayISO()): number {
    const weekCutoff = addDaysISO(today, 7);
    let count = 0;
    for (const todo of todos) {
        if (todo.status !== 'done' && isDueSoon(todo, today, weekCutoff)) count++;
    }
    return count;
}

export function nextPriority(priority: TodoPriority): TodoPriority {
    if (priority === 'normal') return 'high';
    if (priority === 'high') return 'urgent';
    return 'normal';
}

export type TodoGroupBy = 'none' | 'due' | 'course' | 'assignee';

export interface TodoGroup {
    key: string;
    label: string;
    items: AdminTodo[];
}

export function groupTodos(
    todos: readonly AdminTodo[],
    groupBy: TodoGroupBy,
    profilesById: ReadonlyMap<string, AdminProfile>,
    today = todayISO(),
): TodoGroup[] {
    if (groupBy === 'none') {
        return [{ key: 'all', label: '', items: [...todos] }];
    }
    const map = new Map<string, TodoGroup>();
    const add = (key: string, label: string, item: AdminTodo) => {
        const g = map.get(key);
        if (g) g.items.push(item);
        else map.set(key, { key, label, items: [item] });
    };

    if (groupBy === 'due') {
        const weekCutoff = addDaysISO(today, 7);
        const order = [
            { key: 'overdue', label: 'Overdue' },
            { key: 'today', label: 'Due Today' },
            { key: 'week', label: 'Next 7 Days' },
            { key: 'later', label: 'Later' },
            { key: 'none', label: 'No Due Date' },
        ];
        for (const item of todos) {
            if (!item.due_date) {
                add('none', 'No Due Date', item);
            } else {
                const d = item.due_date.slice(0, 10);
                if (d < today && item.status !== 'done') add('overdue', 'Overdue', item);
                else if (d === today) add('today', 'Due Today', item);
                else if (d <= weekCutoff) add('week', 'Next 7 Days', item);
                else add('later', 'Later', item);
            }
        }
        return order.map(o => map.get(o.key)).filter((g): g is TodoGroup => Boolean(g && g.items.length > 0));
    }

    if (groupBy === 'course') {
        for (const item of todos) {
            if (item.course_id && item.courses?.name) {
                add(`course:${item.course_id}`, item.courses.name, item);
            } else {
                add('no-course', 'No linked course', item);
            }
        }
        return [...map.values()].sort((a, b) => {
            if (a.key === 'no-course') return 1;
            if (b.key === 'no-course') return -1;
            return a.label.localeCompare(b.label);
        });
    }

    // groupBy === 'assignee'
    for (const item of todos) {
        if (item.assignee_id) {
            const p = profilesById.get(item.assignee_id);
            add(`assignee:${item.assignee_id}`, adminDisplayName(p), item);
        } else {
            add('unassigned', 'Unassigned', item);
        }
    }
    return [...map.values()].sort((a, b) => {
        if (a.key === 'unassigned') return 1;
        if (b.key === 'unassigned') return -1;
        return a.label.localeCompare(b.label);
    });
}

