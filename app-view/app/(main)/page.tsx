import Image from "next/image";
import Link from "next/link";
import {
  DailyScreen,
  LeaderboardScreen,
  MapScreen,
  PhoneFrame,
  ScorecardScreen,
} from "@/components/landing_phone/landing_phone";
import { Section } from "@/components/section/section";
import { SnowLayer } from "@/components/snow_layer/snow_layer";
import { GUIDES } from "@/guides";
import AppleLogo from "@/public/app_view/apple_logo.svg";
import styles from "./page.module.css";

/**
 * FAQ is the single source of truth. The visible <details> list below AND the
 * FAQPage JSON-LD are both rendered from this array, so they stay byte-identical.
 * WARNING: if you edit the wording, you are updating both the visible copy and
 * the schema in one shot, and that is intentional. Do NOT hand-edit the schema.
 */
type FaqItem = {
  q: string;
  a: string;
  learnMore?: { href: string; label: string };
};

const FAQ: readonly FaqItem[] = [
  {
    q: "Is it free?",
    a: "Yeah, free on iPhone and free in the browser. On the iPhone version, a small ad banner shows up on a couple of screens to keep the servers running. No paywalls, no upsell.",
  },
  {
    q: "Do I need an account?",
    a: "Nope. Guest mode saves everything on your phone. Make an account only if you want your games and player stats to follow you between the app and the web.",
    learnMore: { href: "/guides/how-to-score-mini-golf", label: "How the app scores each round" },
  },
  {
    q: "Does it work without internet?",
    a: "Yes. Start and finish a whole round in airplane mode. If you are signed in, the scores sync back up next time you get bars.",
  },
  {
    q: "How many players can I add?",
    a: "As many as you want. I have run it with twelve at a birthday party and nothing broke.",
  },
  {
    q: "Can I set the number of holes?",
    a: "Yes. Pick any hole count when you set up the course, and the app remembers the course name for next time.",
    learnMore: { href: "/guides/mini-golf-rules", label: "How mini golf scoring works" },
  },
  {
    q: "Does it keep track of wins across games?",
    a: "Yes. Every player has a win count that carries over, so the ongoing family championship has receipts.",
  },
  {
    q: "Any tips for planning a mini golf birthday?",
    a: "Two big ones: keep groups to four so the pace stays fun, and let one kid per group hold the phone so nobody argues over whose turn it is to tap. There is a full playbook in the guide.",
    learnMore: { href: "/guides/mini-golf-birthday-party-ideas", label: "Birthday party playbook" },
  },
];

const HOW_IT_WORKS = [
  {
    step: "01",
    emoji: "👥",
    title: "Add everyone playing",
    body: "Type in the names. Two friends or the whole birthday party, up to you.",
  },
  {
    step: "02",
    emoji: "⛳",
    title: "Tap in each hole",
    body: "Big +/− buttons for the score. Big enough to hit while someone is arguing about their 7.",
  },
  {
    step: "03",
    emoji: "🏆",
    title: "See who won",
    body: "Confetti at the end, plus a running win tally so nobody forgets who the family champ is.",
  },
];

/** Honest, checkable facts. Used in the hero pills and the scrolling band. */
const HERO_PILLS = ["Free, no paywall", "No account needed", "Any number of players", "iPhone & web"];

const MARQUEE_FACTS = [
  "Free on iPhone and web",
  "No account needed",
  "Works with zero bars",
  "Any number of players",
  "3 new holes every day",
  "Courses near you",
  "Weekly course leaderboards",
  "Picks up where you left off",
];

type FeatureRow = {
  id: string;
  eyebrow: string;
  title: string;
  body: string;
  points: string[];
  cta?: { href: string; label: string };
  phone: React.ReactNode;
  phoneLabel: string;
  accent: "teal" | "sunset" | "red" | "gold";
};

