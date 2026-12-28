import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { createGame, MAX_STROKES, MAXED_SCORE } from '../game/engine.js'
import { dailyHoles, arcadeHole } from '../game/levels.js'
import { localDateKey, randomSeed } from '../game/random.js'
import {
    DAILY_HOLES, ARCADE_HOLES, loadDaily, saveDaily, loadArcade, recordArcadeRun,
    recordDailyResult, saveProgress, currentStreak, sum, formatToPar, scoreName,
    scoreEmoji, buildShareText, shareText, msUntilLocalMidnight, formatCountdown, shortDate,
} from '../game/store.js'
import './DailyGame.css'

function usePrefersReducedMotion() {
    const get = () => typeof window !== 'undefined' && window.matchMedia
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const [reduced, setReduced] = useState(get)
    useEffect(() => {
        const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
        const on = () => setReduced(mq.matches)
        mq.addEventListener('change', on)
        return () => mq.removeEventListener('change', on)
    }, [])
    return reduced
}

/** Today's local date key, plus a ticking countdown to midnight. */
function useClock() {
    const [now, setNow] = useState(() => Date.now())
    useEffect(() => {
        const id = setInterval(() => setNow(Date.now()), 1000)
        return () => clearInterval(id)
    }, [])
    const d = new Date(now)
    return { today: localDateKey(d), untilMidnight: msUntilLocalMidnight(d) }
}

function WindmillMark() {
    return (
        <svg className="dg-mark" viewBox="0 0 64 64" aria-hidden="true">
            <rect x="22" y="30" width="20" height="26" rx="3" className="dg-mark-house" />
            <rect x="28" y="44" width="8" height="12" rx="2" className="dg-mark-door" />
            <g className="dg-mark-blades">
                <rect x="30" y="6" width="4" height="24" rx="2" />
                <rect x="30" y="6" width="4" height="24" rx="2" transform="rotate(90 32 30)" />
                <rect x="30" y="6" width="4" height="24" rx="2" transform="rotate(180 32 30)" />
                <rect x="30" y="6" width="4" height="24" rx="2" transform="rotate(270 32 30)" />
            </g>
            <circle cx="32" cy="30" r="3.5" className="dg-mark-hub" />
        </svg>
    )
}

function Scorecard({ holes, scores, total, current }) {
    return (
        <ol className="dg-card-row" aria-label="Scorecard">
            {Array.from({ length: total }, (_, i) => {
                const s = scores[i]
                const par = holes[i]?.par
                const state = s != null ? 'done' : i === current ? 'current' : 'todo'
                const label = s != null
                    ? `Hole ${i + 1}: ${s} strokes, par ${par}`
                    : `Hole ${i + 1}${par ? `, par ${par}` : ''}${i === current ? ', playing now' : ''}`
                return (
                    <li key={i} className={`dg-card-cell is-${state}`} aria-label={label}>
                        <span className="dg-card-hole">{i + 1}</span>
                        <span className="dg-card-score">
                            {s != null ? <>{s}<span aria-hidden="true" className="dg-card-emoji">{scoreEmoji(s, par)}</span></> : (par ? `p${par}` : '·')}
                        </span>
                    </li>
                )
            })}
        </ol>
    )
}

