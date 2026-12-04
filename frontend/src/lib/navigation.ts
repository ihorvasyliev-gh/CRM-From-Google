import type { InviteFilter } from './inviteDeadline';
import type { EnrollmentStatus } from './types';

/** Router state an admin page can be opened with, e.g. the board narrowed to one course date. */
export interface NavState {
    courseId?: string;
    courseDate?: string;
    inviteFilter?: InviteFilter;
    /** Board: the status column to bring into view */
    status?: EnrollmentStatus;
    /** Courses: open the "new course" dialog */
    openCreate?: boolean;
    /** To-Do: focus the quick-add input (optionally pre-linked to a student or course) */
    newTodo?: boolean;
    studentId?: string;
    studentName?: string;
    /** To-Do: open a specific item's detail dialog */
    todoId?: string;
    /** To-Do: apply a preset filter on open (e.g. overdue from Dashboard) */
    todoFilter?: 'overdue' | 'due_soon' | 'mine';
    /** Students: pre-fill search query (e.g. "View all matches" from Cmd+K) */
    studentSearch?: string;
    /** Cheque Requisitions: filter history by supplier name */
    chequeSupplier?: string;
    /** Documents Studio: open a specific sub-tab */
    docTab?: 'generate' | 'templates' | 'variables';
}

/** Opens an admin tab (a top-level route such as 'enrollments'), optionally with state. */
export type NavigateFn = (tab: string, state?: NavState) => void;
