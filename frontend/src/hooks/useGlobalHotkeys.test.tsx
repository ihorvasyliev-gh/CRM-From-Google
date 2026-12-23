import { describe, it, expect, vi } from 'vitest';
import { renderHook, fireEvent } from '@testing-library/react';
import { useGlobalHotkeys } from './useGlobalHotkeys';

function setup(enabled = true, canAddStudent = true) {
    const actions = {
        tabKeys: ['dashboard', 'students', 'courses'],
        canAddStudent,
        navigate: vi.fn(),
        toggleCommandPalette: vi.fn(),
        toggleShortcuts: vi.fn(),
        openAddStudent: vi.fn(),
        openAddEnrollment: vi.fn(),
        toggleDarkMode: vi.fn(),
        toggleDensity: vi.fn(),
    };
    const hook = renderHook(() => useGlobalHotkeys(enabled, actions));
    return { actions, ...hook };
}

describe('useGlobalHotkeys', () => {
    it('number keys open the matching tab; keys past the last tab do nothing', () => {
        const { actions } = setup();
        fireEvent.keyDown(window, { key: '2' });
        fireEvent.keyDown(window, { key: '9' });
        expect(actions.navigate).toHaveBeenCalledTimes(1);
        expect(actions.navigate).toHaveBeenCalledWith('students');
    });

    it('0 opens the tenth tab', () => {
        const actions = setup().actions;
        actions.tabKeys = Array.from({ length: 11 }, (_, i) => `tab-${i + 1}`);
        // The hook reads the latest actions object
        fireEvent.keyDown(window, { key: '0' });
        expect(actions.navigate).toHaveBeenCalledWith('tab-10');
    });

    it('ignores letter and number keys while typing, but Ctrl+K still opens the palette', () => {
        const { actions } = setup();
        const input = document.createElement('input');
        document.body.appendChild(input);
        fireEvent.keyDown(input, { key: '1' });
        fireEvent.keyDown(input, { key: 'n' });
        fireEvent.keyDown(input, { key: 'k', ctrlKey: true });
        expect(actions.navigate).not.toHaveBeenCalled();
        expect(actions.openAddStudent).not.toHaveBeenCalled();
        expect(actions.toggleCommandPalette).toHaveBeenCalledTimes(1);
        input.remove();
    });

    it('N adds a student only where that is allowed', () => {
        const admin = setup(true, true);
        fireEvent.keyDown(window, { key: 'n' });
        expect(admin.actions.openAddStudent).toHaveBeenCalledTimes(1);
        admin.unmount();

        const viewer = setup(true, false);
        fireEvent.keyDown(window, { key: 'n' });
        expect(viewer.actions.openAddStudent).not.toHaveBeenCalled();
    });

    it('E adds an enrollment: with the page\'s own button when there is one', () => {
        const { actions } = setup();
        fireEvent.keyDown(window, { key: 'e' });
        expect(actions.openAddEnrollment).toHaveBeenCalledTimes(1);

        const main = document.createElement('main');
        const button = document.createElement('button');
        button.setAttribute('data-add-enrollment', '');
        // jsdom lays nothing out: stand in for a visible button
        button.getClientRects = () => [{}] as unknown as DOMRectList;
        const onClick = vi.fn();
        button.addEventListener('click', onClick);
        main.appendChild(button);
        document.body.appendChild(main);
        fireEvent.keyDown(window, { key: 'e' });
        expect(onClick).toHaveBeenCalledTimes(1);
        expect(actions.openAddEnrollment).toHaveBeenCalledTimes(1);
        main.remove();
    });

    it('theme and density shortcuts, and nothing at all when disabled', () => {
        const { actions, unmount } = setup();
        fireEvent.keyDown(window, { key: 'D', ctrlKey: true, shiftKey: true });
        fireEvent.keyDown(window, { key: 'C', metaKey: true, shiftKey: true });
        expect(actions.toggleDarkMode).toHaveBeenCalledTimes(1);
        expect(actions.toggleDensity).toHaveBeenCalledTimes(1);
        unmount();

        const off = setup(false);
        fireEvent.keyDown(window, { key: '1' });
        fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
        expect(off.actions.navigate).not.toHaveBeenCalled();
        expect(off.actions.toggleCommandPalette).not.toHaveBeenCalled();
    });
});
