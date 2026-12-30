import { useEffect, useState } from "react";
import GameReview from "./components/GameReview";
import Puzzles from "./components/ChessPuzzel";
import PlayEngine from "./components/PlayEngine";
import Lab from "./components/Lab";
import { BrandMark, IconLab, IconPlay, IconPuzzles, IconReview } from "./components/RailIcons";
import { createEngineClient } from "./engine/stockfish";
import { applyGamificationEvent, defaultGamificationState, xpIntoLevel, XP_PER_LEVEL } from "./services/gamification";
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
    accent: "var(--arc-lime)",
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
        if (!alive) return;
        if (saved) setGamification((prev) => ({ ...prev, ...saved, level: saved.level || prev.level }));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  function onGameEvent(event) {
    setGamification((prev) => {
      const { state, reward } = applyGamificationEvent(prev, event, new Date());
      saveGamification(state).catch(() => {});
      if (reward.totalXp > 0) {
        const at = Date.now();
        const payload = { ...reward, at };
        setLastReward(payload);
        setTimeout(() => setLastReward((r) => (r && r.at === at ? null : r)), 1800);
      }
      return state;
    });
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

        <div className="hud shell" aria-label="Player progress">
          <div className="hud-card hud-card--level">
            <span className="hud-k">LVL</span>
            <strong className="hud-v">{gamification.level}</strong>
            <span className="hud-sub">{xpIntoLevel(gamification.xp)}/{XP_PER_LEVEL} XP</span>
          </div>
          <div className="hud-card hud-card--xp">
            <span className="hud-k">XP</span>
            <strong className="hud-v">{gamification.xp}</strong>
            <div className="hud-bar" aria-hidden="true">
              <span style={{ width: `${(xpIntoLevel(gamification.xp) / XP_PER_LEVEL) * 100}%` }} />
            </div>
          </div>
          <div className="hud-card hud-card--streak">
            <span className="hud-k">STREAK</span>
            <strong className="hud-v">{gamification.streakDays}<span className="hud-unit">d</span></strong>
            <span className="hud-sub">daily training</span>
          </div>
          <div className="hud-card hud-card--quest">
            <span className="hud-k">DAILY QUEST</span>
            <strong className="hud-v hud-v--quest">{gamification.quest.label}</strong>
            <div className="hud-bar hud-bar--quest" aria-hidden="true">
              <span style={{ width: `${(gamification.quest.progress / gamification.quest.target) * 100}%` }} />
            </div>
            <span className="hud-sub">{gamification.quest.progress}/{gamification.quest.target} {gamification.quest.claimed ? "· claimed +" + gamification.quest.rewardXp + "XP" : "· +" + gamification.quest.rewardXp + "XP"}</span>
          </div>
          {lastReward ? <div className="hud-reward" role="status">+{lastReward.totalXp} XP</div> : null}
        </div>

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
