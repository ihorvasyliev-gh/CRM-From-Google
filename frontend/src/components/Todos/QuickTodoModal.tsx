import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CheckSquare } from 'lucide-react';
import Modal from '../ui/Modal';
import TodoQuickAdd, { type TodoDraftSeed } from './TodoQuickAdd';
import { useAdminProfiles, useCreateTodo, type CreateTodoInput } from '../../hooks/useTodos';
import { useOptionalAuth } from '../../contexts/AuthContext';
import { fetchCourses } from '../../lib/queries';
import { toast } from '../../lib/toast';
import { errorMessage } from '../../lib/errors';
import type { NavigateFn } from '../../lib/navigation';

export interface QuickTodoModalProps {
    open: boolean;
    seed?: TodoDraftSeed | null;
    onClose: () => void;
    onNavigate?: NavigateFn;
}

/**
 * Global Quick To-Do modal (hotkey `T`, plus `+ To-Do` triggers on Dashboard, Board cohorts, and StudentDetail).
 * Lets admins create a shared task without leaving their current page.
 */
export default function QuickTodoModal({ open, seed, onClose, onNavigate }: QuickTodoModalProps) {
    const user = useOptionalAuth()?.user ?? null;
    const { data: allCourses = [] } = useQuery({
        queryKey: ['courses'],
        queryFn: fetchCourses,
        enabled: open,
        staleTime: 60_000,
    });
    const activeCourses = useMemo(() => allCourses.filter(c => !c.archived_at), [allCourses]);
    const { profiles } = useAdminProfiles(open);
    const createTodo = useCreateTodo();

    const effectiveSeed = useMemo<TodoDraftSeed>(() => ({
        key: seed?.key ?? 1,
        focus: true,
        category: seed?.category,
        student: seed?.student,
        courseId: seed?.courseId,
        courseDate: seed?.courseDate,
    }), [seed]);

    const handleSubmit = async (input: CreateTodoInput) => {
        try {
            const created = await createTodo.mutateAsync(input);
            onClose();
            toast.success(`Added "${created.title}"`, onNavigate ? {
                action: {
                    label: 'Open in To-Do',
                    kind: 'navigate',
                    onClick: () => onNavigate('todos', { todoId: created.id }),
                },
            } : undefined);
        } catch (err) {
            toast.error(errorMessage(err, 'Could not create to-do'));
        }
    };

    return (
        <Modal
            open={open}
            onClose={onClose}
            title="Quick Team To-Do"
            subtitle="Create a shared task without leaving this page"
            icon={CheckSquare}
            tone="brand"
            size="lg"
            labelId="quick-todo-modal-title"
        >
            <TodoQuickAdd
                courses={activeCourses}
                profiles={profiles}
                currentUserId={user?.id}
                submitting={createTodo.isPending}
                seed={effectiveSeed}
                onSubmit={handleSubmit}
            />
        </Modal>
    );
}
