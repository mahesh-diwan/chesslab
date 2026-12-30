import { useEffect, useRef, useState } from "react";
import GameReview from "./components/GameReview";
import Puzzles from "./components/ChessPuzzel";
import PlayEngine from "./components/PlayEngine";
import Lab from "./components/Lab";
import { BrandMark, IconLab, IconPlay, IconPuzzles, IconReview } from "./components/RailIcons";
import { createEngineClient } from "./engine/stockfish";
import {
  applyGamificationEvent,
  CIRCUIT_REWARD_XP,
  defaultGamificationState,
  nextRank,
  normalizeGamificationState,
  rankForLevel,
  RANKS,
  xpIntoLevel,
  XP_GUIDE,
  XP_PER_LEVEL,
} from "./services/gamification";
import { loadGamification, saveGamification } from "./services/storage";
import "./App.css";

const TABS = [
  {
    key: "review",
    idx: "01",
    label: "Game Review",
    short: "Review",
    icon: IconReview,
    accent: "var(--arc-cyan)",
    title: "Review every move.",
    lead: "Load a game. Stockfish grades each move and surfaces the ones to fix.",
    specs: [
      ["Engine", "Stockfish 19 Lite"],
      ["Depth", "12 · 16 · verified"],
      ["Source", "Chess.com · PGN"],
      ["Verdicts", "Eleven move classes"],
    ],
    note: "Analysis runs locally in your browser.",
  },
  {
    key: "puzzles",
    idx: "02",
    label: "Puzzles",
    short: "Puzzles",
    icon: IconPuzzles,
    accent: "var(--arc-pink)",
    title: "Train your mistakes.",
    lead: "Drill positions from your own games. Repeat until the right move sticks.",
    specs: [
      ["Source", "Your own games"],
      ["Modes", "Mistake deck · Spot blunder"],
      ["Task", "Best move"],
      ["Memory", "Spaced practice"],
    ],
    note: "Mistakes are saved after a review.",
  },
  {
    key: "play",
    idx: "03",
    label: "Play Engine",
    short: "Play",
    icon: IconPlay,
    accent: "var(--arc-violet)",
    title: "Play Stockfish.",
    lead: "Pick a side and rating. Finish the game, then send it to review.",
    specs: [
      ["Opponent", "Stockfish 19 Lite"],
      ["Ratings", "1320 – 2400"],
      ["Promotion", "Queen · rook · bishop · knight"],
      ["Finish", "Auto-review"],
    ],
    note: "Engine search runs on this device.",
  },
  {
    key: "lab",
    idx: "04",
    label: "Lab",
    short: "Lab",
    icon: IconLab,
    accent: "var(--arc-gold)",
    title: "Analyse any position.",
    lead: "Edit the board, run engine lines, and copy the FEN or link.",
    specs: [
      ["Engine", "Stockfish 19 Lite"],
      ["Mode", "Analyse · Edit"],
      ["Position", "FEN · board"],
      ["Export", "FEN · PGN · link"],
    ],
    note: "A free board for study positions.",
  },
];

function initialTab() {
  if (typeof window !== "undefined" && window.location.hash.startsWith("#fen=")) {
    return "lab";
  }
  return "review";
}