const FEATURE_ROWS: FeatureRow[] = [
  {
    id: "live-scorecard",
    eyebrow: "Live group scorecard",
    title: "Everyone keeps score on their own phone",
    body: "Start a round, tap Share, and read out the 6-character code. Friends type it under Join a game and the same scorecard shows up on their phones, updating as anyone taps in a score.",
    points: ["One shared card, no passing the phone around", "Friends join with a code or a link", "The host signs in so the game can stay online"],
    phone: <ScorecardScreen />,
    phoneLabel: "Live scorecard with a join code and four players' scores",
    accent: "teal",
  },
  {
    id: "daily",
    eyebrow: "Putt Challenge",
    title: "3 new holes every day, plus Arcade",
    body: "A top-down putting game right in the app. Everyone gets the same three holes each day, so you can compare scores with friends. Keep a streak going, share your result, or play a 9-hole Arcade run whenever you want.",
    points: ["Same daily holes for everyone", "Streak and best streak", "Share your score as emoji squares"],
    cta: { href: "/web/daily", label: "Play today's 3 holes" },
    phone: <DailyScreen />,
    phoneLabel: "Daily putting game showing a hole, the stroke count and a streak",
    accent: "sunset",
  },
  {
    id: "courses",
    eyebrow: "Find courses near you",
    title: "A map of real mini golf courses",
    body: "Open the map to see mini golf courses around you, with opening hours when the course lists them, one-tap directions and ratings from other players. Tap Play here to start a round with the course already filled in.",
    points: ["Course data from OpenStreetMap", "Hours, directions and community stars", "Start a round from the map"],
    cta: { href: "/web/courses?tab=near", label: "Open the course map" },
    phone: <MapScreen />,
    phoneLabel: "Map with mini golf course pins and a course card with hours and directions",
    accent: "red",
  },
  {
    id: "leaderboards",
    eyebrow: "Course leaderboards",
    title: "Bragging rights for every course",
    body: "Each course has its own leaderboard. Check this week's best rounds or the all-time list before you play, then try to get your name on it.",
    points: ["This week and all-time boards", "Per course, so it is your local rivalry", "Check it before you tee off"],
    phone: <LeaderboardScreen />,
    phoneLabel: "Course leaderboard with This week selected",
    accent: "gold",
  },
];

const BASICS = [
  {
    emoji: "🆓",
    title: "Free",
    body: "Free on iPhone and in the browser. No paywalls, no upsell.",
  },
  {
    emoji: "🚀",
    title: "No account needed",
    body: "Guest mode saves everything on your phone. Sign in only if you want history across devices.",
  },
  {
    emoji: "✈️",
    title: "Works offline",
    body: "Play a full round on airplane mode. Scores sync later if you are signed in.",
  },
  {
    emoji: "👨‍👩‍👧",
    title: "Any number of players",
    body: "No player cap. Two friends or a party of twelve, both work.",
  },
  {
    emoji: "↩️",
    title: "Picks up where you left off",
    body: "Closed the app mid-round? Open it again and the game is right where you left it.",
  },
  {
    emoji: "📊",
    title: "Wins that stick around",
    body: "Every player has a running win count. The family rivalry finally has receipts.",
  },
];

const APP_STORE_URL = "https://apps.apple.com/app/id6755137607";

function faqJsonLd() {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQ.map((item) => ({
      "@type": "Question",
      name: item.q,
      acceptedAnswer: {
        "@type": "Answer",
        text: item.a,
      },
    })),
  };
}

function appJsonLd() {
  return {
    "@context": "https://schema.org",
    "@type": "MobileApplication",
    name: "Mini Golf Score Tracker",
    operatingSystem: "iOS",
    applicationCategory: "SportsApplication",
    downloadUrl: APP_STORE_URL,
    url: "https://minigolfscoretracker.com/",
    offers: {
      "@type": "Offer",
      price: "0",
      priceCurrency: "USD",
    },
    author: {
      "@type": "Person",
      name: "Mohammad Zayed",
    },
  };
}

function AppStoreBadge() {
  return (
    <a
      href={APP_STORE_URL}
      className={styles.appStoreBadge}
      target="_blank"
      rel="noopener"
      aria-label="Download on the App Store"
    >
      <AppleLogo width={22} height={22} aria-hidden="true" />
      <span className={styles.appStoreText}>
        <small>Download on the</small>
        App Store
      </span>
    </a>
  );
}

