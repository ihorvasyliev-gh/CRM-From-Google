import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';
import { Student, Course, getAvatarGradient, type ViewerStudentDirectoryItem } from '../lib/types';
import { fetchCourses } from '../lib/queries';
import { useDebounce } from '../hooks/useDebounce';
import { useViewerCourses } from './Viewer/useViewerData';
import { matchesSearch, buildStudentSearchFilters } from '../lib/searchUtils';
import DialogLayer from './ui/DialogLayer';
import {
    Search, LayoutDashboard, Users, BookOpen, GraduationCap,
    Briefcase, FileText, FileInput, PieChart, Settings as SettingsIcon,
    Moon, Sun, Rows3, CheckCircle, CheckSquare, UserPlus, HelpCircle,
    X, CornerDownLeft, Sparkles, Loader2, Receipt,
    SlidersHorizontal, Mail, Award, GitMerge, MailX, ShieldCheck,
    FileArchive, FolderOpen, Braces, History, Building2, ArrowRight, Plus, Activity
} from 'lucide-react';
import type { NavigateFn } from '../lib/navigation';
import { kbdLabel } from '../lib/platform';
import { formatDisplayDate } from '../lib/dateUtils';
import { useAdminTodos } from '../hooks/useTodos';
import { useChequeSuppliersSummary, type ChequeSupplierSummary } from '../hooks/useChequeRequisitions';

/** A row of the viewer students directory, as the palette's Student. */
const directoryStudent = (s: ViewerStudentDirectoryItem): Student => ({
    id: s.student_id,
    first_name: s.first_name,
    last_name: s.last_name,
    email: s.email,
    phone: s.phone ?? '',
    address: s.address,
    eircode: s.eircode,
    dob: s.dob,
    created_at: s.created_at,
});

const NO_COURSES: Pick<Course, 'id' | 'name' | 'archived_at'>[] = [];
const NO_STUDENTS: Student[] = [];
const NO_SUPPLIERS: ChequeSupplierSummary[] = [];

/** Students for the palette: the newest ones, or the matches for `search` (viewers go through their RPC). */
async function fetchPaletteStudents(isViewer: boolean, search: string): Promise<Student[]> {
    if (isViewer) {
        const { data, error } = await supabase.rpc('get_viewer_students_directory', search ? { p_search: search, p_limit: 20 } : { p_limit: 30 });
        if (error) throw error;
        return ((data || []) as ViewerStudentDirectoryItem[]).map(directoryStudent);
    }
    if (!search) {
        const { data, error } = await supabase.from('students').select('*').order('created_at', { ascending: false }).limit(30);
        if (error) throw error;
        return (data || []) as Student[];
    }
    let q = supabase.from('students').select('*').limit(20);
    buildStudentSearchFilters(search).forEach(filter => {
        q = q.or(filter);
    });
    const { data, error } = await q;
    if (error) throw error;
    return (data || []) as Student[];
}

export interface CommandPaletteProps {
    open: boolean;
    onClose: () => void;
    onNavigate: NavigateFn;
    onOpenStudentDetail?: (student: Student) => void;
    onOpenStudentById?: (studentId: string) => void;
    onOpenAddStudent?: () => void;
    onOpenAddEnrollment?: () => void;
    onOpenQuickTodo?: () => void;
    onOpenApprovals?: () => void;
    onOpenShortcuts?: () => void;
    recentStudents?: Array<{ id: string; name: string; subtitle?: string }>;
    darkMode: boolean;
    toggleDarkMode: () => void;
    density: 'comfortable' | 'compact';
    toggleDensity: () => void;
    isViewer?: boolean;
    pendingApprovalsCount?: number;
}

interface PaletteItem {
    id: string;
    title: string;
    subtitle?: string;
    category: 'Recent' | 'Navigation' | 'Actions' | 'To-Do' | 'Courses' | 'Suppliers' | 'Students';
    icon: React.ReactNode;
    badge?: string;
    shortcut?: string;
    onSelect: () => void;
}