export default function App() {
  const [activeTab, setActiveTab] = useState(initialTab);
  const [analysis, setAnalysis] = useState(null);
  const [gameMeta, setGameMeta] = useState(null);
  const [pgn, setPgn] = useState("");
  const [autoReview, setAutoReview] = useState(null);
  const [engineClient, setEngineClient] = useState(null);
  const [puzzlesMode, setPuzzlesMode] = useState("mistakes");
  const [gamification, setGamification] = useState(() => defaultGamificationState());
  const [lastReward, setLastReward] = useState(null);
  const [showProgress, setShowProgress] = useState(false);
  const gamificationRef = useRef(gamification);

  useEffect(() => {
    const instance = createEngineClient();
    setEngineClient(instance);
    return () => {
      instance.terminate();
    };
  }, []);

  useEffect(() => {
    let alive = true;
    loadGamification()
      .then((saved) => {
        if (!alive || !saved) return;
        const normalized = normalizeGamificationState(saved, new Date());
        gamificationRef.current = normalized;
        setGamification(normalized);
        saveGamification(normalized).catch(() => {});
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  function onGameEvent(event) {
    const prev = gamificationRef.current;
    const { state, reward } = applyGamificationEvent(prev, event, new Date());
    gamificationRef.current = state;
    setGamification(state);
    saveGamification(state).catch(() => {});
    if (reward.totalXp > 0) {
      const at = Date.now();
      setLastReward({ ...reward, at });
      setTimeout(() => setLastReward((r) => (r && r.at === at ? null : r)), 2600);
    }
  }

  const tab = TABS.find((t) => t.key === activeTab) ?? TABS[0];

  return (
    <div className="app" data-tab={tab.key} style={{ "--accent": tab.accent }}>
      <aside className="rail-nav" aria-label="Primary">
        <a className="rail-brand" href="#top" aria-label="ChessLab home">
          <BrandMark />
          <span className="rail-brand__name">ChessLab</span>
        </a>
        <div className="rail-tabs" role="tablist" aria-label="Workspace">
          {TABS.map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.key;
            return (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={active}
                aria-current={active ? "page" : undefined}
                className={`rail-tab${active ? " is-active" : ""}`}
                onClick={() => setActiveTab(t.key)}
                title={t.label}
              >
                <span className="rail-tab__icon">
                  <Icon />
                </span>
                <span className="rail-tab__idx">{t.idx}</span>
                <span className="rail-tab__label">{t.short}</span>
              </button>
            );
          })}
        </div>
        <div className="rail-foot" title="Stockfish 19 Lite worker">
          <span className={`engine-dot${engineClient ? " is-ready" : ""}`} aria-hidden="true" />
          <span className="rail-foot__text">SF 19</span>
        </div>
      </aside>

      <div className="app-main">
        <header className="top">
          <div className="top-in shell">
            <a className="brand" href="#top" aria-label="ChessLab home">
              <BrandMark />
              <span className="brand-name">ChessLab</span>
              <span className="brand-tag">Mistake Trainer</span>
            </a>
            <div className="top-meta" title="Stockfish 19 Lite worker">
              <span className={`engine-dot${engineClient ? " is-ready" : ""}`} aria-hidden="true" />
              <span className="meta-wide">STOCKFISH 19 · LOCAL</span>
              <span className="regmark" aria-hidden="true" />
            </div>
          </div>
        </header>

        <div className="arcade-hud shell" aria-label="Player progress">
          <section className="arcade-player">
            <div
              className="arcade-avatar"
              aria-hidden="true"
              style={{ "--rank-tint": rankForLevel(gamification.level).tint }}
            >
              <span className="arcade-avatar__glyph">{rankForLevel(gamification.level).icon}</span>
              <span className="arcade-avatar__lvl">{gamification.level}</span>
            </div>
            <div className="arcade-player__body">
              <span className="arcade-player__rank">
                {rankForLevel(gamification.level).title}
                <span className="arcade-player__sep">·</span>
                LVL {gamification.level}
              </span>
              <div className="arcade-xp">
                <div
                  className="arcade-xp__bar"
                  role="progressbar"
                  aria-label="Level progress"
                  aria-valuemin={0}
                  aria-valuemax={XP_PER_LEVEL}
                  aria-valuenow={xpIntoLevel(gamification.xp)}
                >
                  <span style={{ width: `${(xpIntoLevel(gamification.xp) / XP_PER_LEVEL) * 100}%` }} />
                </div>
                <span className="arcade-xp__label">
                  {xpIntoLevel(gamification.xp)}/{XP_PER_LEVEL} XP
                </span>
              </div>
              <span className="arcade-player__next">
                {XP_PER_LEVEL - xpIntoLevel(gamification.xp)} XP to LVL {gamification.level + 1}
                {nextRank(gamification.level)
                  ? ` · ${nextRank(gamification.level).icon} ${nextRank(gamification.level).title} at LVL ${nextRank(gamification.level).level}`
                  : " · top rank"}
              </span>
            </div>
          </section>

          <section className="arcade-streak" title="Daily training streak">
            <span className="arcade-streak__flame" aria-hidden="true">🔥</span>
            <div>
              <strong className="arcade-streak__num">{gamification.streakDays}</strong>
              <span className="arcade-streak__label">
                {gamification.streakDays === 1 ? "day streak" : "day streak"}
              </span>
              <span className="arcade-streak__hint">
                {gamification.streakDays > 0 ? "Keep it alive today" : "Train today to start"}
              </span>
            </div>
          </section>

          <section className="arcade-quest">
            <div className="arcade-quest__top">
              <span className="arcade-quest__k">DAILY QUEST</span>
              <span className="arcade-quest__reward">+{gamification.quest.rewardXp} XP</span>
            </div>
            <p className="arcade-quest__label">{gamification.quest.label}</p>
            <div className="arcade-pips" aria-hidden="true">
              {Array.from({ length: gamification.quest.target }).map((_, i) => (
                <span key={i} className={i < gamification.quest.progress ? "is-on" : ""} />
              ))}
            </div>
            <span className="arcade-quest__sub">
              {gamification.quest.claimed
                ? "Quest complete! Come back tomorrow"
                : `${gamification.quest.progress}/${gamification.quest.target} · solve or retry mistakes`}
            </span>
          </section>

          <button
            type="button"
            className={`arcade-progress-toggle${showProgress ? " is-open" : ""}`}
            aria-expanded={showProgress}
            aria-controls="arcade-progress-panel"
            onClick={() => setShowProgress((v) => !v)}
          >
            <span className="arcade-progress-toggle__k">Stats</span>
            <span className="arcade-progress-toggle__v">{gamification.xp}</span>
            <span className="arcade-progress-toggle__unit">XP</span>
          </button>

          {showProgress ? (
            <section className="arcade-progress-panel" id="arcade-progress-panel">
              <div className="arcade-stats">
                <div className="arcade-stat">
                  <span className="arcade-stat__k">Puzzles solved</span>
                  <strong className="arcade-stat__v">{gamification.stats.puzzlesCorrect}</strong>
                </div>
                <div className="arcade-stat">
                  <span className="arcade-stat__k">Mistakes fixed</span>
                  <strong className="arcade-stat__v">{gamification.stats.mistakesFixed}</strong>
                </div>
                <div className="arcade-stat">
                  <span className="arcade-stat__k">Games reviewed</span>
                  <strong className="arcade-stat__v">{gamification.stats.gamesAnalyzed}</strong>
                </div>
                <div className="arcade-stat">
                  <span className="arcade-stat__k">Arena battles</span>
                  <strong className="arcade-stat__v">{gamification.stats.gamesCompleted}</strong>
                </div>
              </div>

              <div className="arcade-guide">
                <span className="arcade-guide__title">How to earn XP</span>
                <ul className="arcade-guide__list">
                  {XP_GUIDE.map((g) => (
                    <li key={g.key}>
                      <span>{g.label}</span>
                      <strong>+{g.xp} XP</strong>
                    </li>
                  ))}
                  <li>
                    <span>Complete daily quest</span>
                    <strong>+{gamification.quest.rewardXp} XP</strong>
                  </li>
                </ul>
              </div>

              <div className="arcade-ranks" aria-label="Rank ladder">
                <span className="arcade-guide__title">Rank ladder</span>
                <ol className="arcade-ranks__list">
                  {RANKS.map((r) => (
                    <li
                      key={r.title}
                      className={gamification.level >= r.level ? "is-reached" : ""}
                      style={{ "--rank-tint": r.tint }}
                    >
                      <span aria-hidden="true">{r.icon}</span>
                      <b>{r.title}</b>
                      <em>LVL {r.level}</em>
                    </li>
                  ))}
                </ol>
              </div>
            </section>
          ) : null}

          {lastReward ? (
            <div className="arcade-toast" role="status">
              <span className="arcade-toast__xp">+{lastReward.totalXp} XP</span>
              {lastReward.questCompleted ? <span className="arcade-toast__tag">QUEST CLEAR!</span> : null}
              {lastReward.circuitCompleted ? <span className="arcade-toast__tag arcade-toast__tag--circuit">CIRCUIT CLEAR!</span> : null}
              {lastReward.leveledUp ? <span className="arcade-toast__tag arcade-toast__tag--level">LEVEL UP!</span> : null}
            </div>
          ) : null}
        </div>

        {(() => {
          const daily = gamification.daily;
          const circuit = [
            { key: "review", label: "Review a game", hint: daily.reviewed ? "Logged" : "Analyze", done: daily.reviewed, tab: "review" },
            { key: "tactics", label: "Solve 3 tactics", hint: `${daily.tactics}/3`, done: daily.tactics >= 3, tab: "puzzles" },
            { key: "arena", label: "Finish an arena game", hint: daily.arena ? "Logged" : "Play", done: daily.arena, tab: "play" },
          ];
          const doneCount = circuit.filter((step) => step.done).length;
          return (
            <section
              className={`daily-circuit shell${daily.circuitClaimed ? " is-cleared" : ""}`}
              aria-label="Daily circuit"
            >
              <div className="daily-circuit__head">
                <span className="daily-circuit__k">Daily Circuit</span>
                <span className="daily-circuit__count">{doneCount}/3</span>
                <span className="daily-circuit__reward">
                  {daily.circuitClaimed ? "CLEARED · BACK TOMORROW" : `CLEAR FOR +${CIRCUIT_REWARD_XP} XP`}
                </span>
              </div>
              <ol className="daily-circuit__track">
                {circuit.map((step, i) => (
                  <li key={step.key} className={`daily-circuit__item${step.done ? " is-done" : ""}`}>
                    <button
                      type="button"
                      className="daily-circuit__step"
                      onClick={() => {
                        if (step.key === "tactics") setPuzzlesMode("mistakes");
                        setActiveTab(step.tab);
                      }}
                      title={`Go to ${step.label}`}
                    >
                      <span className="daily-circuit__node" aria-hidden="true">{step.done ? "✓" : `0${i + 1}`}</span>
                      <span className="daily-circuit__text">
                        <b>{step.label}</b>
                        <em>{step.hint}</em>
                      </span>
                    </button>
                  </li>
                ))}
              </ol>
            </section>
          );
        })()}

        <main id="top">
          <section className="hero">
            <div className="hero-in shell" key={tab.key}>
              <div className="hero-main">
                <div className="hero-kicker">
                  <span className="eyebrow">
                    {tab.idx} / {tab.label}
                  </span>
                  <span className="hero-kicker__line" aria-hidden="true" />
                  <span className="hero-kicker__tag">local engine / your games</span>
                </div>
                <div className="hero-title-wrap">
                  <span className="hero-ghost" aria-hidden="true">{tab.idx}</span>
                  <h1 className="hero-title">{tab.title}</h1>
                </div>
                <p className="hero-lead">{tab.lead}</p>
                <div className="hero-chips" aria-hidden="true">
                  <span className="hero-chip is-sun">analyze</span>
                  <span className="hero-chip is-jade">drill</span>
                  <span className="hero-chip is-lapis">play</span>
                  <span className="hero-chip is-amber">study</span>
                </div>
              </div>

              <aside className="hero-side" aria-label="Specifications">
                <div className="hero-side__head">
                  <span className="micro">Specimen</span>
                  <span className="regmark" aria-hidden="true" />
                </div>
                <div className="hero-specs">
                  {tab.specs.map(([k, v]) => (
                    <div className="spec" key={k}>
                      <span className="spec__k">{k}</span>
                      <span className="spec__lead" aria-hidden="true" />
                      <span className="spec__v">{v}</span>
                    </div>
                  ))}
                </div>
                <p className="hero-side__note">{tab.note}</p>
              </aside>
            </div>
          </section>

          <div className="page shell">
            {activeTab === "review" && (
              <GameReview
                engine={engineClient}
                analysis={analysis}
                setAnalysis={setAnalysis}
                gameMeta={gameMeta}
                setGameMeta={setGameMeta}
                pgn={pgn}
                autoReview={autoReview}
                onAutoReviewHandled={() => setAutoReview(null)}
                onTrainMistakes={() => {
                  setPuzzlesMode("mistakes");
                  setActiveTab("puzzles");
                }}
                onGameEvent={onGameEvent}
                gamification={gamification}
              />
            )}
            {activeTab === "puzzles" && (
              <Puzzles
                engine={engineClient}
                analysis={analysis}
                onGoReview={() => setActiveTab("review")}
                mode={puzzlesMode}
                onModeChange={setPuzzlesMode}
                onGameEvent={onGameEvent}
                gamification={gamification}
              />
            )}
            {activeTab === "play" && (
              <PlayEngine
                engine={engineClient}
                onGameEnd={(gamePgn, meta) => {
                  onGameEvent("game_completed");
                  setPgn(gamePgn);
                  setAutoReview({ pgn: gamePgn, meta });
                  setActiveTab("review");
                }}
                onGameEvent={onGameEvent}
                gamification={gamification}
              />
            )}
            {activeTab === "lab" && <Lab engine={engineClient} />}
          </div>
        </main>

        <footer className="foot">
          <div className="shell">
            <div className="foot-in">
              <div>
                <p className="foot-motto">Study the game you played.</p>
                <p className="foot-makers">
                  Built on Stockfish 19, chess.js and the public Chess.com API.
                  Analysis runs in a local worker. Your games stay on this device.
                </p>
              </div>
              <div className="foot-specs" aria-label="Runtime facts">
                <div className="spec">
                  <span className="spec__k">Engine</span>
                  <span className="spec__lead" aria-hidden="true" />
                  <span className="spec__v">Stockfish 19 · lite-single</span>
                </div>
                <div className="spec">
                  <span className="spec__k">Analysis</span>
                  <span className="spec__lead" aria-hidden="true" />
                  <span className="spec__v">depth 12/16 or verified node budget</span>
                </div>
                <div className="spec">
                  <span className="spec__k">Storage</span>
                  <span className="spec__lead" aria-hidden="true" />
                  <span className="spec__v">local IndexedDB</span>
                </div>
                <div className="spec">
                  <span className="spec__k">Games</span>
                  <span className="spec__lead" aria-hidden="true" />
                  <span className="spec__v">Chess.com public archives</span>
                </div>
              </div>
            </div>
            <div className="foot-end">
              <p>ChessLab 2026</p>
              <p>Warm paper, clear moves. No account, no upload.</p>
            </div>
          </div>
        </footer>
      </div>

      <nav className="dock" aria-label="Workspace">
        {TABS.map((t) => {
          const Icon = t.icon;
          const active = activeTab === t.key;
          return (
            <button
              key={t.key}
              type="button"
              aria-current={active ? "page" : undefined}
              className={`dock-tab${active ? " is-active" : ""}`}
              onClick={() => setActiveTab(t.key)}
            >
              <span className="dock-tab__icon"><Icon /></span>
              <span className="dock-tab__label">{t.short}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