export default function Page() {
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(appJsonLd()) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(faqJsonLd()) }}
      />

      <SnowLayer />

      <div className={styles.aboveSnow}>
        {/* Hero */}
        <section className={styles.heroWrap} aria-labelledby="hero-title">
          <div className={styles.heroCard} data-snow-pile>
            <div className={styles.heroGlow} aria-hidden="true" />
            <div className={styles.heroCopy}>
              <div className={styles.brandRow}>
                <Image
                  src="/windmill-logo.svg"
                  alt=""
                  width={56}
                  height={56}
                  className={styles.brandLogo}
                />
                <span className={styles.brandName}>Mini Golf Score Tracker</span>
              </div>
              <h1 id="hero-title" className={styles.heroTitle}>
                Keep score without the golf pencil
              </h1>
              <p className={styles.heroSubtitle}>
                Add everyone playing, tap in each hole, and watch the leaderboard
                update as you go. Free on iPhone and web. Works when the course
                has zero bars.
              </p>
              <div className={styles.heroActions}>
                <a href="/web/" className={styles.primaryCta}>
                  Start a scorecard, free
                </a>
                <AppStoreBadge />
              </div>
              <ul className={styles.pills} aria-label="Highlights">
                {HERO_PILLS.map((pill) => (
                  <li key={pill}>{pill}</li>
                ))}
              </ul>
              <div className={styles.dailyCard}>
                <div>
                  <span className={styles.dailyTag}>New every day</span>
                  <p className={styles.dailyText}>
                    3 fresh holes, the same for everyone.
                  </p>
                </div>
                <a href="/web/daily" className={styles.dailyButton}>
                  Play today&apos;s 3 holes
                </a>
              </div>
            </div>

            <div className={styles.heroPhones}>
              <span className={`${styles.floater} ${styles.floatBall}`} aria-hidden="true" />
              <span className={`${styles.floater} ${styles.floatFlag}`} aria-hidden="true">⛳</span>
              <span className={`${styles.floater} ${styles.floatStar}`} aria-hidden="true">★</span>
              <PhoneFrame
                className={`${styles.heroPhone} ${styles.heroPhoneLeft}`}
                label="Course map screen"
              >
                <MapScreen />
              </PhoneFrame>
              <PhoneFrame
                className={`${styles.heroPhone} ${styles.heroPhoneRight}`}
                label="Daily putting game screen"
              >
                <DailyScreen />
              </PhoneFrame>
              <PhoneFrame
                className={`${styles.heroPhone} ${styles.heroPhoneCenter}`}
                label="Live group scorecard screen"
              >
                <ScorecardScreen />
              </PhoneFrame>
            </div>
          </div>
        </section>

        {/* Scrolling facts band */}
        <div className={styles.marquee} aria-label="What you get">
          <ul className={styles.marqueeTrack}>
            {[...MARQUEE_FACTS, ...MARQUEE_FACTS].map((fact, i) => (
              <li key={i} aria-hidden={i >= MARQUEE_FACTS.length ? true : undefined}>
                <span className={styles.marqueeDot} aria-hidden="true" />
                {fact}
              </li>
            ))}
          </ul>
        </div>

        {/* Feature rows */}
        <Section navigationAnchor="features" title="Everything for a round, and between rounds">
          <div className={styles.featureRows}>
            {FEATURE_ROWS.map((row, i) => (
              <article
                key={row.id}
                id={row.id}
                className={`${styles.featureRow} ${i % 2 ? styles.featureRowFlip : ""} ${styles[row.accent]}`}
              >
                <div className={styles.featureCopy}>
                  <span className={styles.eyebrow}>{row.eyebrow}</span>
                  <h3 className={styles.featureRowTitle}>{row.title}</h3>
                  <p className={styles.featureRowBody}>{row.body}</p>
                  <ul className={styles.checkList}>
                    {row.points.map((point) => (
                      <li key={point}>{point}</li>
                    ))}
                  </ul>
                  {row.cta && (
                    <a href={row.cta.href} className={styles.textCta}>
                      {row.cta.label} →
                    </a>
                  )}
                </div>
                <div className={styles.featureStage}>
                  <div className={styles.stageBlob} aria-hidden="true" />
                  <PhoneFrame className={styles.featurePhone} label={row.phoneLabel}>
                    {row.phone}
                  </PhoneFrame>
                </div>
              </article>
            ))}
          </div>
        </Section>

        <Section navigationAnchor="how-it-works" title="How a round goes">
          <div className={styles.stepsGrid}>
            {HOW_IT_WORKS.map((step) => (
              <article key={step.step} className={styles.stepCard}>
                <div className={styles.stepNumber}>{step.step}</div>
                <div className={styles.stepEmoji} aria-hidden="true">
                  {step.emoji}
                </div>
                <h3 className={styles.stepTitle}>{step.title}</h3>
                <p className={styles.stepBody}>{step.body}</p>
              </article>
            ))}
          </div>
        </Section>

        <Section navigationAnchor="basics" title="The basics, done right">
          <div className={styles.featuresGrid}>
            {BASICS.map((feature) => (
              <article key={feature.title} className={styles.featureCard}>
                <div className={styles.featureEmoji} aria-hidden="true">
                  {feature.emoji}
                </div>
                <h3 className={styles.featureTitle}>{feature.title}</h3>
                <p className={styles.featureBody}>{feature.body}</p>
              </article>
            ))}
          </div>
        </Section>

        <Section navigationAnchor="why" title="Why it exists">
          <div className={styles.mission}>
            <Image src="/windmill-logo.svg" alt="" width={96} height={96} className={styles.missionLogo} />
            <div>
              <p>
                Mini golf is supposed to be the easy, silly part of the day. The
                tiny pencil, the soggy card and the argument over who wrote down
                what were the only parts that were not fun.
              </p>
              <p>
                So this app does the adding up, keeps everyone on the same card,
                and gives you a reason to putt a few holes on the days you are
                not at the course. It is made by an independent developer,
                Mohammad Zayed, and it stays free.
              </p>
            </div>
          </div>
        </Section>

        <Section navigationAnchor="guides" title="Planning a round or a party?">
          <p className={styles.guidesLead}>
            Quick guides for the questions people search before a round.
          </p>
          <div className={styles.guidesGrid}>
            {GUIDES.map((guide) => (
              <Link
                key={guide.slug}
                href={`/guides/${guide.slug}`}
                className={styles.guideCard}
              >
                <h3 className={styles.guideTitle}>{guide.title}</h3>
                <p className={styles.guideBlurb}>{guide.cardBlurb}</p>
                <span className={styles.guideArrow} aria-hidden="true">
                  Read →
                </span>
              </Link>
            ))}
          </div>
        </Section>

        <Section navigationAnchor="faq" title="Questions people ask before downloading">
          <div className={styles.faqList}>
            {FAQ.map((item) => (
              <details key={item.q} className={styles.faqItem}>
                <summary className={styles.faqQuestion}>{item.q}</summary>
                <p className={styles.faqAnswer}>{item.a}</p>
                {item.learnMore && (
                  <p className={styles.faqLearnMore}>
                    <Link href={item.learnMore.href}>
                      Learn more: {item.learnMore.label} →
                    </Link>
                  </p>
                )}
              </details>
            ))}
          </div>
        </Section>

        <Section paddingTop={80} paddingBottom={160}>
          <div className={styles.finalCta}>
            <Image src="/windmill-logo.svg" alt="" width={72} height={72} className={styles.finalLogo} />
            <h2 className={styles.finalCtaTitle}>Grab it before your next round</h2>
            <p className={styles.finalCtaSubtitle}>
              Free download. First hole in about a minute.
            </p>
            <div className={styles.finalCtaActions}>
              <a href="/web/" className={styles.primaryCta}>
                Start a scorecard, free
              </a>
              <AppStoreBadge />
            </div>
          </div>
        </Section>
      </div>
    </>
  );
}
