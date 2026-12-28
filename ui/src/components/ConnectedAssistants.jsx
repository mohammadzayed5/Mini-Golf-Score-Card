import { useEffect, useState } from 'react';
import { apiFetch } from '../lib/api';

const day = (seconds) => new Date(seconds * 1000).toLocaleDateString();

/** Assistants (Claude, ChatGPT...) this account is connected to. */
export default function ConnectedAssistants() {
    const [items, setItems] = useState(null);
    const [busy, setBusy] = useState('');
    const [error, setError] = useState('');

    useEffect(() => {
        let cancelled = false;
        apiFetch('/api/connections')
            .then(res => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
            .then(data => { if (!cancelled) setItems(data); })
            .catch(() => { if (!cancelled) setError('Couldn’t load your connected assistants.'); });
        return () => { cancelled = true; };
    }, []);

    const disconnect = async (id) => {
        setBusy(id);
        setError('');
        try {
            const res = await apiFetch(`/api/connections/${encodeURIComponent(id)}`, { method: 'DELETE' });
            // 404 means it was already gone, which is what we wanted.
            if (!res.ok && res.status !== 404) throw new Error(String(res.status));
            setItems(list => list.filter(c => c.id !== id));
        } catch {
            setError('That didn’t work, so it’s still connected. Try again.');
        }
        setBusy('');
    };

    return (
        <div className="account-info">
            <h2>Connected assistants</h2>
            {items?.length === 0 && (
                <p className="connections-empty">
                    None. You can connect Claude or ChatGPT to ask about your games and keep score by chatting.
                    See minigolfscoretracker.com/connect.
                </p>
            )}
            {items?.map(c => (
                <div key={c.id} className="connection-row">
                    <div>
                        <div className="info-value">{c.name}</div>
                        <div className="connection-dates">
                            Connected {day(c.connected_at)}{c.last_used_at ? `, last used ${day(c.last_used_at)}` : ''}
                        </div>
                    </div>
                    <button className="cancel-button" onClick={() => disconnect(c.id)} disabled={busy === c.id}
                        aria-label={`Disconnect ${c.name}`}>
                        {busy === c.id ? 'Disconnecting…' : 'Disconnect'}
                    </button>
                </div>
            ))}
            {error && <div className="error-message" role="alert">{error}</div>}
        </div>
    );
}
