import { useState, useEffect, FormEvent } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { Loader2, Lock, Mail, Eye, EyeOff } from 'lucide-react';
import FieldError from './ui/FieldError';
import { useFieldErrors } from '../hooks/useFieldErrors';

const LOCKOUT_KEY_PREFIX = 'crm_login';

const getLockoutData = () => {
    try {
        const attempts = Number(localStorage.getItem(`${LOCKOUT_KEY_PREFIX}_attempts`) || '0');
        const lockedUntil = Number(localStorage.getItem(`${LOCKOUT_KEY_PREFIX}_locked_until`) || '0');
        return { attempts, lockedUntil };
    } catch {
        return { attempts: 0, lockedUntil: 0 };
    }
};

const setLockoutData = (attempts: number, lockedUntil: number) => {
    try {
        localStorage.setItem(`${LOCKOUT_KEY_PREFIX}_attempts`, String(attempts));
        localStorage.setItem(`${LOCKOUT_KEY_PREFIX}_locked_until`, String(lockedUntil));
    } catch (e) {
        console.error('Failed to save lockout data:', e);
    }
};

const clearLockoutData = () => {
    try {
        localStorage.removeItem(`${LOCKOUT_KEY_PREFIX}_attempts`);
        localStorage.removeItem(`${LOCKOUT_KEY_PREFIX}_locked_until`);
    } catch (e) {
        console.error('Failed to clear lockout data:', e);
    }
};

const getLockoutDuration = (attempts: number): number => {
    if (attempts === 3) return 30 * 1000;       // 30 seconds
    if (attempts === 4) return 60 * 1000;       // 1 minute
    if (attempts === 5) return 5 * 60 * 1000;   // 5 minutes
    if (attempts >= 6) return 15 * 60 * 1000;   // 15 minutes
    return 0;
};

/** m:ss, for the visible countdown */
const formatCountdown = (seconds: number): string => {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
};

const LOCKED_MESSAGE = 'Too many incorrect attempts, so sign-in is paused for a short time to keep accounts safe.';