export default function CommandPalette({
    open,
    onClose,
    onNavigate,
    onOpenStudentDetail,
    onOpenStudentById,
    onOpenAddStudent,
    onOpenAddEnrollment,
    onOpenQuickTodo,
    onOpenApprovals,
    onOpenShortcuts,
    recentStudents = [],
    darkMode,
    toggleDarkMode,
    density,
    toggleDensity,
    isViewer = false,
    pendingApprovalsCount = 0,
}: CommandPaletteProps) {
    const [query, setQuery] = useState('');
    const [selectedIndex, setSelectedIndex] = useState(0);
    const inputRef = useRef<HTMLInputElement>(null);
    const listRef = useRef<HTMLDivElement>(null);


    // Reset query & focus input on open
    useEffect(() => {
        if (open) {
            setQuery('');
            setSelectedIndex(0);
            setTimeout(() => inputRef.current?.focus(), 50);
        }
    }, [open]);

    // Courses come from the same caches as the courses pages (admins and viewers see different lists)
    const adminCourses = useQuery({ queryKey: ['courses'], queryFn: fetchCourses, enabled: open && !isViewer });
    const viewerCourses = useViewerCourses(open && isViewer);
    const courses = (isViewer ? viewerCourses.data : adminCourses.data) ?? NO_COURSES;

    // Recent students until two characters are typed, then a server-side search
    const debouncedQuery = useDebounce(query.trim(), 200);
    const studentSearch = debouncedQuery.length >= 2 ? debouncedQuery : '';
    const studentsQuery = useQuery({
        queryKey: ['palette_students', isViewer ? 'viewer' : 'admin', studentSearch],
        queryFn: () => fetchPaletteStudents(isViewer, studentSearch),
        enabled: open,
        staleTime: 30_000,
        placeholderData: keepPreviousData,
    });
    const students = studentsQuery.data ?? NO_STUDENTS;
    const todosQuery = useAdminTodos(open && !isViewer && debouncedQuery.length >= 2);
    const activeTodos = useMemo(() => (todosQuery.data?.rows ?? []).filter(t => t.status !== 'done'), [todosQuery.data?.rows]);
    const chequeSuppliersQuery = useChequeSuppliersSummary(open && !isViewer && debouncedQuery.length >= 2);
    const chequeSuppliers = chequeSuppliersQuery.data ?? NO_SUPPLIERS;
    const loadingData = (isViewer ? viewerCourses.isLoading : adminCourses.isLoading) || studentsQuery.isLoading;

    // Construct searchable items
    const items: PaletteItem[] = useMemo(() => {
        const q = query.trim().toLowerCase();
        const result: PaletteItem[] = [];

        // 0. Recent students (shown when query is empty)
        if (!q && recentStudents.length > 0) {
            recentStudents.slice(0, 5).forEach(rs => {
                result.push({
                    id: `recent-${rs.id}`,
                    title: rs.name,
                    subtitle: rs.subtitle || 'Recently viewed student',
                    category: 'Recent',
                    icon: (
                        <span className={`w-5 h-5 rounded-full bg-linear-to-br ${getAvatarGradient(rs.id)} flex items-center justify-center text-[10px] text-white font-bold`}>
                            {(rs.name[0] || 'S').toUpperCase()}
                        </span>
                    ),
                    onSelect: () => {
                        onClose();
                        if (onOpenStudentById) onOpenStudentById(rs.id);
                        else onNavigate('students');
                    },
                });
            });
        }

        // 1. Navigation
        if (!isViewer) {
            const navs = [
                { id: 'nav-dash', title: 'Dashboard', subtitle: 'What needs doing today', tab: 'dashboard', icon: <LayoutDashboard size={17} />, shortcut: '1' },
                { id: 'nav-stud', title: 'Students', subtitle: 'Manage student records', tab: 'students', icon: <Users size={17} />, shortcut: '2' },
                { id: 'nav-cour', title: 'Courses', subtitle: 'Course catalog & statistics', tab: 'courses', icon: <BookOpen size={17} />, shortcut: '3' },
                { id: 'nav-enro', title: 'Enrollments', subtitle: 'Board of requests, invitations and course dates', tab: 'enrollments', icon: <GraduationCap size={17} />, shortcut: '4' },
                { id: 'nav-outc', title: 'Outcomes', subtitle: 'Graduate employment tracking', tab: 'outcomes', icon: <Briefcase size={17} />, shortcut: '5' },
                { id: 'nav-docs', title: 'Documents', subtitle: 'Letters, attendance sheets and labels from templates', tab: 'documents', icon: <FileText size={17} />, shortcut: '6' },
                { id: 'nav-anal', title: 'Analytics', subtitle: 'Figures for a period and the PDF report', tab: 'analytics', icon: <PieChart size={17} />, shortcut: '7' },
                { id: 'nav-sett', title: 'Settings', subtitle: 'Preferences, email studio, certificates, data hygiene & users', tab: 'settings', icon: <SettingsIcon size={17} />, shortcut: '8' },
                { id: 'nav-pdff', title: 'PDF Forms', subtitle: 'Fill PDF and Word forms from a spreadsheet', tab: 'pdf-forms', icon: <FileInput size={17} />, shortcut: '9' },
                { id: 'nav-cheq', title: 'Cheque Requisitions', subtitle: 'SICAP cheque requisitions from supplier invoices', tab: 'cheque-reqs', icon: <Receipt size={17} />, shortcut: '0' },
                { id: 'nav-todo', title: 'Team To-Do', subtitle: 'Shared admin tasks, bookings and notes', tab: 'todos', icon: <CheckSquare size={17} /> },
            ];

            navs.forEach(nav => {
                if (!q || nav.title.toLowerCase().includes(q) || nav.subtitle.toLowerCase().includes(q) || nav.tab.includes(q)) {
                    result.push({
                        id: nav.id,
                        title: nav.title,
                        subtitle: nav.subtitle,
                        category: 'Navigation',
                        icon: nav.icon,
                        shortcut: nav.shortcut,
                        onSelect: () => {
                            onNavigate(nav.tab);
                            onClose();
                        },
                    });
                }
            });

            if (q.length > 0) {
                const settingsJumps = [
                    {
                        id: 'nav-sett-general',
                        title: 'Settings → General & Appearance',
                        subtitle: 'Profile, theme, density and browser notifications',
                        tab: 'settings?tab=general',
                        icon: <SlidersHorizontal size={17} />,
                        keywords: ['appearance', 'theme', 'density', 'notifications', 'push', 'staff name', 'profile', 'general', 'settings'],
                    },
                    {
                        id: 'nav-sett-emails',
                        title: 'Settings → Email Studio',
                        subtitle: 'Templates, subjects, logos and email text style',
                        tab: 'settings?tab=emails',
                        icon: <Mail size={17} />,
                        keywords: ['email', 'template', 'invitation', 'reminder', 'survey', 'logo', 'font', 'style', 'settings'],
                    },
                    {
                        id: 'nav-sett-certificates',
                        title: 'Settings → Certificates',
                        subtitle: 'Word templates for the public Certificates page',
                        tab: 'settings?tab=certificates',
                        icon: <Award size={17} />,
                        keywords: ['certificate', 'docx', 'public', 'templates', 'settings'],
                    },
                    {
                        id: 'nav-sett-duplicates',
                        title: 'Settings → Duplicate Profiles',
                        subtitle: 'Scan and merge duplicate student profiles',
                        tab: 'settings?tab=data&sub=duplicates',
                        icon: <GitMerge size={17} />,
                        keywords: ['duplicate', 'merge', 'hygiene', 'data', 'cleanup', 'settings'],
                    },
                    {
                        id: 'nav-sett-unsubscribed',
                        title: 'Settings → Unsubscribed Emails',
                        subtitle: 'Manage email opt-outs and resubscriptions',
                        tab: 'settings?tab=data&sub=unsubscribed',
                        icon: <MailX size={17} />,
                        keywords: ['unsubscribed', 'opt out', 'opt-out', 'mailing', 'hygiene', 'data', 'settings'],
                    },
                    {
                        id: 'nav-sett-activity',
                        title: 'Settings → Activity Log',
                        subtitle: 'Immutable audit trail of deletions, merges, role changes and opt-outs',
                        tab: 'settings?tab=data&sub=activity',
                        icon: <History size={17} />,
                        keywords: ['activity', 'audit', 'log', 'history', 'hygiene', 'data', 'settings'],
                    },
                    {
                        id: 'nav-sett-users',
                        title: 'Settings → Users & Roles',
                        subtitle: 'Manage admin, viewer, outreach and forms access',
                        tab: 'settings?tab=users',
                        icon: <ShieldCheck size={17} />,
                        keywords: ['users', 'roles', 'admin', 'viewer', 'outreach', 'forms', 'access', 'permissions', 'settings'],
                    },
                    {
                        id: 'nav-sett-sync',
                        title: 'Settings → Sync Health',
                        subtitle: 'Google Form sync runs and errors',
                        tab: 'settings?tab=data&sub=sync',
                        icon: <Activity size={17} />,
                        keywords: ['sync', 'health', 'google', 'form', 'apps script', 'errors', 'data', 'settings'],
                    },
                    {
                        id: 'nav-outc-lists',
                        title: 'Outcomes → External Lists',
                        subtitle: 'People from IRIS lists such as Action 11',
                        tab: 'outcomes?view=lists',
                        icon: <Briefcase size={17} />,
                        keywords: ['external', 'lists', 'action 11', 'iris', 'outreach', 'survey', 'calls', 'outcomes'],
                    },
                    {
                        id: 'nav-cheq-history',
                        title: 'Cheque Requisitions → History',
                        subtitle: 'Saved requisitions: status, search and export',
                        tab: 'cheque-reqs?tab=history',
                        icon: <Receipt size={17} />,
                        keywords: ['cheque', 'history', 'paid', 'ready', 'draft', 'invoice', 'requisitions'],
                    },
                    {
                        id: 'nav-cheq-suppliers',
                        title: 'Cheque Requisitions → Suppliers & €5k',
                        subtitle: 'Yearly spend per supplier against the €5,000 limit',
                        tab: 'cheque-reqs?tab=suppliers',
                        icon: <Building2 size={17} />,
                        keywords: ['cheque', 'suppliers', 'limit', '5000', '5k', 'quotes', 'requisitions'],
                    },
                    {
                        id: 'nav-docs-generate',
                        title: 'Documents → Generate Studio',
                        subtitle: 'Generate personalised documents, live .docx preview and ZIP archive',
                        tab: 'documents?tab=generate',
                        icon: <FileArchive size={17} />,
                        keywords: ['documents', 'generate', 'zip', 'docx', 'preview', 'attendance', 'labels', 'sicap', 'studio'],
                    },
                    {
                        id: 'nav-docs-templates',
                        title: 'Documents → Templates & Presets',
                        subtitle: 'Word templates, attendance sheet, labels, SICAP form and course presets',
                        tab: 'documents?tab=templates',
                        icon: <FolderOpen size={17} />,
                        keywords: ['templates', 'word', 'docx', 'preset', 'sicap', 'attendance', 'labels', 'documents'],
                    },
                    {
                        id: 'nav-docs-variables',
                        title: 'Documents → Variables & Excel',
                        subtitle: 'Custom text/date variables, Participants.xlsx columns and placeholder tags',
                        tab: 'documents?tab=variables',
                        icon: <Braces size={17} />,
                        keywords: ['variables', 'placeholders', 'excel', 'columns', 'participants', 'date', 'documents', 'tags'],
                    },
                ];

                const terms = q.split(/\s+/).filter(Boolean);
                settingsJumps.forEach(item => {
                    const searchable = `${item.title} ${item.subtitle} ${item.keywords.join(' ')}`.toLowerCase();
                    if (terms.every(term => searchable.includes(term))) {
                        result.push({
                            id: item.id,
                            title: item.title,
                            subtitle: item.subtitle,
                            category: 'Navigation',
                            icon: item.icon,
                            onSelect: () => {
                                onNavigate(item.tab);
                                onClose();
                            },
                        });
                    }
                });
            }
        } else {
            const viewerNavs = [
                { id: 'nav-home', title: 'Home', subtitle: 'Upcoming sessions & what needs attention', tab: 'home', icon: <LayoutDashboard size={17} />, shortcut: '1' },
                { id: 'nav-students', title: 'Students', subtitle: 'Search and browse student history & contacts', tab: 'students', icon: <Users size={17} />, shortcut: '2' },
                { id: 'nav-courses', title: 'Courses', subtitle: 'Course rosters, dates & completion requests', tab: 'courses', icon: <BookOpen size={17} />, shortcut: '3' },
                { id: 'nav-external-lists', title: 'External Lists', subtitle: 'Outreach contacts & employment surveys', tab: 'external-lists', icon: <Briefcase size={17} />, shortcut: '4' },
                { id: 'nav-pdf-forms', title: 'PDF Forms', subtitle: 'Fill PDF and Word forms from a spreadsheet', tab: 'pdf-forms', icon: <FileInput size={17} />, shortcut: '5' },
            ];
            viewerNavs.forEach(nav => {
                if (!q || nav.title.toLowerCase().includes(q) || nav.subtitle.toLowerCase().includes(q)) {
                    result.push({
                        id: nav.id,
                        title: nav.title,
                        subtitle: nav.subtitle,
                        category: 'Navigation',
                        icon: nav.icon,
                        shortcut: nav.shortcut,
                        onSelect: () => {
                            onNavigate(nav.tab);
                            onClose();
                        },
                    });
                }
            });
        }

        // 2. Actions
        const actions: Array<{ id: string; title: string; subtitle?: string; icon: React.ReactNode; badge?: string; shortcut?: string; onSelect: () => void }> = [
            {
                id: 'act-theme',
                title: darkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode',
                subtitle: `Current: ${darkMode ? 'Dark' : 'Light'} theme`,
                icon: darkMode ? <Sun size={17} className="text-amber-400" /> : <Moon size={17} className="text-brand-500" />,
                onSelect: () => {
                    toggleDarkMode();
                    onClose();
                },
            },
            {
                id: 'act-density',
                title: density === 'comfortable' ? 'Switch to Compact View' : 'Switch to Comfortable View',
                subtitle: `Current: ${density} layout`,
                icon: <Rows3 size={17} className="text-brand-500" />,
                onSelect: () => {
                    toggleDensity();
                    onClose();
                },
            },
        ];

        if (!isViewer) {
            actions.unshift({
                id: 'act-add-todo',
                title: 'New Team To-Do',
                subtitle: 'Add a shared admin task, booking or note',
                icon: <CheckSquare size={17} className="text-brand-500" />,
                shortcut: 'T',
                onSelect: () => {
                    onClose();
                    if (onOpenQuickTodo) onOpenQuickTodo();
                    else onNavigate('todos', { newTodo: true });
                },
            });
        }

        if (!isViewer && onOpenAddEnrollment) {
            actions.unshift({
                id: 'act-add-enrollment',
                title: 'Add enrollment',
                subtitle: 'Enroll an existing student into a course',
                icon: <Plus size={17} className="text-brand-500" />,
                shortcut: 'E',
                onSelect: () => {
                    onClose();
                    onOpenAddEnrollment();
                },
            });
        }

        if (!isViewer && onOpenAddStudent) {
            actions.unshift({
                id: 'act-add-student',
                title: 'Add New Student',
                subtitle: 'Register a new participant record',
                icon: <UserPlus size={17} className="text-emerald-500" />,
                shortcut: 'N',
                onSelect: () => {
                    onClose();
                    onOpenAddStudent();
                },
            });
        }

        if (!isViewer && onOpenApprovals) {
            actions.push({
                id: 'act-approvals',
                title: 'Pending Approvals',
                subtitle: `${pendingApprovalsCount} pending course completion requests`,
                icon: <CheckCircle size={17} className="text-brand-500" />,
                badge: pendingApprovalsCount > 0 ? `${pendingApprovalsCount} new` : undefined,
                shortcut: 'A',
                onSelect: () => {
                    onClose();
                    onOpenApprovals();
                },
            });
        }

        if (onOpenShortcuts) {
            actions.push({
                id: 'act-shortcuts',
                title: 'Keyboard Shortcuts',
                subtitle: 'View all keyboard shortcuts and helpers',
                icon: <HelpCircle size={17} className="text-muted" />,
                shortcut: '?',
                onSelect: () => {
                    onClose();
                    onOpenShortcuts();
                },
            });
        }

        actions.forEach(act => {
            if (!q || act.title.toLowerCase().includes(q) || (act.subtitle && act.subtitle.toLowerCase().includes(q))) {
                result.push({
                    id: act.id,
                    title: act.title,
                    subtitle: act.subtitle,
                    category: 'Actions',
                    icon: act.icon,
                    badge: act.badge,
                    shortcut: act.shortcut,
                    onSelect: act.onSelect,
                });
            }
        });

        // 3. Team To-Do (when searching)
        if (!isViewer && q.length >= 2) {
            const matchedTodos = activeTodos.filter(t =>
                t.title.toLowerCase().includes(q) ||
                t.description.toLowerCase().includes(q) ||
                (t.courses?.name && t.courses.name.toLowerCase().includes(q))
            );
            matchedTodos.slice(0, 5).forEach(t => {
                result.push({
                    id: `todo-${t.id}`,
                    title: t.title,
                    subtitle: [t.courses?.name, t.due_date ? `Due ${formatDisplayDate(t.due_date)}` : null].filter(Boolean).join(' · ') || 'Open team task',
                    category: 'To-Do',
                    icon: <CheckSquare size={17} className="text-brand-500" />,
                    badge: t.priority === 'urgent' ? 'Urgent' : undefined,
                    onSelect: () => {
                        onNavigate('todos', { todoId: t.id });
                        onClose();
                    },
                });
            });
        }

        // 4. Courses (hide archived unless explicitly searching; badge archived matches)
        const filteredCourses = courses.filter(c => {
            const archived = Boolean((c as { archived_at?: string | null }).archived_at);
            if (!q) return !archived;
            return c.name.toLowerCase().includes(q);
        });
        filteredCourses.slice(0, 5).forEach(c => {
            const archived = Boolean((c as { archived_at?: string | null }).archived_at);
            result.push({
                id: `course-${c.id}`,
                title: c.name,
                subtitle: isViewer ? 'Course roster & attendees' : 'Course catalog & board',
                category: 'Courses',
                icon: <BookOpen size={17} className="text-brand-400" />,
                badge: archived ? 'Archived' : undefined,
                onSelect: () => {
                    if (isViewer) {
                        onNavigate(`courses/${c.id}`);
                    } else {
                        onNavigate('enrollments', { courseId: c.id });
                    }
                    onClose();
                },
            });
        });

        // 5. Cheque Suppliers (when searching)
        if (!isViewer && q.length >= 2 && chequeSuppliers.length > 0) {
            const matchedSuppliers = chequeSuppliers.filter(s =>
                [s.name, s.vat, s.email, s.phone].join(' ').toLowerCase().includes(q)
            );
            matchedSuppliers.slice(0, 4).forEach(s => {
                result.push({
                    id: `supplier-${s.key}`,
                    title: s.name,
                    subtitle: `${s.count} cheque req${s.count === 1 ? '' : 's'}${s.vat ? ` · VAT ${s.vat}` : ''}`,
                    category: 'Suppliers',
                    icon: <Building2 size={17} className="text-brand-500" />,
                    onSelect: () => {
                        onNavigate('cheque-reqs?tab=history', { chequeSupplier: s.name });
                        onClose();
                    },
                });
            });
        }

        // 6. Students
        const filteredStudents = students.filter(s => {
            if (!q) return true;
            return matchesSearch({
                firstName: s.first_name,
                lastName: s.last_name,
                email: s.email,
                phone: s.phone,
                eircode: s.eircode,
                address: s.address,
                irisId: s.iris_id,
            }, q);
        });

        filteredStudents.slice(0, 8).forEach(s => {
            const fullName = `${s.first_name || ''} ${s.last_name || ''}`.trim() || 'Unnamed';
            result.push({
                id: `student-${s.id}`,
                title: fullName,
                subtitle: s.email || s.phone || (s.eircode ? `Eircode: ${s.eircode}` : 'Student record'),
                badge: s.iris_id ? `IRIS ${s.iris_id}` : undefined,
                category: 'Students',
                icon: (
                    <span className={`w-5 h-5 rounded-full bg-linear-to-br ${getAvatarGradient(s.id)} flex items-center justify-center text-[10px] text-white font-bold`}>
                        {(s.first_name?.[0] || 'S').toUpperCase()}
                    </span>
                ),
                onSelect: () => {
                    onClose();
                    if (onOpenStudentDetail) {
                        onOpenStudentDetail(s);
                    } else {
                        onNavigate('students');
                    }
                },
            });
        });

        if (q.length >= 2 && filteredStudents.length > 0) {
            result.push({
                id: 'students-view-all',
                title: `View all matches for "${query.trim()}" in Students`,
                subtitle: 'Open full Students directory with this search',
                category: 'Students',
                icon: <ArrowRight size={17} className="text-brand-500" />,
                onSelect: () => {
                    onNavigate('students', { studentSearch: query.trim() });
                    onClose();
                },
            });
        }

        return result;
    }, [query, isViewer, darkMode, density, courses, students, recentStudents, activeTodos, chequeSuppliers, pendingApprovalsCount, onNavigate, onClose, toggleDarkMode, toggleDensity, onOpenAddStudent, onOpenAddEnrollment, onOpenQuickTodo, onOpenApprovals, onOpenShortcuts, onOpenStudentDetail, onOpenStudentById]);

    // Keep selected index within bounds
    useEffect(() => {
        setSelectedIndex(0);
    }, [items.length]);

    // Handle Keyboard navigation
    const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            setSelectedIndex(prev => (prev < items.length - 1 ? prev + 1 : 0));
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setSelectedIndex(prev => (prev > 0 ? prev - 1 : items.length - 1));
        } else if (e.key === 'Enter') {
            e.preventDefault();
            if (items[selectedIndex]) {
                items[selectedIndex].onSelect();
            }
        } else if (e.key === 'Escape') {
            e.preventDefault();
            onClose();
        }
    }, [items, selectedIndex, onClose]);

    // Scroll selected item into view
    useEffect(() => {
        if (!listRef.current) return;
        const selectedElem = listRef.current.querySelector(`[data-index="${selectedIndex}"]`);
        if (selectedElem && typeof selectedElem.scrollIntoView === 'function') {
            selectedElem.scrollIntoView({ block: 'nearest' });
        }
    }, [selectedIndex]);

    // Pre-group items by category with their global index once per `items` change (independent of `selectedIndex`)
    const groupedItems = useMemo(() => {
        const categories = ['Recent', 'Navigation', 'Actions', 'To-Do', 'Courses', 'Suppliers', 'Students'] as const;
        const byCat = new Map<string, Array<{ item: PaletteItem; globalIndex: number }>>();
        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            let bucket = byCat.get(item.category);
            if (!bucket) {
                bucket = [];
                byCat.set(item.category, bucket);
            }
            bucket.push({ item, globalIndex: i });
        }
        return categories
            .map(cat => ({ cat, entries: byCat.get(cat) ?? [] }))
            .filter(group => group.entries.length > 0);
    }, [items]);

    return (
        <DialogLayer
            open={open}
            onClose={onClose}
            label="Command palette"
            onKeyDown={handleKeyDown}
            className="z-100 flex items-start justify-center pt-[10vh] px-4"
            backdropClassName="bg-black/45"
            panelClassName="w-full max-w-xl bg-surface border border-border-subtle rounded-2xl shadow-float overflow-hidden flex flex-col max-h-[75vh]"
        >
            {/* Search Input Bar */}
            <div className="flex items-center gap-3 px-4 py-3.5 border-b border-border-subtle bg-surface/50">
                <Search size={19} className="text-muted shrink-0" />
                <input
                    ref={inputRef}
                    type="text"
                    value={query}
                    onChange={e => setQuery(e.target.value)}
                    placeholder="Search students, courses, pages…"
                    className="w-full bg-transparent text-primary placeholder:text-muted/60 text-sm font-medium focus:outline-hidden focus-visible:shadow-none"
                />
                {loadingData && (
                    <Loader2 size={16} className="animate-spin text-brand-500 shrink-0" />
                )}
                {query && (
                    <button
                        onClick={() => setQuery('')}
                        className="p-1 rounded-md text-muted hover:text-primary hover:bg-surface-elevated transition-colors"
                    >
                        <X size={15} />
                    </button>
                )}
                <kbd className="hidden sm:inline-flex items-center gap-0.5 px-2 py-0.5 text-[11px] font-semibold text-muted bg-surface border border-border-subtle rounded-md">
                    ESC
                </kbd>
            </div>

            {/* List of Results */}
            <div ref={listRef} className="overflow-y-auto flex-1 p-2 space-y-3 divide-y divide-border-subtle/50">
                {items.length === 0 ? (
                    <div className="py-12 text-center text-muted">
                        <Sparkles size={28} className="mx-auto mb-2.5 opacity-40 text-brand-500" />
                        <p className="text-sm font-medium text-primary">No results found</p>
                        <p className="text-xs text-muted mt-1">Try searching by student name, email, course, or action.</p>
                    </div>
                ) : (
                    groupedItems.map(({ cat, entries }) => (
                        <div key={cat} className="pt-2 first:pt-0">
                            <div className="px-3 py-1.5 text-xs font-bold text-muted uppercase tracking-wider">
                                {cat}
                            </div>
                            <div className="space-y-0.5">
                                {entries.map(({ item, globalIndex }) => {
                                    const isSelected = globalIndex === selectedIndex;

                                    return (
                                        <button
                                            type="button"
                                            key={item.id}
                                            data-index={globalIndex}
                                            onClick={() => item.onSelect()}
                                            onMouseEnter={() => setSelectedIndex(globalIndex)}
                                            onFocus={() => setSelectedIndex(globalIndex)}
                                            className={`w-full text-left flex items-center justify-between px-3 py-2 rounded-xl text-sm cursor-pointer transition-all ${
                                                isSelected
                                                    ? 'bg-brand-500/10 text-brand-500 font-medium'
                                                    : 'hover:bg-surface/80 text-primary'
                                            }`}
                                        >
                                            <span className="flex items-center gap-3 min-w-0 pr-2">
                                                <span className={`shrink-0 ${isSelected ? 'text-brand-500' : 'text-muted'}`}>
                                                    {item.icon}
                                                </span>
                                                <span className="min-w-0 block">
                                                    <span className="text-sm font-semibold truncate flex items-center gap-2">
                                                        <span className={isSelected ? 'text-brand-500' : 'text-primary'}>
                                                            {item.title}
                                                        </span>
                                                        {item.badge && (
                                                            <span className="px-1.5 py-0.2 rounded-full text-xs font-bold bg-brand-500 text-white leading-tight">
                                                                {item.badge}
                                                            </span>
                                                        )}
                                                    </span>
                                                    {item.subtitle && (
                                                        <span className="block text-xs text-muted truncate font-normal">
                                                            {item.subtitle}
                                                        </span>
                                                    )}
                                                </span>
                                            </span>

                                            <span className="flex items-center gap-2 shrink-0">
                                                {item.shortcut && (
                                                    <kbd className="px-1.5 py-0.5 text-[10px] font-mono font-bold text-muted bg-surface border border-border-subtle rounded-md">
                                                        {item.shortcut}
                                                    </kbd>
                                                )}
                                                {isSelected && (
                                                    <CornerDownLeft size={14} className="text-brand-500" />
                                                )}
                                            </span>
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    ))
                )}
            </div>

            {/* Footer Tips */}
            <div className="px-4 py-2.5 bg-surface/60 border-t border-border-subtle flex items-center justify-between text-xs text-muted">
                <div className="flex items-center gap-3">
                    <span className="flex items-center gap-1">
                        <kbd className="px-1 py-0.5 rounded-sm bg-surface border border-border-subtle text-[10px]">↑</kbd>
                        <kbd className="px-1 py-0.5 rounded-sm bg-surface border border-border-subtle text-[10px]">↓</kbd> Navigate
                    </span>
                    <span className="flex items-center gap-1">
                        <kbd className="px-1.5 py-0.5 rounded-sm bg-surface border border-border-subtle text-[10px]">↵</kbd> Select
                    </span>
                </div>
                <div className="flex items-center gap-1">
                    <span>Quick search</span>
                    <kbd className="px-1.5 py-0.5 rounded-sm bg-surface border border-border-subtle text-[10px]">{kbdLabel('Mod', 'K')}</kbd>
                </div>
            </div>
        </DialogLayer>
    );
}
