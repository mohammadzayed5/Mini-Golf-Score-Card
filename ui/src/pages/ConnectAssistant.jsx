import { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { apiFetch } from '../lib/api';
import './ConnectAssistant.css';

const FIELDS = ['client_id', 'redirect_uri', 'response_type', 'state', 'code_challenge', 'code_challenge_method', 'resource'];
const OFFLINE = 'Couldn’t reach the server. Check your connection and try again.';

/**
 * Where Claude, ChatGPT and other assistants send people to approve access
 * (api/oauth.py). The assistant never sees the password: the person signs in
 * here as usual, and the API answers with the address to go back to.
 */
export default function ConnectAssistant() {
    const { search } = useLocation();
    const { user, loading, login, register, logout } = useAuth();
    const [assistant, setAssistant] = useState(null); // { client_name, returns_to }
    const [problem, setProblem] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [leaving, setLeaving] = useState(false);
    const [creating, setCreating] = useState(false);
    const [form, setForm] = useState({ username: '', password: '', again: '' });

    const ask = useMemo(() => {
        const params = new URLSearchParams(search);
        return Object.fromEntries(FIELDS.filter(f => params.has(f)).map(f => [f, params.get(f)]));
    }, [search]);

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const res = await apiFetch('/api/oauth/request', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(ask),
                });
                const data = await res.json();
                if (cancelled) return;
                if (res.ok) setAssistant(data);
                else setProblem(data.error || OFFLINE);
            } catch {
                if (!cancelled) setProblem(OFFLINE);
            }
        })();
        return () => { cancelled = true; };
    }, [ask]);

    const signIn = async (e) => {
        e.preventDefault();
        if (creating && form.password.length < 6) return setError('Password must be at least 6 characters.');
        if (creating && form.password !== form.again) return setError('Passwords don’t match.');
        setBusy(true);
        setError('');
        try {
            const result = await (creating ? register : login)(form.username, form.password);
            if (result.success) setForm({ username: '', password: '', again: '' });
            else setError(result.error);
        } catch {
            setError(OFFLINE);
        }
        setBusy(false);
    };

    const decide = async (allow) => {
        setBusy(true);
        setError('');
        try {
            const res = await apiFetch('/api/oauth/decision', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ...ask, allow }),
            });
            const data = await res.json();
            if (res.ok) {
                setLeaving(true);
                window.location.assign(data.redirect_to);
                return;
            }
            setError(res.status === 401 ? 'Your sign-in ran out. Sign in again.' : data.error || OFFLINE);
        } catch {
            setError(OFFLINE);
        }
        setBusy(false);
    };

    const change = (e) => setForm({ ...form, [e.target.name]: e.target.value });

    let body;
    if (problem) {
        body = <p className="connect-error" role="alert">{problem}</p>;
    } else if (!assistant || loading) {
        body = <p className="connect-note" role="status">Loading. This can take up to a minute if the server was asleep.</p>;
    } else if (leaving) {
        body = <p className="connect-note" role="status">Taking you back. You can close this page if nothing happens.</p>;
    } else {
        const name = assistant.client_name;
        body = (
            <>
                <h1>Connect {name}?</h1>
                <p className="connect-note">
                    This request came from an assistant calling itself <strong>{name}</strong>. If you allow it,
                    access goes to <strong>{assistant.returns_to}</strong>. Only continue if you started this.
                </p>

                {!user ? (
                    <form onSubmit={signIn} className="connect-form">
                        <h2>{creating ? 'Create an account' : 'Sign in first'}</h2>
                        <p className="connect-note">{name} won’t see your password.</p>
                        <label htmlFor="connect-username">Username</label>
                        <input id="connect-username" name="username" value={form.username} onChange={change}
                            autoComplete="username" autoCapitalize="none" spellCheck={false} required />
                        <label htmlFor="connect-password">Password</label>
                        <input id="connect-password" name="password" type="password" value={form.password} onChange={change}
                            autoComplete={creating ? 'new-password' : 'current-password'} required />
                        {creating && (
                            <>
                                <label htmlFor="connect-again">Password again</label>
                                <input id="connect-again" name="again" type="password" value={form.again} onChange={change}
                                    autoComplete="new-password" required />
                            </>
                        )}
                        <button type="submit" className="cta primary" disabled={busy}>
                            {busy ? 'One moment…' : creating ? 'Create account' : 'Sign in'}
                        </button>
                        <button type="button" className="connect-link" disabled={busy}
                            onClick={() => { setCreating(!creating); setError(''); }}>
                            {creating ? 'I already have an account' : 'Create an account instead'}
                        </button>
                    </form>
                ) : (
                    <>
                        <div className="connect-lists">
                            <h2>It will be able to</h2>
                            <ul>
                                <li>See your games, players, scores and saved courses</li>
                                <li>Start games, enter and fix scores, and share a game’s code</li>
                                <li>Save and rate courses</li>
                                <li>Finish or delete a game, after checking with you</li>
                            </ul>
                            <h2>It won’t be able to</h2>
                            <ul>
                                <li>See or change your password, or delete your account</li>
                                <li>Post names to a public leaderboard</li>
                            </ul>
                        </div>
                        <p className="connect-note">
                            Signed in as <strong>{user.username}</strong>.{' '}
                            <button type="button" className="connect-link inline" onClick={logout} disabled={busy}>
                                Use another account
                            </button>
                        </p>
                        <div className="connect-actions">
                            <button className="cta secondary" onClick={() => decide(false)} disabled={busy}>Don’t allow</button>
                            <button className="cta primary" onClick={() => decide(true)} disabled={busy}>
                                {busy ? 'One moment…' : 'Allow'}
                            </button>
                        </div>
                        <p className="connect-note small">You can disconnect any time in Account Settings.</p>
                    </>
                )}
                {error && <p className="connect-error" role="alert">{error}</p>}
            </>
        );
    }

    return (
        <main className="connect-page">
            <div className="connect-card">
                <p className="connect-brand">Mini Golf Score Tracker</p>
                {body}
            </div>
        </main>
    );
}
