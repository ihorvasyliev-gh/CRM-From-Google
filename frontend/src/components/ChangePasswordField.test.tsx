import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import ChangePasswordField from './ChangePasswordField';
import { newPasswordProblem } from '../lib/passwordRules';
import { supabase } from '../lib/supabase';
import { showToast } from '../lib/toast';

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ user: { email: 'staff@example.org' } }),
}));

vi.mock('../lib/toast', () => ({ showToast: vi.fn() }));

vi.mock('../lib/supabase', () => ({
    supabase: {
        auth: {
            signInWithPassword: vi.fn(),
            updateUser: vi.fn(),
            signOut: vi.fn(),
        },
    },
}));

const NEW = 'lamp river blue tuesday';

function fill(current: string, next: string, repeat = next) {
    fireEvent.change(screen.getByLabelText('Current password'), { target: { value: current } });
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: next } });
    fireEvent.change(screen.getByLabelText('Repeat new password'), { target: { value: repeat } });
}

describe('newPasswordProblem', () => {
    it('asks for a long, new, matching password', () => {
        expect(newPasswordProblem('old', '', '')).toBeNull();
        expect(newPasswordProblem('old', 'short', '')).toMatch(/at least 12/);
        expect(newPasswordProblem(NEW, NEW, NEW)).toMatch(/differ/);
        expect(newPasswordProblem('old', NEW, NEW + 'x')).toMatch(/do not match/);
        expect(newPasswordProblem('old', NEW, NEW)).toBeNull();
    });
});

describe('ChangePasswordField', () => {
    beforeEach(() => {
        vi.mocked(supabase.auth.signInWithPassword).mockReset().mockResolvedValue({ data: {}, error: null } as never);
        vi.mocked(supabase.auth.updateUser).mockReset().mockResolvedValue({ data: { user: null }, error: null } as never);
        vi.mocked(supabase.auth.signOut).mockReset().mockResolvedValue({ error: null });
        vi.mocked(showToast).mockReset();
    });

    it('keeps the button off until the new password is valid', () => {
        render(<ChangePasswordField />);
        const button = screen.getByRole('button', { name: 'Change password' });
        expect(button).toBeDisabled();
        fill('old-password', 'short');
        expect(button).toBeDisabled();
        fill('old-password', NEW);
        expect(button).toBeEnabled();
    });

    it('checks the current password, saves the new one and signs out other devices', async () => {
        render(<ChangePasswordField />);
        fill('old-password', NEW);
        fireEvent.click(screen.getByRole('button', { name: 'Change password' }));

        await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.stringMatching(/Password changed/), 'success'));
        expect(supabase.auth.signInWithPassword).toHaveBeenCalledWith({ email: 'staff@example.org', password: 'old-password' });
        expect(supabase.auth.updateUser).toHaveBeenCalledWith({ password: NEW });
        expect(supabase.auth.signOut).toHaveBeenCalledWith({ scope: 'others' });
        expect(screen.getByLabelText('New password')).toHaveValue('');
    });

    it('does not change anything when the current password is wrong', async () => {
        vi.mocked(supabase.auth.signInWithPassword).mockResolvedValue({ data: {}, error: { message: 'Invalid login credentials' } } as never);
        render(<ChangePasswordField />);
        fill('wrong-password', NEW);
        fireEvent.click(screen.getByRole('button', { name: 'Change password' }));

        expect(await screen.findByRole('alert')).toHaveTextContent('Current password is incorrect');
        expect(supabase.auth.updateUser).not.toHaveBeenCalled();
    });

    it('shows the server error when the update is refused', async () => {
        vi.mocked(supabase.auth.updateUser).mockResolvedValue({ data: { user: null }, error: { message: 'Password is known to be weak' } } as never);
        render(<ChangePasswordField />);
        fill('old-password', NEW);
        fireEvent.click(screen.getByRole('button', { name: 'Change password' }));

        expect(await screen.findByRole('alert')).toHaveTextContent('Password is known to be weak');
        expect(supabase.auth.signOut).not.toHaveBeenCalled();
    });
});
