import styles from "./landing_phone.module.css";

/**
 * HTML-drawn iPhone frames with simplified versions of the app's real screens,
 * for the marketing landing page. All names and numbers inside are sample data.
 */

interface PhoneFrameProps {
  /** Describes the screen for screen readers. */
  label: string;
  children: React.ReactNode;
  className?: string;
}

export function PhoneFrame({ label, children, className }: PhoneFrameProps) {
  return (
    <figure className={`${styles.phone} ${className ?? ""}`} role="img" aria-label={label}>
      <div className={styles.screen} aria-hidden="true">
        <div className={styles.statusBar}>
          <span>9:41</span>
          <span className={styles.island} />
          <span className={styles.statusIcons}>
            <i />
            <i />
            <i />
          </span>
        </div>
        {children}
      </div>
    </figure>
  );
}

const PLAYERS = [
  { name: "Ava", color: "#f59e0b", holes: [2, 3, 2, 1, 3], total: 11 },
  { name: "Leo", color: "#14b8a6", holes: [3, 2, 2, 2, 3], total: 12 },
  { name: "Mia", color: "#e63946", holes: [2, 4, 3, 2, 2], total: 13 },
  { name: "Sam", color: "#818cf8", holes: [4, 3, 2, 3, 3], total: 15 },
];

/** The live group scorecard: a hole-by-hole grid with a join code banner. */
export function ScorecardScreen() {
  return (
    <div className={styles.body}>
      <div className={styles.appBar}>
        <span className={styles.appBarTitle}>Saturday round</span>
        <span className={styles.liveDot}>Live</span>
      </div>
      <div className={styles.codeBanner}>
        <span className={styles.codeLabel}>Join code</span>
        <span className={styles.code}>
          {"KQ7MZP".split("").map((c, i) => (
            <b key={i}>{c}</b>
          ))}
        </span>
      </div>
      <div className={styles.grid}>
        <div className={`${styles.gridRow} ${styles.gridHead}`}>
          <span />
          {[1, 2, 3, 4, 5].map((h) => (
            <span key={h}>{h}</span>
          ))}
          <span>Tot</span>
        </div>
        {PLAYERS.map((p) => (
          <div key={p.name} className={styles.gridRow}>
            <span className={styles.gridName}>
              <i style={{ background: p.color }} />
              {p.name}
            </span>
            {p.holes.map((s, i) => (
              <span key={i} className={s === 1 ? styles.ace : undefined}>
                {s}
              </span>
            ))}
            <span className={styles.gridTotal}>{p.total}</span>
          </div>
        ))}
      </div>
      <div className={styles.leaderCard}>
        <span className={styles.leaderTrophy}>🏆</span>
        <span>
          <b>Ava leads</b> by 1 after 5 holes
        </span>
      </div>
      <div className={styles.players}>
        {PLAYERS.map((p) => (
          <span key={p.name} style={{ background: p.color }}>
            {p.name[0]}
          </span>
        ))}
        <small>4 phones on this card</small>
      </div>
      <div className={styles.holeCard}>
        <span className={styles.holeCardTitle}>Hole 6</span>
        <div className={styles.stepper}>
          <span>−</span>
          <b>2</b>
          <span>+</span>
        </div>
      </div>
    </div>
  );
}

/** The daily putting game: a top-down hole with the streak below. */
export function DailyScreen() {
  return (
    <div className={`${styles.body} ${styles.dailyBody}`}>
      <div className={styles.appBar}>
        <span className={styles.appBarTitle}>Today · Hole 2 of 3</span>
      </div>
      <div className={styles.course}>
        <div className={styles.fairway} />
        <div className={styles.bumper} />
        <div className={styles.cup} />
        <div className={styles.flagPole} />
        <div className={styles.flag} />
        <div className={styles.aimLine} />
        <div className={styles.ball} />
      </div>
      <dl className={styles.stats}>
        <div>
          <dt>Strokes</dt>
          <dd>3</dd>
        </div>
        <div>
          <dt>Streak</dt>
          <dd>6 🔥</dd>
        </div>
        <div>
          <dt>Par</dt>
          <dd>2</dd>
        </div>
      </dl>
      <div className={styles.shareRow}>
        <span>⛳ 🟩 🟨 ⬜</span>
        <b>Share</b>
      </div>
    </div>
  );
}

/** Find courses near you: a map with pins and one course card. */
export function MapScreen() {
  return (
    <div className={`${styles.body} ${styles.mapBody}`}>
      <div className={styles.map}>
        <div className={styles.road} />
        <div className={`${styles.road} ${styles.roadB}`} />
        <div className={styles.park} />
        <div className={styles.water} />
        <span className={styles.pin} style={{ left: "22%", top: "26%" }} />
        <span className={`${styles.pin} ${styles.pinActive}`} style={{ left: "58%", top: "40%" }} />
        <span className={styles.pin} style={{ left: "72%", top: "18%" }} />
        <span className={styles.pin} style={{ left: "34%", top: "62%" }} />
        <span className={styles.youDot} style={{ left: "44%", top: "50%" }} />
      </div>
      <div className={styles.courseSheet}>
        <span className={styles.sheetGrabber} />
        <span className={styles.sheetTitle}>Windmill Greens</span>
        <span className={styles.sheetMeta}>
          <span className={styles.stars}>★★★★★</span> 4.6 · 1.2 mi
        </span>
        <span className={styles.sheetOpen}>Open now</span>
        <div className={styles.sheetButtons}>
          <b>Directions</b>
          <span>Play here</span>
        </div>
      </div>
    </div>
  );
}

const BOARD = [
  { name: "Ava", score: 41, date: "Sat" },
  { name: "Jordan", score: 43, date: "Sun" },
  { name: "Leo", score: 44, date: "Fri" },
  { name: "Priya", score: 47, date: "Sat" },
  { name: "Sam", score: 49, date: "Wed" },
];

/** Course leaderboard with the This week / All time switch. */
export function LeaderboardScreen() {
  return (
    <div className={styles.body}>
      <div className={styles.appBar}>
        <span className={styles.appBarTitle}>Windmill Greens</span>
      </div>
      <div className={styles.segmented}>
        <b>This week</b>
        <span>All time</span>
      </div>
      <ol className={styles.board}>
        {BOARD.map((row, i) => (
          <li key={row.name} className={i === 0 ? styles.boardTop : undefined}>
            <span className={styles.boardRank}>{i === 0 ? "🏆" : i + 1}</span>
            <span className={styles.boardName}>{row.name}</span>
            <span className={styles.boardRounds}>{row.date}</span>
            <span className={styles.boardScore}>{row.score}</span>
          </li>
        ))}
      </ol>
      <div className={styles.holeCard}>
        <span className={styles.holeCardTitle}>18 holes · lowest total wins</span>
      </div>
    </div>
  );
}