export default function LoginPage() {
    const { signIn } = useAuth();
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [lockoutSecondsLeft, setLockoutSecondsLeft] = useState<number>(0);
    const [showPassword, setShowPassword] = useState(false);
    const [capsLockOn, setCapsLockOn] = useState(false);
    const { errors, check, formProps, fieldProps } = useFieldErrors();

    useEffect(() => {
        const { lockedUntil } = getLockoutData();
        const now = Date.now();
        if (lockedUntil > now) {
            const seconds = Math.ceil((lockedUntil - now) / 1000);
            setLockoutSecondsLeft(seconds);
        }
    }, []);

    const isLockedOut = lockoutSecondsLeft > 0;

    useEffect(() => {
        if (!isLockedOut) return;

        const timer = setInterval(() => {
            const { lockedUntil } = getLockoutData();
            const now = Date.now();
            const remaining = Math.ceil((lockedUntil - now) / 1000);
            if (remaining <= 0) {
                setLockoutSecondsLeft(0);
                setError('');
            } else {
                setLockoutSecondsLeft(remaining);
            }
        }, 1000);

        return () => clearInterval(timer);
    }, [isLockedOut]);

    async function handleSubmit(e: FormEvent<HTMLFormElement>) {
        e.preventDefault();
        if (!check(e.currentTarget)) return;

        const { lockedUntil } = getLockoutData();
        const now = Date.now();
        if (lockedUntil > now) {
            const remaining = Math.ceil((lockedUntil - now) / 1000);
            setLockoutSecondsLeft(remaining);
            return;
        }

        setLoading(true);
        setError('');
        try {
            const { error: signInError } = await signIn(email.trim(), password);
            if (signInError) {
                const { attempts } = getLockoutData();
                const newAttempts = attempts + 1;
                const duration = getLockoutDuration(newAttempts);

                if (duration > 0) {
                    const nextLockout = Date.now() + duration;
                    setLockoutData(newAttempts, nextLockout);
                    const seconds = Math.ceil(duration / 1000);
                    setLockoutSecondsLeft(seconds);
                } else {
                    setLockoutData(newAttempts, 0);
                    const message = signInError.message === 'Invalid login credentials'
                        ? 'Invalid email or password'
                        : signInError.message;
                    setError(message || 'Invalid email or password');
                }
            } else {
                clearLockoutData();
            }
        } catch {
            setError('An unexpected error occurred. Please try again.');
        } finally {
            setLoading(false);
        }
    }

    return (
        <div className="min-h-screen min-h-dvh bg-background flex flex-col items-center justify-start sm:justify-center px-4 pt-12 sm:pt-4 relative overflow-hidden">
            {/* One soft brand glow behind the card (radial gradient, no filter: blur) */}
            <div aria-hidden className="orb absolute top-1/3 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[520px] h-[520px] sm:w-[760px] sm:h-[760px] text-brand-500/8 pointer-events-none" />

            <div className="relative w-full max-w-sm animate-scaleIn">
                {/* Cork City Partnership and SICAP, as on the emails and the report (on white in both themes) */}
                <div className="text-center mb-7">
                    <div className="mb-6 rounded-2xl bg-white px-5 py-4 shadow-card ring-1 ring-black/5">
                        <img
                            src="/logos-banner-sm.webp"
                            alt="Cork City Partnership · SICAP"
                            width={800}
                            height={154}
                            className="w-full h-auto"
                        />
                    </div>
                    <h1 className="text-2xl font-bold text-primary tracking-tight">CCP CRM</h1>
                    <p className="text-sm text-muted mt-1">Sign in with your Cork City Partnership account</p>
                </div>

                {/* Card */}
                <div className="bg-surface border border-border-subtle rounded-2xl shadow-float p-6 sm:p-7">
                    <form onSubmit={handleSubmit} {...formProps} className="space-y-4">
                        {lockoutSecondsLeft > 0 && (
                            <div role="alert" className="text-sm text-status-rejected bg-danger/10 border border-danger/25 px-4 py-3 rounded-xl animate-slideDown text-center space-y-1">
                                <p>{LOCKED_MESSAGE}</p>
                                <p className="font-semibold">
                                    You can try again in{' '}
                                    <span role="timer" className="tabular-nums" data-testid="lockout-countdown">{formatCountdown(lockoutSecondsLeft)}</span>
                                </p>
                            </div>
                        )}
                        {error && lockoutSecondsLeft <= 0 && (
                            <div role="alert" className="text-sm text-status-rejected bg-danger/10 border border-danger/25 px-4 py-2.5 rounded-xl animate-slideDown text-center">
                                {error}
                            </div>
                        )}

                        <div>
                            <label htmlFor="login-email" className="text-xs font-semibold text-muted mb-1.5 block">Email</label>
                            <div className="relative">
                                <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted/60" size={16} />
                                <input
                                    type="email"
                                    id="login-email"
                                    autoComplete="username"
                                    inputMode="email"
                                    placeholder="name@partnershipcork.ie"
                                    className="w-full h-11 pl-10 pr-4 bg-surface border border-border-subtle rounded-xl text-sm text-primary placeholder:text-muted/60 focus:outline-hidden focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                                    value={email}
                                    onChange={e => setEmail(e.target.value)}
                                    required
                                    autoFocus
                                    disabled={loading || lockoutSecondsLeft > 0}
                                    {...fieldProps('login-email')}
                                />
                            </div>
                            <FieldError id="login-email" message={errors['login-email']} />
                        </div>

                        <div>
                            <label htmlFor="login-password" className="text-xs font-semibold text-muted mb-1.5 block">Password</label>
                            <div className="relative">
                                <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted/60" size={16} />
                                <input
                                    type={showPassword ? 'text' : 'password'}
                                    id="login-password"
                                    autoComplete="current-password"
                                    placeholder="••••••••"
                                    onKeyUp={e => setCapsLockOn(e.getModifierState?.('CapsLock') ?? false)}
                                    onKeyDown={e => setCapsLockOn(e.getModifierState?.('CapsLock') ?? false)}
                                    className="w-full h-11 pl-10 pr-11 bg-surface border border-border-subtle rounded-xl text-sm text-primary placeholder:text-muted/60 focus:outline-hidden focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                                    value={password}
                                    onChange={e => setPassword(e.target.value)}
                                    required
                                    disabled={loading || lockoutSecondsLeft > 0}
                                    {...fieldProps('login-password')}
                                />
                                <button
                                    type="button"
                                    onClick={() => setShowPassword(v => !v)}
                                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                                    aria-pressed={showPassword}
                                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-muted hover:text-primary hover:bg-surface-elevated transition-colors focus-visible:outline-2 focus-visible:outline-brand-500"
                                >
                                    {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                                </button>
                            </div>
                            <FieldError id="login-password" message={errors['login-password']} />
                            {capsLockOn && (
                                <p className="mt-1.5 text-xs font-medium text-status-requested">Caps Lock is on</p>
                            )}
                        </div>

                        <button
                            type="submit"
                            disabled={loading || lockoutSecondsLeft > 0}
                            className="w-full h-11 text-sm font-semibold text-white bg-brand-500 hover:bg-brand-600 rounded-xl transition-colors shadow-xs shadow-brand-500/25 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                        >
                            {loading ? <Loader2 size={16} className="animate-spin" /> : null}
                            {loading ? 'Signing in...' : 'Sign In'}
                        </button>
                        <p className="text-center text-xs text-muted">
                            Forgot password? Ask an admin to reset it.
                        </p>
                    </form>
                </div>
            </div>
        </div>
    );
}
