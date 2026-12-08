import { memo, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { lazyWithRetry } from '../lib/lazyWithRetry';
import BulkEmailModalHost from './BulkEmailModalHost';
import ConfirmDialog from './ConfirmDialog';
import { GlobalToaster } from './Toast';
import { toast } from '../lib/toast';
import { fullName, type Student, type StudentFormData, type StudentPayload } from '../lib/types';
import { createStudent, deleteStudent, fetchStudent, fetchStudentByEmail, updateStudent } from '../lib/students';
import { applyStudentChange } from '../lib/studentCache';
import { deleteStudentMessage } from './Students/studentListData';
import { ENROLLMENTS_KEY, removeCachedEnrollments } from '../lib/enrollmentCache';
import type { EnrollmentWithRelations } from '../lib/documentRender';
import type { EnrollmentRow } from '../hooks/useEnrollments';
import type { TodoDraftSeed } from './Todos/TodoQuickAdd';
import { useDialogMount, useLastPresent } from '../hooks/usePresence';
import { useGlobalHotkeys } from '../hooks/useGlobalHotkeys';
import { useConfirmationNotifier } from '../hooks/useConfirmationNotifier';
import { useTodoRealtimeNotifier } from '../hooks/useTodos';
import { usePendingApprovalsCount } from '../hooks/useApprovals';
import { useStudentDrawer, useVisibleStudentIds } from './Viewer/studentDrawer';
import { subscribeAppModals, type StudentDetailActions } from '../lib/appShellStore';
import type { NavigateFn } from '../lib/navigation';
import type { Density } from '../hooks/useDensity';

const StudentDetailDrawer = lazyWithRetry(() => import('./StudentDetailDrawer'));
const PendingApprovalsModal = lazyWithRetry(() => import('./PendingApprovalsModal'));
const CommandPalette = lazyWithRetry(() => import('./CommandPalette'));
const KeyboardShortcutsModal = lazyWithRetry(() => import('./KeyboardShortcutsModal'));
const StudentModal = lazyWithRetry(() => import('./StudentModal'));
const StudentDetail = lazyWithRetry(() => import('./StudentDetail'));
const EnrollmentModal = lazyWithRetry(() => import('./EnrollmentModal'));
const QuickTodoModal = lazyWithRetry(() => import('./Todos/QuickTodoModal'));

const RECENT_STUDENTS_KEY = 'crm_recent_students';

interface RecentStudentEntry {
    id: string;
    name: string;
    subtitle?: string;
}

function readRecentStudents(): RecentStudentEntry[] {
    try {
        const raw = localStorage.getItem(RECENT_STUDENTS_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter(
            (e): e is RecentStudentEntry =>
                !!e && typeof e === 'object' && typeof e.id === 'string' && typeof e.name === 'string',
        ).slice(0, 5);
    } catch {
        return [];
    }
}

export interface GlobalModalsHostProps {
    isAdmin: boolean;
    isViewer: boolean;
    tabKeys: readonly string[];
    navigate: NavigateFn;
    darkMode: boolean;
    toggleDarkMode: () => void;
    density: Density;
    toggleDensity: () => void;
}

/**
 * Owns all global modals, deep-link `?student=` synchronization, global hotkeys, and notification
 * subscribers in isolation so opening Cmd+K, Shortcuts, Quick To-Do, Approvals, or Student Detail
 * causes zero re-renders of App, sidebar, header, or mounted `<Activity>` pages.
 * Mounted with `key={user.id}` so switching accounts or signing out resets all modal state cleanly.
 */
const GlobalModalsHost = memo(function GlobalModalsHost({
    isAdmin,
    isViewer,
    tabKeys,
    navigate,
    darkMode,
    toggleDarkMode,
    density,
    toggleDensity,
}: GlobalModalsHostProps) {
    const queryClient = useQueryClient();
    const navigateFn = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();

    const [approvalsModalOpen, setApprovalsModalOpen] = useState(false);
    const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
    const [shortcutsModalOpen, setShortcutsModalOpen] = useState(false);
    const [quickTodoOpen, setQuickTodoOpen] = useState(false);
    const [quickTodoSeed, setQuickTodoSeed] = useState<TodoDraftSeed | null>(null);
    const [recentStudents, setRecentStudents] = useState<RecentStudentEntry[]>(readRecentStudents);
    const [globalAddStudentOpen, setGlobalAddStudentOpen] = useState(false);
    const [globalEditStudent, setGlobalEditStudent] = useState<StudentFormData | null>(null);
    const [globalDeleteStudent, setGlobalDeleteStudent] = useState<Student | null>(null);
    const [globalEnrollModalOpen, setGlobalEnrollModalOpen] = useState(false);
    const [globalEnrollStudentId, setGlobalEnrollStudentId] = useState<string | undefined>();
    const [globalStudentDetail, setGlobalStudentDetail] = useState<Student | null>(null);
    const [studentDetailActions, setStudentDetailActions] = useState<StudentDetailActions | null>(null);

    const viewerDrawer = useStudentDrawer();
    const viewerListIds = useVisibleStudentIds();

    // Only subscribe to pending approvals count while CommandPalette is actually open
    const { count: paletteApprovalsCount } = usePendingApprovalsCount(commandPaletteOpen && isAdmin);

    const openQuickTodo = useCallback((seed?: Omit<TodoDraftSeed, 'key'>) => {
        setQuickTodoSeed(seed ? { ...seed, key: Date.now() } : { key: Date.now(), focus: true });
        setQuickTodoOpen(true);
    }, []);

    const openGlobalAddStudent = useCallback(() => {
        setGlobalEditStudent(null);
        setGlobalAddStudentOpen(true);
    }, []);

    const openGlobalEditStudent = useCallback((student: Student) => {
        setGlobalEditStudent({
            id: student.id,
            first_name: student.first_name || '',
            last_name: student.last_name || '',
            email: student.email || '',
            phone: student.phone || '',
            address: student.address || '',
            eircode: student.eircode || '',
            dob: student.dob || '',
            iris_id: student.iris_id || '',
            iris_url: student.iris_url || '',
        });
        setGlobalAddStudentOpen(true);
    }, []);

    // Dialogs (lazy chunks) mount on open, stay mounted across exit animation, then unmount cleanly
    const approvalsMount = useDialogMount(approvalsModalOpen);
    const paletteMount = useDialogMount(commandPaletteOpen);
    const shortcutsMount = useDialogMount(shortcutsModalOpen);
    const quickTodoMount = useDialogMount(quickTodoOpen);
    const addStudentMount = useDialogMount(globalAddStudentOpen);
    const enrollMount = useDialogMount(globalEnrollModalOpen);
    const viewerDrawerMount = useDialogMount(!!viewerDrawer.currentId);
    const studentDetailMount = useDialogMount(!!globalStudentDetail);
    const shownStudentDetail = useLastPresent(globalStudentDetail);
    const deleteConfirmMount = useDialogMount(!!globalDeleteStudent);
    const shownDeleteStudent = useLastPresent(globalDeleteStudent);

    const syncStudentUrl = useCallback((studentId: string | null) => {
        setSearchParams(prev => {
            const current = prev.get('student');
            if ((studentId ?? null) === current) return prev;
            const next = new URLSearchParams(prev);
            if (studentId) next.set('student', studentId);
            else next.delete('student');
            return next;
        }, { replace: !studentId });
    }, [setSearchParams]);

    const recordRecentStudent = useCallback((student: Student) => {
        const name = fullName(student) || student.email || 'Student';
        const subtitle = student.email || student.phone || undefined;
        setRecentStudents(prev => {
            const next = [{ id: student.id, name, subtitle }, ...prev.filter(s => s.id !== student.id)].slice(0, 5);
            try { localStorage.setItem(RECENT_STUDENTS_KEY, JSON.stringify(next)); } catch { /* ignore */ }
            return next;
        });
    }, []);

    const openStudentRecord = useCallback((
        student: Student,
        actions?: StudentDetailActions,
    ) => {
        setGlobalStudentDetail(student);
        setStudentDetailActions(actions ?? null);
        recordRecentStudent(student);
        syncStudentUrl(student.id);
    }, [recordRecentStudent, syncStudentUrl]);

    const closeStudentDetail = useCallback(() => {
        setGlobalStudentDetail(null);
        setStudentDetailActions(null);
        syncStudentUrl(null);
    }, [syncStudentUrl]);

    const handleOpenStudentDetail = useCallback(async (studentId: string) => {
        const known = queryClient.getQueryData<EnrollmentWithRelations[]>(ENROLLMENTS_KEY)
            ?.find(e => e.student_id === studentId && e.students)?.students;
        if (known) {
            openStudentRecord(known);
            return;
        }
        try {
            openStudentRecord(await fetchStudent(studentId));
        } catch (e) {
            console.error('Failed to load student details', e);
            toast.error('Could not open student details');
        }
    }, [queryClient, openStudentRecord]);

    const handleOpenStudentByEmail = useCallback(async (email: string) => {
        const normalized = email.trim().toLowerCase();
        if (!normalized) return;
        const known = queryClient.getQueryData<EnrollmentWithRelations[]>(ENROLLMENTS_KEY)
            ?.find(e => e.students?.email?.trim().toLowerCase() === normalized)?.students;
        if (known) {
            openStudentRecord(known);
            return;
        }
        try {
            const found = await fetchStudentByEmail(normalized);
            if (found) openStudentRecord(found);
            else toast.error('Student record not found in CRM');
        } catch (e) {
            console.error('Failed to load student details by email', e);
            toast.error('Could not open student details');
        }
    }, [queryClient, openStudentRecord]);

    // Subscribe to imperative modal commands from header, sidebar, pages, and hotkeys
    useEffect(() => {
        return subscribeAppModals(cmd => {
            switch (cmd.type) {
                case 'open-command-palette':
                    setCommandPaletteOpen(true);
                    break;
                case 'toggle-command-palette':
                    setCommandPaletteOpen(prev => !prev);
                    break;
                case 'open-shortcuts':
                    setShortcutsModalOpen(true);
                    break;
                case 'toggle-shortcuts':
                    setShortcutsModalOpen(prev => !prev);
                    break;
                case 'open-approvals':
                    setApprovalsModalOpen(true);
                    break;
                case 'open-quick-todo':
                    openQuickTodo(cmd.seed);
                    break;
                case 'open-add-student':
                    openGlobalAddStudent();
                    break;
                case 'open-enroll-modal':
                    setGlobalEnrollStudentId(cmd.studentId);
                    setGlobalEnrollModalOpen(true);
                    break;
                case 'open-student-by-id':
                    void handleOpenStudentDetail(cmd.studentId);
                    break;
                case 'open-student-by-email':
                    void handleOpenStudentByEmail(cmd.email);
                    break;
                case 'open-student-record':
                    openStudentRecord(cmd.student, cmd.actions);
                    break;
            }
        });
    }, [openQuickTodo, openGlobalAddStudent, handleOpenStudentDetail, handleOpenStudentByEmail, openStudentRecord]);

    // Realtime confirmation & to-do notification subscribers
    useConfirmationNotifier({
        onNavigate: navigate,
        onOpenStudentDetail: handleOpenStudentDetail,
    });
    useTodoRealtimeNotifier(isAdmin, todoId => {
        navigate('todos', { todoId });
    });

    // Sync admin ?student=<id> URL deep-links (direct links, browser Back/Forward)
    const adminUrlStudentId = !isViewer ? searchParams.get('student') : null;
    const globalStudentIdRef = useRef<string | null>(null);
    useEffect(() => {
        globalStudentIdRef.current = globalStudentDetail?.id ?? null;
    }, [globalStudentDetail?.id]);

    useEffect(() => {
        if (isViewer) return;
        if (!adminUrlStudentId) {
            if (globalStudentIdRef.current) {
                setGlobalStudentDetail(null);
                setStudentDetailActions(null);
            }
            return;
        }
        if (globalStudentIdRef.current === adminUrlStudentId) return;
        let cancelled = false;
        const known = queryClient.getQueryData<EnrollmentWithRelations[]>(ENROLLMENTS_KEY)
            ?.find(e => e.student_id === adminUrlStudentId && e.students)?.students;
        if (known) {
            setGlobalStudentDetail(known);
            setStudentDetailActions(null);
            return;
        }
        fetchStudent(adminUrlStudentId)
            .then(found => {
                if (!cancelled) {
                    setGlobalStudentDetail(found);
                    setStudentDetailActions(null);
                }
            })
            .catch(() => {
                if (!cancelled) {
                    toast.error('Student record not found');
                    syncStudentUrl(null);
                }
            });
        return () => { cancelled = true; };
    }, [adminUrlStudentId, isViewer, queryClient, syncStudentUrl]);

    useGlobalHotkeys(true, {
        tabKeys: [...tabKeys],
        canAddStudent: !isViewer,
        navigate,
        toggleCommandPalette: () => setCommandPaletteOpen(prev => !prev),
        toggleShortcuts: () => setShortcutsModalOpen(prev => !prev),
        openAddStudent: openGlobalAddStudent,
        openAddEnrollment: () => setGlobalEnrollModalOpen(true),
        openQuickTodo: () => openQuickTodo(),
        openApprovals: () => setApprovalsModalOpen(true),
        toggleDarkMode,
        toggleDensity,
    });

    const handleSaveGlobalStudent = async (formData: StudentPayload): Promise<Student | null> => {
        const { id, ...fields } = formData;
        if (id) {
            const saved = await updateStudent(id, fields);
            const normalizedFields = {
                id,
                first_name: fields.first_name,
                last_name: fields.last_name,
                email: fields.email ?? '',
                phone: fields.phone ?? '',
                address: fields.address ?? null,
                eircode: fields.eircode ?? null,
                dob: fields.dob ?? null,
            };
            const fallback: Student = {
                ...(globalStudentDetail ?? {
                    created_at: new Date().toISOString(),
                }),
                ...normalizedFields,
            };
            const updated = applyStudentChange(queryClient, saved ?? normalizedFields)
                ?? saved
                ?? fallback;
            if (globalStudentDetail?.id === id) {
                setGlobalStudentDetail(updated);
            }
            queryClient.invalidateQueries({ queryKey: ['students'] });
            toast.success(`Saved changes to ${fullName(formData)}`);
            setGlobalAddStudentOpen(false);
            setGlobalEditStudent(null);
            return updated;
        }
        const created = await createStudent(formData);
        queryClient.invalidateQueries({ queryKey: ['students'] });
        queryClient.invalidateQueries({ queryKey: ['dashboard_stats'] });
        toast.success(`${fullName(formData)} added`);
        setGlobalAddStudentOpen(false);
        return created;
    };

    const handleConfirmGlobalDeleteStudent = async () => {
        if (!globalDeleteStudent) return;
        const target = globalDeleteStudent;
        setGlobalDeleteStudent(null);
        try {
            await deleteStudent(target.id);
        } catch (err) {
            console.error('Failed to delete student:', err);
            toast.error(`Could not delete ${fullName(target)}. Please try again.`);
            return;
        }
        removeCachedEnrollments(queryClient, e => e.student_id === target.id);
        queryClient.invalidateQueries({ queryKey: ['students'] });
        queryClient.invalidateQueries({ queryKey: ['dashboard_stats'] });
        queryClient.invalidateQueries({ queryKey: ['course_enrollment_counts'] });
        queryClient.invalidateQueries({ queryKey: ['outcomes_graduates'] });
        if (globalStudentDetail?.id === target.id) {
            closeStudentDetail();
        }
        toast.success(`Deleted ${fullName(target)}`);
    };

    const enrollNewStudent = (student: Student) => {
        setGlobalEnrollStudentId(student.id);
        setGlobalEnrollModalOpen(true);
    };

    return (
        <>
            {/* Admin Approvals Modal */}
            {approvalsMount.mounted && (
                <Suspense fallback={null}>
                    <PendingApprovalsModal
                        key={approvalsMount.key}
                        open={approvalsModalOpen}
                        onClose={() => setApprovalsModalOpen(false)}
                        onOpenStudentDetail={studentId => {
                            setApprovalsModalOpen(false);
                            void handleOpenStudentDetail(studentId);
                        }}
                        onNavigate={navigate}
                    />
                </Suspense>
            )}

            <BulkEmailModalHost />
            <GlobalToaster />

            {/* Global Command Palette */}
            {paletteMount.mounted && (
                <Suspense fallback={null}>
                    <CommandPalette
                        key={paletteMount.key}
                        open={commandPaletteOpen}
                        onClose={() => setCommandPaletteOpen(false)}
                        onNavigate={navigate}
                        onOpenStudentDetail={student => {
                            if (isViewer) {
                                viewerDrawer.open(student.id);
                            } else {
                                openStudentRecord(student);
                            }
                        }}
                        onOpenStudentById={studentId => {
                            if (isViewer) {
                                viewerDrawer.open(studentId);
                            } else {
                                void handleOpenStudentDetail(studentId);
                            }
                        }}
                        onOpenAddStudent={openGlobalAddStudent}
                        onOpenAddEnrollment={() => setGlobalEnrollModalOpen(true)}
                        onOpenQuickTodo={() => openQuickTodo()}
                        onOpenApprovals={() => setApprovalsModalOpen(true)}
                        onOpenShortcuts={() => setShortcutsModalOpen(true)}
                        recentStudents={isViewer ? [] : recentStudents}
                        darkMode={darkMode}
                        toggleDarkMode={toggleDarkMode}
                        density={density}
                        toggleDensity={toggleDensity}
                        isViewer={isViewer}
                        pendingApprovalsCount={paletteApprovalsCount}
                    />
                </Suspense>
            )}

            {/* Global Quick To-Do Modal */}
            {!isViewer && quickTodoMount.mounted && (
                <Suspense fallback={null}>
                    <QuickTodoModal
                        key={quickTodoMount.key}
                        open={quickTodoOpen}
                        seed={quickTodoSeed}
                        onClose={() => setQuickTodoOpen(false)}
                        onNavigate={navigate}
                    />
                </Suspense>
            )}

            {/* Global Keyboard Shortcuts Modal */}
            {shortcutsMount.mounted && (
                <Suspense fallback={null}>
                    <KeyboardShortcutsModal
                        key={shortcutsMount.key}
                        open={shortcutsModalOpen}
                        onClose={() => setShortcutsModalOpen(false)}
                        isViewer={isViewer}
                    />
                </Suspense>
            )}

            {/* Global Add / Edit Student Modal */}
            {addStudentMount.mounted && (
                <Suspense fallback={null}>
                    <StudentModal
                        key={addStudentMount.key}
                        open={globalAddStudentOpen}
                        student={globalEditStudent}
                        onSave={handleSaveGlobalStudent}
                        onSaveAndEnroll={globalEditStudent ? undefined : enrollNewStudent}
                        onOpenExisting={studentId => {
                            setGlobalAddStudentOpen(false);
                            setGlobalEditStudent(null);
                            void handleOpenStudentDetail(studentId);
                        }}
                        onClose={() => {
                            setGlobalAddStudentOpen(false);
                            setGlobalEditStudent(null);
                        }}
                    />
                </Suspense>
            )}

            {/* Global New Enrollment Modal */}
            {enrollMount.mounted && (
                <Suspense fallback={null}>
                    <EnrollmentModal
                        key={enrollMount.key}
                        open={globalEnrollModalOpen}
                        onSave={() => {
                            queryClient.invalidateQueries({ queryKey: ['courses'] });
                            toast.success('Enrollment created');
                        }}
                        preselectedStudentId={globalEnrollStudentId}
                        onClose={() => {
                            setGlobalEnrollModalOpen(false);
                            setGlobalEnrollStudentId(undefined);
                        }}
                    />
                </Suspense>
            )}

            {/* Viewer Student Detail Drawer */}
            {isViewer && viewerDrawerMount.mounted && (() => {
                const idx = viewerDrawer.currentId ? viewerListIds.indexOf(viewerDrawer.currentId) : -1;
                const prevId = idx > 0 ? viewerListIds[idx - 1] : undefined;
                const nextId = idx >= 0 && idx < viewerListIds.length - 1 ? viewerListIds[idx + 1] : undefined;
                return (
                    <Suspense fallback={null}>
                        <StudentDetailDrawer
                            key={viewerDrawerMount.key}
                            studentId={viewerDrawer.currentId}
                            onClose={viewerDrawer.close}
                            onPrev={prevId ? () => viewerDrawer.open(prevId) : undefined}
                            onNext={nextId ? () => viewerDrawer.open(nextId) : undefined}
                            position={idx >= 0 ? { index: idx, total: viewerListIds.length } : undefined}
                            onOpenCourse={(courseId: string, opts?: { date?: string | null; status?: string | null }) => {
                                const params = new URLSearchParams();
                                if (opts?.status && ['confirmed', 'invited', 'requested', 'completed'].includes(opts.status)) {
                                    params.set('status', opts.status);
                                }
                                if (opts?.date) params.set('date', opts.date);
                                const qs = params.toString();
                                navigateFn(qs ? `/courses/${courseId}?${qs}` : `/courses/${courseId}`);
                            }}
                        />
                    </Suspense>
                );
            })()}

            {/* Global Student Detail Modal (unmounts cleanly after closing) */}
            {!isViewer && studentDetailMount.mounted && shownStudentDetail && (() => {
                const navList = studentDetailActions?.studentList;
                const navIdx = navList ? navList.findIndex(s => s.id === shownStudentDetail.id) : -1;
                const prevStudent = navList && navIdx > 0 ? navList[navIdx - 1] : undefined;
                const nextStudent = navList && navIdx >= 0 && navIdx < navList.length - 1 ? navList[navIdx + 1] : undefined;
                return (
                    <Suspense fallback={null}>
                        <StudentDetail
                            key={studentDetailMount.key}
                            open={!!globalStudentDetail}
                            student={shownStudentDetail}
                            onClose={closeStudentDetail}
                            onEdit={studentDetailActions?.onEdit ?? openGlobalEditStudent}
                            onDelete={() => {
                                const target = shownStudentDetail;
                                if (studentDetailActions?.onDelete) {
                                    closeStudentDetail();
                                    studentDetailActions.onDelete(target);
                                } else {
                                    setGlobalDeleteStudent(target);
                                }
                            }}
                            onNavigate={navigate}
                            onStudentUpdated={setGlobalStudentDetail}
                            onQuickTodo={seed => openQuickTodo(seed)}
                            onPrev={prevStudent ? () => openStudentRecord(prevStudent, studentDetailActions ?? undefined) : undefined}
                            onNext={nextStudent ? () => openStudentRecord(nextStudent, studentDetailActions ?? undefined) : undefined}
                            navLabel={navList && navIdx >= 0 ? `${navIdx + 1} / ${navList.length}` : undefined}
                            onEnroll={() => {
                                setGlobalEnrollStudentId(shownStudentDetail.id);
                                setGlobalEnrollModalOpen(true);
                            }}
                        />
                    </Suspense>
                );
            })()}

            {/* Conditional Delete Confirmation Dialog */}
            {deleteConfirmMount.mounted && shownDeleteStudent && (
                <ConfirmDialog
                    key={deleteConfirmMount.key}
                    open={!!globalDeleteStudent}
                    title={`Delete ${fullName(shownDeleteStudent) || 'student'}?`}
                    message={deleteStudentMessage(
                        shownDeleteStudent,
                        queryClient.getQueryData<EnrollmentRow[]>(ENROLLMENTS_KEY)?.filter(e => e.student_id === shownDeleteStudent.id),
                    )}
                    confirmLabel="Delete student"
                    onConfirm={handleConfirmGlobalDeleteStudent}
                    onCancel={() => setGlobalDeleteStudent(null)}
                />
            )}
        </>
    );
});

export default GlobalModalsHost;
