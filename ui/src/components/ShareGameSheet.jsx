import { useState } from 'react';
import { joinLink } from '../lib/sharedGame';
import '../pages/shared.css';

/**
 * Host's "Play together" sheet: the join code, a copyable link and the
 * native share sheet. For guest games (no account) it explains that live
 * scorecards need sign-in instead.
 *
 * props: mode 'guest' | 'loading' | 'ready' | 'error', code, error,
 *        gameName, onClose, onStop (stop sharing)
 */
export default function ShareGameSheet({ mode, code, error, gameName, onClose, onStop }) {
    const [copied, setCopied] = useState(false);
    const [stopping, setStopping] = useState(false);
    const link = code ? joinLink(code) : '';

    const copy = async () => {
        try {
            await navigator.clipboard.writeText(link);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch {
            // Clipboard blocked (old WebView, insecure origin): select the text instead
            window.prompt('Copy this link', link);
        }
    };

    const share = async () => {
        const text = `Join my mini golf scorecard${gameName ? ` "${gameName}"` : ''}. Code: ${code}`;
        if (navigator.share) {
            try {
                await navigator.share({ title: 'Mini Golf Score Tracker', text, url: link });
                return;
            } catch (e) {
                if (e?.name === 'AbortError') return; // they closed the share sheet
            }
        }
        copy();
    };

    return (
        <div className="sheet-overlay" onClick={onClose}>
            <div className="sheet share-sheet" role="dialog" aria-modal="true" aria-labelledby="share-title"
                onClick={(e) => e.stopPropagation()}>
                <h2 className="sheet-title" id="share-title">Play together</h2>

                {mode === 'guest' && (
                    <>
                        <p className="share-note">
                            Sign in to play together. A live scorecard lets friends keep score on their
                            own phones, and it needs an account to keep the game online.
                        </p>
                        <p className="share-note muted">
                            This game is saved only on this phone. Next round, sign in from the Home
                            screen before you start, then tap Share.
                        </p>
                    </>
                )}

                {mode === 'loading' && <p className="share-note">Getting a code…</p>}

                {mode === 'error' && <p className="error" role="alert">{error || 'Could not share this game.'}</p>}

                {mode === 'ready' && code && (
                    <>
                        <p className="share-note">
                            Friends open the link, or enter this code under <strong>Join a game</strong>.
                            No account needed. Everyone's scores stay in sync.
                        </p>
                        <div className="share-code" aria-label={`Join code ${code.split('').join(' ')}`}>
                            {code.split('').map((c, i) => <span key={i}>{c}</span>)}
                        </div>
                        <div className="share-link">
                            <input readOnly value={link} aria-label="Join link" onFocus={(e) => e.target.select()} />
                            <button type="button" onClick={copy}>{copied ? 'Copied!' : 'Copy'}</button>
                        </div>
                        <button type="button" className="sheet-save share-primary" onClick={share}>
                            Share invite
                        </button>
                        {onStop && (
                            <button type="button" className="share-stop" disabled={stopping}
                                onClick={async () => { setStopping(true); try { await onStop(); } finally { setStopping(false); } }}>
                                {stopping ? 'Stopping…' : 'Stop sharing (the code stops working)'}
                            </button>
                        )}
                    </>
                )}

                <div className="sheet-actions one">
                    <button type="button" className="sheet-cancel" onClick={onClose}>Done</button>
                </div>
            </div>
        </div>
    );
}
