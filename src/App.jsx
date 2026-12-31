import { useEffect, useState } from "react";
import GameReview from "./components/GameReview";
import Puzzles from "./components/ChessPuzzel";
import PlayEngine from "./components/PlayEngine";
import Lab from "./components/Lab";
import { BrandMark, IconLab, IconPlay, IconPuzzles, IconReview } from "./components/RailIcons";
import { createEngineManager } from "./engine/engineManager";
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
      ["Engine", "Stockfish 19 Lite + Full"],
      ["Modes", "Quick · Full Review"],
      ["Source", "Chess.com · PGN"],
      ["Verdicts", "Expected-points classes"],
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
  const [engineReady, setEngineReady] = useState(false);
  const [puzzlesMode, setPuzzlesMode] = useState("mistakes");

  useEffect(() => {
    const instance = createEngineManager();
    let alive = true;
    setEngineClient(instance);
    instance
      .ensureQuick()
      .then(() => {
        if (alive) setEngineReady(true);
      })
      .catch(() => {
        if (alive) setEngineReady(false);
      });
    return () => {
      alive = false;
      instance.terminate();
    };
  }, []);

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
          <span className={`engine-dot${engineReady ? " is-ready" : ""}`} aria-hidden="true" />
          <span className="rail-foot__text">SF 19</span>
        </div>
      </aside>

      <div className="app-main">
        <main id="top">
          <section className="hero">
            <div className="hero-in shell" key={tab.key}>
              <span className="eyebrow">
                {tab.idx} / {tab.label}
              </span>
              <h1 className="hero-title">{tab.title}</h1>
              <p className="hero-lead">{tab.lead}</p>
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
              />
            )}
            {activeTab === "puzzles" && (
              <Puzzles
                engine={engineClient}
                analysis={analysis}
                onGoReview={() => setActiveTab("review")}
                mode={puzzlesMode}
                onModeChange={setPuzzlesMode}
              />
            )}
            {activeTab === "play" && (
              <PlayEngine
                engine={engineClient}
                onGameEnd={(gamePgn, meta) => {
                  setPgn(gamePgn);
                  setAutoReview({ pgn: gamePgn, meta });
                  setActiveTab("review");
                }}
              />
            )}
            {activeTab === "lab" && <Lab engine={engineClient} />}
          </div>
        </main>


      </div>
    </div>
  );
}