function GameCanvas({ hole, startStrokes, reducedMotion, onEvent, label }) {
    const canvasRef = useRef(null)
    const engineRef = useRef(null)
    const onEventRef = useRef(onEvent)
    useEffect(() => { onEventRef.current = onEvent }, [onEvent])

    useEffect(() => {
        const engine = createGame(canvasRef.current, {
            reducedMotion,
            onEvent: (e) => onEventRef.current?.(e),
        })
        engineRef.current = engine
        if (import.meta.env.DEV) window.__miniGolfEngine = engine
        return () => {
            engine.destroy()
            engineRef.current = null
            if (import.meta.env.DEV && window.__miniGolfEngine === engine) delete window.__miniGolfEngine
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    useEffect(() => { engineRef.current?.setReducedMotion(reducedMotion) }, [reducedMotion])

    useEffect(() => {
        if (hole && engineRef.current) {
            engineRef.current.loadHole(hole, startStrokes || 0)
            canvasRef.current?.focus({ preventScroll: true })
        }
        // startStrokes only matters when a hole is (re)loaded
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [hole])

    return (
        <canvas
            ref={canvasRef}
            className="dg-canvas"
            tabIndex={0}
            role="application"
            aria-roledescription="mini golf green"
            aria-label={label}
        />
    )
}

export default function DailyGame() {
    const navigate = useNavigate()
    const reducedMotion = usePrefersReducedMotion()
    const { today, untilMidnight } = useClock()

    const [daily, setDaily] = useState(null)
    const [arcade, setArcade] = useState(null)
    const [screen, setScreen] = useState('intro') // intro | play | summary
    const [run, setRun] = useState(null)
    const [strokes, setStrokes] = useState(0)
    const [holeResult, setHoleResult] = useState(null) // { score, maxed }
    const [toast, setToast] = useState(null)
    const [announce, setAnnounce] = useState('')
    const [shareStatus, setShareStatus] = useState('')
    const [arcadeBest, setArcadeBest] = useState(false)
    const toastTimer = useRef(0)
    const runRef = useRef(run)
    useEffect(() => { runRef.current = run }, [run])

    useEffect(() => {
        let stop = false
        Promise.all([loadDaily(), loadArcade()]).then(([d, a]) => {
            if (stop) return
            setDaily(d)
            setArcade(a)
        })
        return () => { stop = true }
    }, [])

    const todayHoles = useMemo(() => dailyHoles(today), [today])
    const todayResult = daily?.results?.[today] || null
    const todayProgress = daily?.progress?.date === today ? daily.progress : null

    const showToast = useCallback((text, kind = 'info') => {
        setToast({ text, kind, id: Date.now() })
        setAnnounce(text)
        clearTimeout(toastTimer.current)
        toastTimer.current = setTimeout(() => setToast(null), 1600)
    }, [])
    useEffect(() => () => clearTimeout(toastTimer.current), [])

    const celebrate = useCallback(async (big) => {
        if (reducedMotion) return
        try {
            const { default: confetti } = await import('canvas-confetti')
            confetti({
                particleCount: big ? 140 : 70, spread: big ? 90 : 60, origin: { y: 0.4 },
                colors: ['#14b8a6', '#7cf7c1', '#ffffff', '#fbbf24'], disableForReducedMotion: true,
            })
        } catch { /* confetti is optional */ }
    }, [reducedMotion])

    // ---------- starting runs ----------
    const startDaily = () => {
        if (!daily) return
        if (todayResult) { setRun({ mode: 'daily', date: today, holes: todayHoles, scores: todayResult.scores, index: DAILY_HOLES }); setScreen('summary'); return }
        const scores = todayProgress?.scores || []
        const carried = todayProgress?.current || 0
        setRun({ mode: 'daily', date: today, holes: todayHoles, scores: scores.slice(), index: scores.length, startStrokes: carried })
        setStrokes(carried)
        setHoleResult(null)
        setShareStatus('')
        setScreen('play')
    }

    const startArcade = () => {
        const seed = randomSeed()
        setRun({ mode: 'arcade', seed, holes: [arcadeHole(seed, 0)], scores: [], index: 0, startStrokes: 0 })
        setStrokes(0)
        setHoleResult(null)
        setArcadeBest(false)
        setScreen('play')
    }

    // Resuming a daily hole that had already used every stroke.
    useEffect(() => {
        if (screen === 'play' && run && run.startStrokes >= MAX_STROKES && !holeResult) {
            finishHole(MAXED_SCORE, true)
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [screen, run])

    // ---------- hole flow ----------
    // All daily read-modify-writes go through one queue so a late stroke save
    // can never land on top of the finished result.
    const saveChain = useRef(Promise.resolve())
    const updateDaily = useCallback((fn) => {
        saveChain.current = saveChain.current.then(async () => {
            const d = await loadDaily()
            const next = fn(d)
            if (!next || next === d) return d
            setDaily(next)
            try { await saveDaily(next) } catch (e) { console.warn('Could not save daily game', e) }
            return next
        }).catch((e) => console.warn(e))
        return saveChain.current
    }, [])

    const finishHole = useCallback(async (score, maxed) => {
        const r = runRef.current
        if (!r) return
        const hole = r.holes[r.index]
        const scores = [...r.scores, score]
        setHoleResult({ score, maxed, par: hole.par })
        setRun({ ...r, scores, startStrokes: 0 })
        if (score === 1) celebrate(false)
        setAnnounce(maxed ? `Max strokes reached. Score ${MAXED_SCORE}.` : `${scoreName(score, hole.par)} ${score} strokes on a par ${hole.par}.`)

        if (r.mode === 'daily') {
            if (scores.length >= DAILY_HOLES) {
                await updateDaily((d) => recordDailyResult(d, r.date, scores, r.holes.map((h) => h.par)))
                celebrate(true)
            } else {
                await updateDaily((d) => (d.results[r.date] ? d : saveProgress(d, r.date, scores)))
            }
        } else if (scores.length >= ARCADE_HOLES) {
            const pars = r.holes.slice(0, ARCADE_HOLES).map((h) => h.par)
            const { state, isBest } = await recordArcadeRun(scores, pars)
            setArcade(state)
            setArcadeBest(isBest)
            if (isBest) celebrate(true)
        }
    }, [celebrate, updateDaily])

    const onGameEvent = useCallback((e) => {
        const r = runRef.current
        if (!r) return
        if (e.type === 'shot' || e.type === 'water') {
            setStrokes(e.strokes)
            if (e.type === 'shot') setAnnounce(`Stroke ${e.strokes}`)
            if (e.type === 'water') showToast('Splash! +1 stroke', 'bad')
            if (r.mode === 'daily') {
                // Save strokes as they happen so quitting mid-hole can't reset a bad hole.
                updateDaily((d) => (d.results[r.date] ? d
                    : { ...d, progress: { date: r.date, scores: r.scores.slice(), current: e.strokes } }))
            }
        } else if (e.type === 'lipout') showToast('Lipped out!', 'warn')
        else if (e.type === 'blade') showToast('Blocked by the windmill!', 'warn')
        else if (e.type === 'sunk') {
            const hole = r.holes[r.index]
            showToast(scoreName(e.score, hole.par), e.score < hole.par ? 'good' : 'info')
            finishHole(e.score, false)
        } else if (e.type === 'maxed') {
            showToast(`Max ${MAX_STROKES} strokes — scored ${MAXED_SCORE}`, 'bad')
            finishHole(MAXED_SCORE, true)
        }
    }, [finishHole, updateDaily, showToast])

    const nextHole = () => {
        const r = run
        const total = r.mode === 'daily' ? DAILY_HOLES : ARCADE_HOLES
        if (r.scores.length >= total) { setScreen('summary'); setHoleResult(null); return }
        const index = r.scores.length
        const holes = r.mode === 'arcade' && !r.holes[index] ? [...r.holes, arcadeHole(r.seed, index)] : r.holes
        setRun({ ...r, holes, index, startStrokes: 0 })
        setStrokes(0)
        setHoleResult(null)
    }

    const quitToIntro = () => {
        setScreen('intro')
        setRun(null)
        setHoleResult(null)
        setToast(null)
    }

    const onShare = async (text) => {
        const res = await shareText(text)
        setShareStatus(res === 'copied' ? 'Copied to clipboard' : res === 'shared' ? 'Shared!' : res === 'failed' ? 'Could not share' : '')
    }

    // ---------- render ----------
    if (!daily || !arcade) {
        return <main className="dg dg-loading" aria-busy="true"><p>Loading…</p></main>
    }

    if (screen === 'intro') {
        const streak = currentStreak(daily, today)
        const dailyStatus = todayResult
            ? `Done · ${sum(todayResult.scores)} (${formatToPar(sum(todayResult.scores) - sum(todayResult.pars))})`
            : todayProgress ? `In progress · hole ${todayProgress.scores.length + 1} of ${DAILY_HOLES}` : 'Not played yet'
        const best = arcade.best
        return (
            <main className="dg dg-intro">
                <header className="dg-topbar">
                    <button type="button" className="dg-icon-btn" onClick={() => navigate('/')} aria-label="Back to home">
                        <span aria-hidden="true">←</span>
                    </button>
                </header>
                <div className="dg-intro-body">
                    <WindmillMark />
                    <h1 className="dg-title">Putt Challenge</h1>
                    <p className="dg-sub">Drag back from the ball, let go to putt.</p>

                    <div className="dg-menu">
                        <button
                            type="button"
                            className={`dg-big-btn primary${todayResult ? ' is-done' : ''}`}
                            onClick={startDaily}
                            aria-label={`Today's 3 holes. ${dailyStatus}`}
                        >
                            <span className="dg-big-title">Today's 3 holes</span>
                            <span className="dg-big-meta">{todayResult ? '✓ ' : ''}{dailyStatus}</span>
                        </button>
                        <button type="button" className="dg-big-btn" onClick={startArcade}
                            aria-label={`Arcade. ${best ? `Best run ${formatToPar(best.toPar)}, ${best.strokes} strokes` : '9 random holes'}`}>
                            <span className="dg-big-title">Arcade</span>
                            <span className="dg-big-meta">{best ? `Best ${formatToPar(best.toPar)} · ${best.strokes} strokes` : `${ARCADE_HOLES} random holes`}</span>
                        </button>
                    </div>

                    <dl className="dg-stats">
                        <div><dt>Streak</dt><dd>{streak}{streak > 0 ? ' 🔥' : ''}</dd></div>
                        <div><dt>Best streak</dt><dd>{daily.bestStreak}</dd></div>
                        <div><dt>Days played</dt><dd>{daily.played}</dd></div>
                    </dl>
                    {todayResult && <p className="dg-countdown">New holes in <span>{formatCountdown(untilMidnight)}</span></p>}
                </div>
            </main>
        )
    }

    if (screen === 'summary' && run) {
        const pars = run.holes.slice(0, run.scores.length).map((h) => h.par)
        const total = sum(run.scores)
        const toPar = total - sum(pars)
        const isDaily = run.mode === 'daily'
        const text = isDaily ? buildShareText(run.date, run.scores, pars) : ''
        return (
            <main className="dg dg-summary">
                <header className="dg-topbar">
                    <button type="button" className="dg-icon-btn" onClick={quitToIntro} aria-label="Back to game menu">
                        <span aria-hidden="true">←</span>
                    </button>
                    <h1 className="dg-bar-title">{isDaily ? `Today · ${shortDate(run.date)}` : 'Arcade run'}</h1>
                    <span className="dg-icon-btn-spacer" />
                </header>
                <div className="dg-summary-body">
                    <p className="dg-total" aria-label={`Total ${total}, ${formatToPar(toPar)} versus par`}>
                        <span className="dg-total-num">{total}</span>
                        <span className={`dg-topar ${toPar < 0 ? 'under' : toPar > 0 ? 'over' : ''}`}>{formatToPar(toPar)}</span>
                    </p>
                    {!isDaily && arcadeBest && <p className="dg-badge">New best run!</p>}
                    <table className="dg-table">
                        <thead><tr><th scope="col">Hole</th><th scope="col">Par</th><th scope="col">Strokes</th><th scope="col"><span className="dg-sr">Result</span></th></tr></thead>
                        <tbody>
                            {run.scores.map((s, i) => (
                                <tr key={i}>
                                    <th scope="row">{i + 1}</th>
                                    <td>{pars[i]}</td>
                                    <td>{s}</td>
                                    <td><span aria-hidden="true">{scoreEmoji(s, pars[i])}</span> <span className="dg-result-name">{s === MAXED_SCORE ? 'Max' : scoreName(s, pars[i]).replace('!', '')}</span></td>
                                </tr>
                            ))}
                        </tbody>
                        <tfoot><tr><th scope="row">Total</th><td>{sum(pars)}</td><td>{total}</td><td>{formatToPar(toPar)}</td></tr></tfoot>
                    </table>

                    {isDaily ? (
                        <>
                            <dl className="dg-stats">
                                <div><dt>Streak</dt><dd>{currentStreak(daily, today)}{currentStreak(daily, today) > 0 ? ' 🔥' : ''}</dd></div>
                                <div><dt>Best streak</dt><dd>{daily.bestStreak}</dd></div>
                            </dl>
                            <button type="button" className="dg-big-btn primary" onClick={() => onShare(text)} aria-label="Share today's result">
                                <span className="dg-big-title">Share</span>
                                <span className="dg-big-meta dg-share-preview">{text}</span>
                            </button>
                            <p className="dg-status" role="status">{shareStatus}</p>
                            <p className="dg-countdown">Come back tomorrow · new holes in <span>{formatCountdown(untilMidnight)}</span></p>
                            <button type="button" className="dg-big-btn" onClick={startArcade} aria-label="Play Arcade mode">
                                <span className="dg-big-title">Play Arcade</span>
                                <span className="dg-big-meta">{arcade.best ? `Best ${formatToPar(arcade.best.toPar)}` : `${ARCADE_HOLES} random holes`}</span>
                            </button>
                        </>
                    ) : (
                        <>
                            <p className="dg-sub">Best run: {arcade.best ? `${formatToPar(arcade.best.toPar)} · ${arcade.best.strokes} strokes` : '—'}</p>
                            <button type="button" className="dg-big-btn primary" onClick={startArcade} aria-label="Start a new Arcade run">
                                <span className="dg-big-title">New run</span>
                                <span className="dg-big-meta">{ARCADE_HOLES} fresh holes</span>
                            </button>
                            <button type="button" className="dg-big-btn" onClick={quitToIntro} aria-label="Back to game menu">
                                <span className="dg-big-title">Menu</span>
                            </button>
                        </>
                    )}
                </div>
            </main>
        )
    }

    // ---------- play ----------
    const totalHoles = run.mode === 'daily' ? DAILY_HOLES : ARCADE_HOLES
    const hole = run.holes[run.index]
    const doneScores = run.scores
    const parSoFar = sum(run.holes.slice(0, doneScores.length).map((h) => h.par))
    const toParSoFar = sum(doneScores) - parSoFar
    const isLast = doneScores.length >= totalHoles
    const canvasLabel = `Hole ${run.index + 1}, par ${hole.par}. Drag back from the ball and release to putt. Keyboard: arrow keys aim and set power, Space putts.`

    return (
        <main className="dg dg-play">
            <header className="dg-topbar">
                <button type="button" className="dg-icon-btn" onClick={quitToIntro}
                    aria-label={run.mode === 'daily' ? 'Leave game. Progress is saved' : 'Quit Arcade run'}>
                    <span aria-hidden="true">✕</span>
                </button>
                <div className="dg-bar-center">
                    <h1 className="dg-bar-title">{run.mode === 'daily' ? 'Today' : 'Arcade'} · Hole {run.index + 1}/{totalHoles}</h1>
                    <p className="dg-bar-sub">{hole.name}</p>
                </div>
                <span className="dg-icon-btn-spacer" />
            </header>

            <div className="dg-chips" role="group" aria-label="Hole info">
                <span className="dg-chip"><b>Par</b> {hole.par}</span>
                <span className={`dg-chip${strokes >= MAX_STROKES - 1 ? ' warn' : ''}`}><b>Strokes</b> {strokes}/{MAX_STROKES}</span>
                <span className="dg-chip"><b>Total</b> {doneScores.length ? formatToPar(toParSoFar) : 'E'}</span>
            </div>

            <p className={`dg-hint${strokes === 0 && !holeResult ? '' : ' is-hidden'}`} aria-hidden="true">
                Drag back from the ball · release to putt
            </p>
            <div className="dg-stage">
                <GameCanvas
                    hole={hole}
                    startStrokes={run.startStrokes}
                    reducedMotion={reducedMotion}
                    onEvent={onGameEvent}
                    label={canvasLabel}
                />
                {toast && !holeResult && (
                    <div key={toast.id} className={`dg-toast is-${toast.kind}`} aria-hidden="true">{toast.text}</div>
                )}
                {holeResult && (
                    <div className="dg-overlay" role="dialog" aria-modal="false" aria-labelledby="dg-result-title">
                        <div className="dg-result">
                            <h2 id="dg-result-title">{holeResult.maxed ? 'Max strokes' : scoreName(holeResult.score, holeResult.par)}</h2>
                            <p>{holeResult.maxed ? `Scored ${MAXED_SCORE}` : `${holeResult.score} stroke${holeResult.score === 1 ? '' : 's'}`} · par {holeResult.par}</p>
                            <button type="button" className="dg-big-btn primary" onClick={nextHole} autoFocus
                                aria-label={isLast ? 'See results' : `Next hole, hole ${doneScores.length + 1}`}>
                                <span className="dg-big-title">{isLast ? 'See results' : 'Next hole →'}</span>
                            </button>
                        </div>
                    </div>
                )}
            </div>

            <Scorecard holes={run.holes} scores={doneScores} total={totalHoles} current={holeResult ? -1 : run.index} />
            <p className="dg-sr" aria-live="polite">{announce}</p>
        </main>
    )
}
