import {useEffect, useState} from 'react'
import {useNavigate} from 'react-router-dom'
import logo from "../assets/windmill-logo.svg"
import { useAuth } from '../contexts/AuthContext'
import AuthPrompt from '../components/AuthPrompt'
import Footer from '../components/Footer'
import { getActiveGame, playPath } from '../lib/activeGame'
import './Home.css'


export default function Home() {
    //useNavigate will allow me to programmatically move to another URL
    const navigate = useNavigate()
    const [showAuthPrompt, setShowAuthPrompt] = useState(false)
    const [activeGame, setActiveGameState] = useState(null) //game left unfinished

    useEffect(() => {
        let stopped = false;
        getActiveGame()
            .then(g => { if (!stopped) setActiveGameState(g); })
            .catch(() => {});
        return () => { stopped = true };
    }, [])

    // Auth context
    const { isAuthenticated, logout, user } = useAuth()

    const startNewGame = () => {
        if (isAuthenticated) {
            navigate('/courses');
        } else {
            setShowAuthPrompt(true);
        }
    };



    return (
        <main className= "home">
            <h1 className= "home-title">
                <span>Mini Golf</span>
                <span>Score Tracker</span>
                </h1>
            
            {/* Show user info if logged in */}
            {isAuthenticated && (
                <div style={{marginBottom: '16px', color: 'var(--mint)'}}>
                    Welcome back, {user?.username}!
                    <button
                        onClick={() => navigate('/account-settings')}
                        style={{marginLeft: '12px', padding: '4px 8px', fontSize: '14px'}}
                        className="cta"
                    >
                        Settings
                    </button>
                    <button
                        onClick={logout}
                        style={{marginLeft: '12px', padding: '4px 8px', fontSize: '14px'}}
                        className="cta"
                    >
                        Logout
                    </button>
                </div>
            )}

            {/* Mobile-friendly button*/}
            <img className="home-logo" src={logo} alt="" aria-hidden />

            {activeGame && (
                <button
                    className="cta start-round"
                    onClick={() => navigate(playPath(activeGame))}
                    aria-label="Continue the game in progress"
                >
                    ▶️ Continue Game (hole {activeGame.hole ?? 1})
                </button>
            )}

            <button
                className="cta start-round"
                onClick={startNewGame}
                aria-label="Start a new game"
            >
                ⛳️Start New Game🏌🏽
            </button>

            <div className="home-more">
                <button onClick={() => navigate('/join')}>
                    <span aria-hidden>👥</span> Join a Game
                </button>
                <button onClick={() => navigate('/daily')}>
                    <span aria-hidden>🎯</span> Daily 3 Holes
                </button>
            </div>

            {/* Auth prompt when needed */}
            {showAuthPrompt && (
                <AuthPrompt
                    onClose={() => setShowAuthPrompt(false)}
                    redirectTo="/courses"
                />
            )}

            <Footer />

            {/* AdMob Banner Ad - Home Page */}
        </main>
    );
}