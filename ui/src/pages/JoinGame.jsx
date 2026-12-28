import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import Play from './Play.jsx';
import { CODE_LENGTH, cleanCode, isValidCode } from '../lib/sharedGame';
import './shared.css';

/**
 * Join a friend's live scorecard. No account needed.
 *
 * /join/:code  opens the shared game straight away (links from the host)
 * /join        asks for the 6-character code first
 */
export default function JoinGame() {
    const { code: codeParam } = useParams();
    const navigate = useNavigate();
    const fromUrl = cleanCode(codeParam);
    const [code, setCode] = useState(fromUrl);

    if (codeParam && isValidCode(fromUrl)) {
        // key: a different code is a different game, start fresh
        return <Play key={fromUrl} sharedCode={fromUrl} />;
    }

    const submit = (e) => {
        e.preventDefault();
        if (isValidCode(code)) navigate(`/join/${code}`);
    };

    return (
        <main className="page join-page">
            <button className="secondary" onClick={() => navigate('/')}>← Home</button>
            <h1 className="title">Join a game</h1>
            <p className="join-intro">
                Enter the code from the host’s phone to keep score together. You don’t need an account.
            </p>

            <form className="join-form" onSubmit={submit}>
                <label htmlFor="join-code" className="join-label">Game code</label>
                <input
                    id="join-code"
                    className="join-input"
                    value={code}
                    onChange={(e) => setCode(cleanCode(e.target.value))}
                    placeholder="ABC234"
                    inputMode="text"
                    autoCapitalize="characters"
                    autoComplete="off"
                    autoCorrect="off"
                    spellCheck={false}
                    maxLength={CODE_LENGTH + 4}
                    autoFocus
                    aria-describedby="join-help"
                />
                <p id="join-help" className="join-help">
                    {codeParam && !isValidCode(fromUrl)
                        ? 'That link’s code doesn’t look right. Type the 6 letters and numbers instead.'
                        : `${CODE_LENGTH} letters and numbers. There’s no 0, O, 1, I or L in codes.`}
                </p>
                <button type="submit" className="cta primary join-submit" disabled={!isValidCode(code)}>
                    Join game
                </button>
            </form>
        </main>
    );
}
