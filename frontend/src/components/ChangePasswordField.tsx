import { useState } from 'react';
import { Eye, EyeOff, KeyRound } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { supabase } from '../lib/supabase';
import { errorMessage } from '../lib/errors';
import { showToast } from '../lib/toast';
import { Button } from './ui/Button';
import { fieldCls } from './ui/styles';
import { MIN_PASSWORD_LENGTH, newPasswordProblem } from '../lib/passwordRules';

export interface ChangePasswordFieldProps {
    /** When true, drops outer padding so the field embeds cleanly inside a parent Card body. */
    embedded?: boolean;
}

/**
 * Lets the signed-in person change their own password. The current password is checked
 * first (so an unlocked screen is not enough), then every other device is signed out.
 */
export default function ChangePasswordField({ embedded = false }: ChangePasswordFieldProps) {
    const { user } = useAuth();
    const [current, setCurrent] = useState('');
    const [next, setNext] = useState('');
    const [repeat, setRepeat] = useState('');
    const [show, setShow] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const problem = newPasswordProblem(current, next, repeat);
    const ready = !!user?.email && !!current && !!next && next === repeat && !problem;

    async function save() {
        if (!ready || saving || !user?.email) return;
        setSaving(true);
        setError(null);
        try {
            const { error: checkError } = await supabase.auth.signInWithPassword({ email: user.email, password: current });
            if (checkError) {
                setError('Current password is incorrect');
                return;
            }
            const { error: updateError } = await supabase.auth.updateUser({ password: next });
            if (updateError) throw updateError;
            setCurrent('');
            setNext('');
            setRepeat('');
            let othersSignedOut = true;
            try {
                const { error: signOutError } = await supabase.auth.signOut({ scope: 'others' });
                if (signOutError) othersSignedOut = false;
            } catch {
                othersSignedOut = false;
            }
            showToast(
                othersSignedOut
                    ? 'Password changed. Other devices have been signed out.'
                    : 'Password changed. Could not sign out other devices; sign in again there to be sure.',
                'success',
            );
        } catch (err) {
            setError(`Could not change the password: ${errorMessage(err, String(err))}`);
        } finally {
            setSaving(false);
        }
    }

    const inputType = show ? 'text' : 'password';

    return (
        <form
            className={embedded ? 'space-y-3' : 'px-4 sm:px-5 py-4 space-y-3'}
            onSubmit={e => { e.preventDefault(); void save(); }}
        >
            <div>
                <p className="flex items-center gap-1.5 text-[13px] font-semibold text-primary">
                    <KeyRound size={14} className="text-muted/80 shrink-0" aria-hidden="true" />
                    Change password
                </p>
                <p className="text-xs text-muted mt-0.5 leading-relaxed">
                    A long phrase of 4–5 random words is easier to remember and harder to guess. At least {MIN_PASSWORD_LENGTH} characters. Other devices are signed out after the change.
                </p>
            </div>

            {/* Lets password managers tie the new password to this account */}
            <input type="email" name="username" autoComplete="username" value={user?.email ?? ''} readOnly hidden />

            <div className="grid gap-2 max-w-md">
                <label htmlFor="current-password" className="sr-only">Current password</label>
                <input
                    id="current-password"
                    type={inputType}
                    value={current}
                    onChange={e => { setCurrent(e.target.value); setError(null); }}
                    placeholder="Current password"
                    autoComplete="current-password"
                    className={fieldCls}
                />
                <label htmlFor="new-password" className="sr-only">New password</label>
                <input
                    id="new-password"
                    type={inputType}
                    value={next}
                    onChange={e => { setNext(e.target.value); setError(null); }}
                    placeholder="New password"
                    autoComplete="new-password"
                    minLength={MIN_PASSWORD_LENGTH}
                    className={fieldCls}
                />
                <label htmlFor="repeat-password" className="sr-only">Repeat new password</label>
                <input
                    id="repeat-password"
                    type={inputType}
                    value={repeat}
                    onChange={e => { setRepeat(e.target.value); setError(null); }}
                    placeholder="Repeat new password"
                    autoComplete="new-password"
                    className={fieldCls}
                />
            </div>

            {(error || problem) && (
                <p role="alert" className="text-xs text-danger">{error || problem}</p>
            )}

            <div className="flex flex-wrap items-center gap-2">
                <Button type="submit" variant="primary" size="sm" disabled={!ready} loading={saving}>
                    Change password
                </Button>
                <button
                    type="button"
                    onClick={() => setShow(s => !s)}
                    className="inline-flex items-center gap-1.5 text-xs text-muted hover:text-primary px-2 py-1 rounded-md"
                    aria-pressed={show}
                >
                    {show ? <EyeOff size={13} aria-hidden="true" /> : <Eye size={13} aria-hidden="true" />}
                    {show ? 'Hide passwords' : 'Show passwords'}
                </button>
            </div>
        </form>
    );
}
