import { Keyboard, X, Sparkles } from 'lucide-react';
import DialogLayer from './ui/DialogLayer';
import { shortcutKeys } from '../lib/platform';

interface Props {
    open: boolean;
    onClose: () => void;
    isViewer?: boolean;
}

interface ShortcutCategory {
    title: string;
    shortcuts: Array<{
        keys: string[];
        description: string;
    }>;
}

export default function KeyboardShortcutsModal({ open, onClose, isViewer = false }: Props) {
    const categories: ShortcutCategory[] = isViewer ? [
        {
            title: 'Global & Navigation',
            shortcuts: [
                { keys: shortcutKeys('Mod', 'K'), description: 'Search students & courses' },
                { keys: ['1', '–', '5'], description: 'Go to Home, Students, Courses, External Lists, PDF Forms' },
                { keys: ['/'], description: 'Focus the search bar on this page' },
                { keys: ['?'], description: 'Open this cheat sheet' },
                { keys: ['Esc'], description: 'Close a panel, clear a search or selection' },
                { keys: shortcutKeys('Mod', 'Shift', 'D'), description: 'Toggle theme (dark / light)' },
            ],
        },
        {
            title: 'Lists & Rosters',
            shortcuts: [
                { keys: ['↑', '↓'], description: 'Move between rows' },
                { keys: ['Enter'], description: 'Open the student' },
                { keys: ['Space'], description: 'Select / deselect a roster row' },
                { keys: ['Shift', 'Click'], description: 'Select a range of students' },
                { keys: ['Click', 'Email'], description: '1-click copy email or phone' },
            ],
        },
        {
            title: 'Student Panel',
            shortcuts: [
                { keys: ['↑', '↓'], description: 'Previous / next student in the list (also K / J)' },
                { keys: ['Esc'], description: 'Close the panel' },
            ],
        },
    ] : [
        {
            title: 'Global & Navigation',
            shortcuts: [
                { keys: shortcutKeys('Mod', 'K'), description: 'Open Command Palette & Omnisearch' },
                { keys: ['1', '–', '9'], description: 'Jump to CRM sections (Dashboard, Students… 9 = PDF Forms)' },
                { keys: ['/'], description: 'Focus search bar in current view' },
                { keys: ['?'], description: 'Open Keyboard Shortcuts cheat sheet' },
                { keys: ['Esc'], description: 'Close the active modal, clear a search or selection' },
            ],
        },
        {
            title: 'Quick Actions & Preferences',
            shortcuts: [
                { keys: ['N'], description: 'Add new student' },
                { keys: ['E'], description: 'Add new enrollment (on the board: for the course it is filtered to)' },
                { keys: ['T'], description: 'Quick Team To-Do (without leaving the current page)' },
                { keys: ['A'], description: 'Open Pending Approvals' },
                { keys: shortcutKeys('Mod', 'Z'), description: 'Undo the last status move on the board (while Undo toast is active)' },
                { keys: shortcutKeys('Mod', 'Shift', 'D'), description: 'Toggle Theme (Dark / Light)' },
                { keys: shortcutKeys('Mod', 'Shift', 'C'), description: 'Toggle Density (Compact / Comfortable)' },
            ],
        },
        {
            title: 'Rosters & Data Operations',
            shortcuts: [
                { keys: ['Click', 'Field'], description: '1-click copy Name, Email, Phone, Address' },
                { keys: ['BCC', 'Copy'], description: 'Copy all selected emails formatted for email client' },
                { keys: ['Drag & Drop'], description: 'Drag student card between status columns' },
                { keys: ['Shift', 'Click'], description: 'Select every card from the last one clicked to this one' },
            ],
        },
    ];

    return (
        <DialogLayer
            open={open}
            onClose={onClose}
            label="Keyboard shortcuts"
            className="z-110 flex items-center justify-center p-4"
            backdropClassName="bg-background/70 backdrop-blur-md"
            panelClassName="w-full max-w-lg bg-surface border border-border-subtle rounded-2xl shadow-float overflow-hidden flex flex-col"
        >
            {/* Header */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-border-subtle bg-surface/50">
                <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-xl bg-brand-500/10 text-brand-500 flex items-center justify-center">
                        <Keyboard size={18} />
                    </div>
                    <div>
                        <h2 className="text-base font-bold text-primary">Keyboard Shortcuts</h2>
                        <p className="text-xs text-muted">Boost productivity with quick hotkeys</p>
                    </div>
                </div>
                <button
                    onClick={onClose}
                    aria-label="Close"
                    className="p-1.5 rounded-lg text-muted hover:text-primary hover:bg-surface-elevated transition-colors"
                >
                    <X size={16} />
                </button>
            </div>

            {/* Body */}
            <div className="p-6 space-y-6 max-h-[70vh] overflow-y-auto">
                {categories.map(cat => (
                    <div key={cat.title} className="space-y-2.5">
                        <h3 className="text-xs font-bold text-muted uppercase tracking-wider">
                            {cat.title}
                        </h3>
                        <div className="space-y-1.5">
                            {cat.shortcuts.map((sc, idx) => (
                                <div
                                    key={idx}
                                    className="flex items-center justify-between p-2 rounded-xl bg-surface/40 hover:bg-surface/80 transition-colors"
                                >
                                    <span className="text-xs font-medium text-primary pr-3">
                                        {sc.description}
                                    </span>
                                    <div className="flex items-center gap-1 shrink-0">
                                        {sc.keys.map((k, kIdx) => (
                                            <kbd
                                                key={kIdx}
                                                className="px-2 py-0.5 text-xs font-mono font-bold text-primary bg-surface border border-border-subtle rounded-md shadow-2xs"
                                            >
                                                {k}
                                            </kbd>
                                        ))}
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>
                ))}
            </div>

            {/* Footer */}
            <div className="px-6 py-3 bg-surface/60 border-t border-border-subtle flex items-center justify-between text-xs text-muted">
                <span className="flex items-center gap-1.5">
                    <Sparkles size={14} className="text-brand-500" />
                    Press <kbd className="px-1.5 py-0.5 rounded-sm bg-surface border border-border-subtle text-[10px] font-bold">?</kbd> anywhere to open
                </span>
                <button
                    onClick={onClose}
                    className="px-3 py-1 bg-brand-500 hover:bg-brand-600 text-white font-medium rounded-lg text-xs transition-colors"
                >
                    Got it
                </button>
            </div>
        </DialogLayer>
    );
}
