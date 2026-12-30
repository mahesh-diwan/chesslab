import { useEffect, useMemo, useRef, useState } from "react";
import { Chess } from "chess.js";
import { Chessboard } from "react-chessboard";
import { analyzeGame, cpToWinRate } from "../services/analyzer";
import { playMoveSound, playUiSound } from "../services/sounds";
import { fetchRecentGames } from "../services/chesscom";
import { BOARD_STYLE, CLASS_COLORS, CLASS_META } from "../boardTheme";
import MoveBadge from "./MoveBadge";
import ReviewSettings from "./ReviewSettings";
import ProgressDrawer from "./ProgressDrawer";
import {
  loadArchive,
  saveArchivedGame,
  deleteArchivedGame,
  loadSettings,
  saveSettings,
  loadAllMistakes,
  upsertMistakes,
  isStorageAvailable,
} from "../services/storage";
import { buildArchiveRecord, gameIdForPgn, sortArchive } from "../services/archive";
import { detectOpening } from "../services/openings";
import { extractMistakeCards, mergeMistakeCards } from "../services/srs";
import { computeGameMetrics, estimateRating } from "../services/metrics";
import { describeMoveMotifs } from "../services/motifs";
import { explainReason, keyMoments } from "../services/reviewModel";

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

const SAMPLE_PGN = `[Event "Paris Opera"]
[Site "Paris FRA"]
[Date "1858.??.??"]
[White "Paul Morphy"]
[Black "Duke Karl / Count Isouard"]
[Result "1-0"]

1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6
7. Qb3 Qe7 8. Nc3 c6 9. Bg5 b5 10. Nxb5 cxb5 11. Bxb5+ Nbd7
12. O-O-O Rd8 13. Rxd7 Rxd7 14. Rd1 Qe6 15. Bxd7+ Nxd7 16. Qb8+
Nxb8 17. Rd8# 1-0`;

const TALLY_ORDER = [
  "Brilliant",
  "Great",
  "Best",
  "Excellent",
  "Good",
  "Tricky",
  "Book",
  "Inaccuracy",
  "Mistake",
  "Miss",
  "Blunder",
  "Forced",
];

const MISTAKE_CLASSES = ["Inaccuracy", "Mistake", "Blunder", "Miss"];
const JUMP_CLASSES = ["Mistake", "Blunder", "Miss"];
const GRAPH_MARK_CLASSES = ["Brilliant", "Great", "Mistake", "Miss", "Blunder"];

const ANALYSIS_MODES = [
  { id: "quick", label: "Quick d14", kind: "quick", depth: 14 },
  { id: "deep", label: "Deep d18", kind: "deep", depth: 18 },
  {
    id: "verified",
    label: "Verified",
    kind: "verified",
    depth: 16,
    firstPassNodes: 100000,
    verifyNodes: 500000,
  },
];

function modeForId(id) {
  return ANALYSIS_MODES.find((mode) => mode.id === id) ?? ANALYSIS_MODES[0];
}

function modeLabel(mode) {
  if (!mode) return "quick d14";
  if (mode.kind === "verified") {
    const first = Math.round((mode.firstPassNodes ?? 100000) / 1000);
    const verify = Math.round((mode.verifyNodes ?? 500000) / 1000);
    return `verified ${first}k/${verify}k`;
  }
  if (mode.kind === "deep" || mode.depth === 18) return `deep d${mode.depth ?? 18}`;
  return `quick d${mode.depth ?? 14}`;
}

function sameMode(a, b) {
  if (!a || !b) return false;
  if ((a.kind ?? "quick") !== (b.kind ?? "quick")) return false;
  if ((a.kind ?? "quick") !== "verified") {
    return Number(a.depth ?? 12) === Number(b.depth ?? 12);
  }
  return (
    Number(a.firstPassNodes ?? 100000) === Number(b.firstPassNodes ?? 100000) &&
    Number(a.verifyNodes ?? 600000) === Number(b.verifyNodes ?? 600000)
  );
}

function formatDate(ts) {
  if (!ts) return "";
  try {
    return new Date(ts).toISOString().slice(0, 10);
  } catch {
    return "";
  }
}

function pad(n) {
  return String(n).padStart(2, "0");
}

function formatEval(cp) {
  if (typeof cp !== "number") return "0.0";
  if (cp >= 50000) return "+M";
  if (cp <= -50000) return "-M";
  const pawns = Math.max(-9.9, Math.min(9.9, cp / 100));
  const abs = Math.abs(pawns).toFixed(1);
  if (pawns > 0) return `+${abs}`;
  if (pawns < 0) return `-${abs}`;
  return "0.0";
}

function bestMoveSan(fen, uci) {
  if (!uci || uci === "(none)") return null;
  try {
    const chess = new Chess(fen);
    return (
      chess.move({
        from: uci.slice(0, 2),
        to: uci.slice(2, 4),
        promotion: uci[4] || "q",
      })?.san ?? null
    );
  } catch {
    return null;
  }
}

function normalizeResult(result) {
  if (!result || result === "*" || result === "?") return "";
  if (result === "1-0") return "1–0";
  if (result === "0-1") return "0–1";
  if (result === "1/2-1/2") return "½–½";
  return result;
}

function gameResult(game) {
  if (game.white?.result === "win") return "1–0";
  if (game.black?.result === "win") return "0–1";
  return "½–½";
}

function gameDate(game) {
  if (!game.end_time) return "";
  return new Date(game.end_time * 1000)
    .toISOString()
    .slice(0, 10)
    .replaceAll("-", ".");
}

function parseHeaders(pgn) {
  const out = {};
  for (const match of String(pgn).matchAll(/^\[(\w+)\s+"([^"]*)"\]$/gm)) {
    out[match[1]] = match[2];
  }
  return out;
}

function cleanHeader(value) {
  return value && value !== "?" ? value : null;
}

function buildGameMeta(pgn, game) {
  const headers = parseHeaders(pgn);
  return {
    white:
      game?.white?.username ?? cleanHeader(headers.White) ?? "White",
    black:
      game?.black?.username ?? cleanHeader(headers.Black) ?? "Black",
    result: game ? gameResult(game) : normalizeResult(headers.Result),
    time: game?.time_class ?? "",
  };
}

/* Chess.com-style accuracy: exponential decay over win-rate loss (0-100). */
function moveAccuracy(winLoss) {
  const loss = Math.max(0, winLoss);
  const acc = 103.1668 * Math.exp(-0.04354 * loss) - 3.1669;
  return Math.min(100, Math.max(0, acc));
}

function accuracyColor(acc) {
  if (acc == null) return "var(--ink-faint)";
  if (acc >= 90) return "var(--jade)";
  if (acc >= 78) return "var(--lapis)";
  if (acc >= 65) return "var(--amber)";
  return "var(--jasper)";
}

function Icon({ children }) {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      {children}
    </svg>
  );
}

function EvalGraph({ points, total, ply, onJump }) {
  if (!points || points.length === 0 || total <= 0) return null;
  const W = 320;
  const H = 56;
  const PAD = 3;
  const xOf = (plyIndex) => (plyIndex / total) * W;
  const yOf = (value) => H - PAD - (Math.min(100, Math.max(0, value)) / 100) * (H - PAD * 2);
  const coords = points.map((p) => `${xOf(p.ply).toFixed(1)},${yOf(p.value).toFixed(1)}`);
  const cursor = points[Math.min(ply, points.length - 1)];
  const cursorX = xOf(Math.min(ply, total));
  const cursorY = yOf(cursor?.value ?? 50);

  function handleClick(event) {
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width) return;
    const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    onJump(Math.round(ratio * total));
  }

  return (
    <div className="eval-graph">
      <svg
        className="eval-graph__svg"
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`Evaluation graph across ${total} plies. Click to jump to a move.`}
        onClick={handleClick}
      >
        <line
          x1="0"
          y1={H / 2}
          x2={W}
          y2={H / 2}
          className="eval-graph__mid"
        />
        <text x="3" y="9" className="eval-graph__axis">+</text>
        <text x="3" y={H - 4} className="eval-graph__axis">−</text>
        <polygon
          points={`0,${H} ${coords.join(" ")} ${W},${H}`}
          className="eval-graph__area"
        />
        <polyline points={coords.join(" ")} className="eval-graph__line" />
        {points
          .filter((p) => GRAPH_MARK_CLASSES.includes(p.cls))
          .map((p) => (
            <circle
              key={p.ply}
              cx={xOf(p.ply)}
              cy={yOf(p.value)}
              r="2.6"
              className="eval-graph__marker"
              style={{ fill: CLASS_COLORS[p.cls] }}
            />
          ))}
        <line
          x1={cursorX}
          x2={cursorX}
          y1="0"
          y2={H}
          className="eval-graph__cursor"
        />
        <circle
          cx={cursorX}
          cy={cursorY}
          r="3.2"
          className="eval-graph__dot"
        />
      </svg>
    </div>
  );
}

function MoveCell({ move, isActive, onSelect, cellRef }) {
  if (!move) {
    return <span className="move-cell move-cell--empty" aria-hidden="true" />;
  }
  return (
    <button
      type="button"
      ref={cellRef}
      className={`move-cell${isActive ? " is-active" : ""}`}
      onClick={onSelect}
      aria-current={isActive ? "true" : undefined}
      aria-label={`${move.san}, ${move.classification}`}
    >
      <span className="move-cell__san">{move.san}</span>
      <MoveBadge classification={move.classification} size="sm" />
    </button>
  );
}

function PlayerStrip({ side, name, acc, position, result }) {
  const cls = side === "w" ? "w" : "b";
  return (
    <div className={`player-strip player-strip--${position}`}>
      <span className={`player-chip player-chip--${cls}`} aria-hidden="true">
        {(name.trim()[0] ?? cls).toUpperCase()}
      </span>
      <span className="player-strip__name">{name}</span>
      {result && position === "top" && (
        <span className="player-strip__result">{result}</span>
      )}
      <span className="player-strip__acc" style={{ color: accuracyColor(acc) }}>
        {acc != null ? `${acc.toFixed(1)}%` : "—"}
      </span>
    </div>
  );
}

function ShortcutsModal({ onClose }) {
  const rows = [
    ["← / →", "Step back or forward one move"],
    ["Home / End", "Jump to start or final position"],
    ["Space", "Play or pause autoplay"],
    ["F", "Flip the board"],
    ["M / Shift + M", "Jump to next or previous mistake"],
    ["Esc", "Close overlay or leave retry mode"],
    ["?", "Open this list"],
  ];
  return (
    <div
      className="shortcut-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Keyboard shortcuts"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="shortcut-sheet">
        <div className="panel-head">
          <span className="micro">Keyboard shortcuts</span>
          <button
            type="button"
            className="shortcut-close"
            onClick={onClose}
            aria-label="Close shortcuts"
          >
            Esc
          </button>
        </div>
        <ul className="shortcut-list">
          {rows.map(([keys, label]) => (
            <li key={keys}>
              <span className="kbd">{keys}</span>
              <span>{label}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export default function GameReview({
  engine,
  analysis,
  setAnalysis,
  gameMeta,
  setGameMeta,
  pgn,
  autoReview,
  onAutoReviewHandled,
  onTrainMistakes,
  onGameEvent,
  gamification = null,
}) {
  const [username, setUsername] = useState("");
  const [currentPly, setCurrentPly] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [fetching, setFetching] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [progress, setProgress] = useState(null);
  const [elapsed, setElapsed] = useState(0);
  const [games, setGames] = useState([]);
  const [error, setError] = useState("");
  const [modeId, setModeId] = useState("quick");
  const [playerRating, setPlayerRating] = useState("");
  const [lastRun, setLastRun] = useState(null);
  const [analysedPgn, setAnalysedPgn] = useState("");
  const [pgnInput, setPgnInput] = useState("");
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [retry, setRetry] = useState(null);
  const [explore, setExplore] = useState({ on: false, fen: null, sans: [] });
  const [settings, setSettings] = useState({
    showBestArrow: true,
    showClassOnBoard: true,
    keySide: "both",
    autoplayDelayMs: 850,
    flipDefault: false,
    showMotifNotes: true,
  });
  const [archive, setArchive] = useState([]);
  const [storageNotice, setStorageNotice] = useState("");
  const [showSettings, setShowSettings] = useState(false);
  const [showProgress, setShowProgress] = useState(false);
  const [lastArchiveId, setLastArchiveId] = useState(null);
  const [currentOpening, setCurrentOpening] = useState("");
  const listRef = useRef(null);
  const activeCellRef = useRef(null);
  const boardRef = useRef(null);
  const fileRef = useRef(null);

  const loadRef = useRef(null);
  const movesRef = useRef(null);
  useEffect(() => {
    if (window.innerWidth > 900) {
      if (loadRef.current) loadRef.current.open = true;
      if (movesRef.current) movesRef.current.open = true;
    }
  }, []);
  const abortRef = useRef(null);
  const settingsRef = useRef(settings);
  const archiveRef = useRef(archive);
  const modeIdRef = useRef(modeId);

  useEffect(() => { settingsRef.current = settings; }, [settings]);
  useEffect(() => { archiveRef.current = archive; }, [archive]);
  useEffect(() => { modeIdRef.current = modeId; }, [modeId]);

  const mode = modeForId(modeId);
  const depth = mode.depth ?? 12;

  useEffect(() => {
    let alive = true;
    async function load() {
      if (!isStorageAvailable()) {
        if (alive) setStorageNotice("Local saving is unavailable in this browser. This session still works in memory.");
      }
      try {
        const [savedSettings, savedArchive] = await Promise.all([
          loadSettings("review"),
          loadArchive(),
        ]);
        if (!alive) return;
        if (savedSettings) setSettings((prev) => ({ ...prev, ...savedSettings }));
        setArchive(sortArchive(savedArchive));
      } catch (e) {
        if (!alive) return;
        setStorageNotice(
          e instanceof Error ? e.message : "Could not load saved review data."
        );
      }
    }
    load();
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const hasAnalysis = Array.isArray(analysis) && analysis.length > 0;
  const total = hasAnalysis ? analysis.length : 0;
  const safePly = Math.min(Math.max(currentPly, 0), total);
  const activeMove = safePly > 0 ? analysis[safePly - 1] : null;
  const fen = activeMove ? activeMove.fenAfter : START_FEN;
  const busy = fetching || analyzing;
  const openingName = useMemo(() => {
    if (currentOpening) return currentOpening;
    if (!hasAnalysis) return "";
    return detectOpening(analysis.map((m) => m.san).filter(Boolean));
  }, [analysis, currentOpening, hasAnalysis]);

  const activeMotifs = useMemo(() => {
    if (!activeMove || !settings.showMotifNotes) return { chips: [], sentence: "" };
    return describeMoveMotifs({ entry: activeMove });
  }, [activeMove, settings.showMotifNotes]);

  const moments = useMemo(() => {
    if (!hasAnalysis) return [];
    return keyMoments(analysis);
  }, [analysis, hasAnalysis]);

  const reasonText = activeMove ? explainReason(activeMove.reason, activeMove) : "";

  /* ---- navigation ---- */
  function goTo(ply) {
    if (!hasAnalysis) return;
    const next = Math.min(Math.max(ply, 0), total);
    if (next > 0 && next !== safePly) {
      const move = analysis[next - 1];
      if (move) {
        try {
          const g = new Chess(move.fenBefore);
          const m = g.move(move.san);
          if (m) playMoveSound(m, { check: g.inCheck(), mate: g.isCheckmate() });
        } catch {}
      }
    }
    setPlaying(false);
    setRetry(null);
    setExplore((e) => (e.on ? { ...e, fen: null, sans: [] } : e));
    setCurrentPly(next);
  }

  const mistakePlies = useMemo(() => {
    if (!hasAnalysis) return [];
    const out = [];
    analysis.forEach((move, i) => {
      if (!JUMP_CLASSES.includes(move.classification)) return;
      if (settings.keySide !== "both" && move.color !== settings.keySide) return;
      out.push(i + 1);
    });
    return out;
  }, [analysis, hasAnalysis, settings.keySide]);

  function jumpMistake(direction) {
    if (mistakePlies.length === 0) return;
    if (direction > 0) {
      const next =
        mistakePlies.find((ply) => ply > safePly) ?? mistakePlies[0];
      goTo(next);
    } else {
      const prev =
        [...mistakePlies].reverse().find((ply) => ply < safePly) ??
        mistakePlies[mistakePlies.length - 1];
      goTo(prev);
    }
  }

  function togglePlay() {
    if (!hasAnalysis) return;
    if (playing) {
      setPlaying(false);
    } else {
      setRetry(null);
      if (safePly >= total) setCurrentPly(0);
      setPlaying(true);
    }
  }

  useEffect(() => {
    if (!hasAnalysis) return;
    const onKey = (event) => {
      const tag = event.target?.tagName;
      if (
        tag === "INPUT" ||
        tag === "SELECT" ||
        tag === "TEXTAREA" ||
        event.target?.isContentEditable
      ) {
        return;
      }
      if (event.key === "Escape") {
        if (showShortcuts) {
          event.preventDefault();
          setShowShortcuts(false);
        } else if (showProgress) {
          event.preventDefault();
          setShowProgress(false);
        } else if (retry) {
          event.preventDefault();
          setRetry(null);
        }
        return;
      }
      if (event.key === "?") {
        event.preventDefault();
        setShowShortcuts((open) => !open);
        return;
      }
      if (showShortcuts) return;
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        setPlaying(false);
        setRetry(null);
        setCurrentPly((p) => Math.max(0, Math.min(p, total) - 1));
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        setPlaying(false);
        setRetry(null);
        setCurrentPly((p) => Math.min(total, Math.min(p, total) + 1));
      } else if (event.key === "Home") {
        event.preventDefault();
        setPlaying(false);
        setRetry(null);
        setCurrentPly(0);
      } else if (event.key === "End") {
        event.preventDefault();
        setPlaying(false);
        setRetry(null);
        setCurrentPly(total);
      } else if (event.key === " " && tag !== "BUTTON") {
        event.preventDefault();
        togglePlay();
      } else if (event.key.toLowerCase() === "f") {
        event.preventDefault();
        setFlipped((f) => !f);
      } else if (event.key.toLowerCase() === "m") {
        event.preventDefault();
        jumpMistake(event.shiftKey ? -1 : 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasAnalysis, total, playing, safePly, showShortcuts, retry, mistakePlies, showProgress]);

  /* ---- autoplay ---- */
  useEffect(() => {
    if (!playing || !hasAnalysis) return;
    if (safePly >= total) {
      setPlaying(false);
      return;
    }
    const id = setTimeout(() => {
      setCurrentPly((p) => Math.min(total, Math.min(p, total) + 1));
    }, settings.autoplayDelayMs ?? 850);
    return () => clearTimeout(id);
  }, [playing, hasAnalysis, safePly, total, settings.autoplayDelayMs]);

  /* Live analysis clock. */
  useEffect(() => {
    if (!analyzing) {
      setElapsed(0);
      return;
    }
    const startedAt = performance.now();
    setElapsed(0);
    const id = setInterval(() => {
      setElapsed((performance.now() - startedAt) / 1000);
    }, 200);
    return () => clearInterval(id);
  }, [analyzing]);

  /* Keep the active move cell inside the scroll viewport. */
  useEffect(() => {
    const list = listRef.current;
    const cell = activeCellRef.current;
    if (!list || !cell) return;
    const listRect = list.getBoundingClientRect();
    const cellRect = cell.getBoundingClientRect();
    if (cellRect.top < listRect.top) {
      list.scrollTop += cellRect.top - listRect.top;
    } else if (cellRect.bottom > listRect.bottom) {
      list.scrollTop += cellRect.bottom - listRect.bottom;
    }
  }, [safePly, analysis]);

  /* ---- derived summaries ---- */
  const metrics = useMemo(() => {
    if (!hasAnalysis) return null;
    return computeGameMetrics(analysis);
  }, [analysis, hasAnalysis]);

  const accuracy = useMemo(() => {
    if (!metrics) return null;
    const fmt = (side) => {
      const v = metrics.bySide?.[side]?.accuracy;
      return typeof v === "number" ? Math.round(v * 10) / 10 : null;
    };
    return { w: fmt("w"), b: fmt("b") };
  }, [metrics]);

  const tallies = useMemo(() => {
    if (!hasAnalysis) return null;
    const build = (color) =>
      TALLY_ORDER.map((cls) => ({
        cls,
        count: analysis.filter(
          (m) => m.color === color && m.classification === cls
        ).length,
      })).filter((entry) => entry.count > 0);
    return { w: build("w"), b: build("b") };
  }, [analysis, hasAnalysis]);

  const graphPoints = useMemo(() => {
    if (!hasAnalysis) return [];
    const out = [{ ply: 0, value: cpToWinRate(0), cls: null }];
    analysis.forEach((move, i) => {
      out.push({
        ply: i + 1,
        value: cpToWinRate(move.evalAfter),
        cls: move.classification,
      });
    });
    return out;
  }, [analysis, hasAnalysis]);

  const pairs = useMemo(() => {
    if (!hasAnalysis) return [];
    const out = [];
    for (let i = 0; i < analysis.length; i += 2) {
      out.push({
        num: Math.floor(i / 2) + 1,
        white: { ...analysis[i], ply: i + 1 },
        black: analysis[i + 1]
          ? { ...analysis[i + 1], ply: i + 2 }
          : null,
      });
    }
    return out;
  }, [analysis, hasAnalysis]);

  async function handleSaveReviewSettings(patch) {
    const next = { ...settingsRef.current, ...patch };
    setSettings(next);
    try {
      const saved = await saveSettings("review", patch);
      setSettings((prev) => ({ ...prev, ...saved }));
      setStorageNotice("");
    } catch (e) {
      setStorageNotice(e instanceof Error ? e.message : "Could not save settings.");
    }
  }

  function openArchiveRecord(record) {
    if (!record) return;
    abortRef.current?.abort();
    setError("");
    setPlaying(false);
    setRetry(null);
    setAnalyzing(false);
    setProgress(null);
    setAnalysis(Array.isArray(record.analysis) ? record.analysis : null);
    setGameMeta(record.meta ?? null);
    setAnalysedPgn(record.pgn ?? "");
    setLastRun(record.lastRun ?? null);
    setLastArchiveId(record.id ?? null);
    setCurrentOpening(record.opening ?? "");
    const recordMode = record.mode?.kind === "verified"
      ? "verified"
      : record.mode?.depth === 16 || record.mode?.kind === "deep"
        ? "deep"
        : "quick";
    setModeId(recordMode);
    setCurrentPly(0);
    setFlipped(Boolean(settingsRef.current.flipDefault));
    scrollToBoard();
  }

  function handleDrillFirstMiss(gameId, plyIndex) {
    const record = archiveRef.current.find((g) => g.id === gameId) ?? archive.find((g) => g.id === gameId);
    if (!record || !Array.isArray(record.analysis)) return;
    openArchiveRecord(record);
    const idx = Math.max(0, Math.min(Number(plyIndex) || 0, record.analysis.length - 1));
    const targetPly = idx + 1;
    const move = record.analysis[idx];
    setCurrentPly(targetPly);
    if (
      move &&
      MISTAKE_CLASSES.includes(move.classification) &&
      move.bestMove &&
      move.bestMove !== "(none)" &&
      move.bestMove.slice(0, 4) !== `${move.from}${move.to}`
    ) {
      setRetry({ fen: move.fenBefore, feedback: null, solved: false });
    } else {
      setRetry(null);
    }
    setPlaying(false);
    setShowProgress(false);
  }

  async function handleDeleteArchive(id) {
    try {
      await deleteArchivedGame(id);
      setArchive((prev) => prev.filter((g) => g.id !== id));
      if (lastArchiveId === id) setLastArchiveId(null);
      setStorageNotice("");
    } catch (e) {
      setStorageNotice(e instanceof Error ? e.message : "Could not delete saved game.");
    }
  }

  /* ---- data loading ---- */
  async function handleFetch(event) {
    event?.preventDefault();
    const handle = username.trim();
    if (!handle) {
      setError("Enter a Chess.com username first.");
      return;
    }
    setFetching(true);
    setError("");
    try {
      const list = await fetchRecentGames(handle, 8);
      setGames(list);
      if (list.length === 0) setError("No recent games found for that player.");
    } catch (e) {
      setGames([]);
      setError(e instanceof Error ? e.message : "Fetch failed.");
    } finally {
      setFetching(false);
    }
  }

  function scrollToBoard() {
    requestAnimationFrame(() => {
      boardRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    });
  }

  async function handleAnalyze(gamePgn, game = null, metaOverride = null) {
    if (!gamePgn) return;
    if (!engine) {
      setError("Engine is still starting. Try again in a moment.");
      return;
    }
    scrollToBoard();
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    const runMode = modeForId(modeIdRef.current);
    setAnalyzing(true);
    setPlaying(false);
    setRetry(null);
    setError("");
    setLastRun(null);
    setProgress({ stage: "scan", done: 0, total: 0 });
    setAnalysis(null);
    const startedAt = performance.now();
    try {
      const ratingNum = Number(playerRating);
      const result = await analyzeGame(
        engine,
        gamePgn,
        {
          kind: runMode.kind,
          depth: runMode.depth,
          firstPassNodes: runMode.firstPassNodes,
          verifyNodes: runMode.verifyNodes,
          rating: Number.isFinite(ratingNum) && ratingNum > 0 ? ratingNum : undefined,
          signal: controller.signal,
        },
        (p) => setProgress(p)
      );
      if (controller.signal.aborted) return;
      if (!result || result.length === 0) {
        setError("That game has no moves to analyse.");
        return;
      }

      const meta = metaOverride ?? buildGameMeta(gamePgn, game);
      const sans = result.map((m) => m.san).filter(Boolean);
      const opening = detectOpening(sans);
      const gameId = gameIdForPgn(gamePgn);
      const modeMeta = {
        kind: runMode.kind,
        depth: runMode.kind === "verified" ? null : runMode.depth,
        firstPassNodes: runMode.kind === "verified" ? (runMode.firstPassNodes ?? 100000) : null,
        verifyNodes: runMode.kind === "verified" ? (runMode.verifyNodes ?? 600000) : null,
      };
      const runInfo = {
        ms: performance.now() - startedAt,
        plies: result.length,
        depth: runMode.depth ?? null,
        mode: modeMeta,
        label: modeLabel(modeMeta),
      };

      const existing = archiveRef.current.find((g) => g.id === gameId) ?? null;
      const record = buildArchiveRecord({
        pgn: gamePgn,
        meta,
        analysis: result,
        mode: modeMeta,
        lastRun: runInfo,
        opening,
        now: Date.now(),
        existing,
      });

      let savedRecord = record;
      try {
        savedRecord = await saveArchivedGame(record);
        const existingMistakes = await loadAllMistakes();
        const extracted = extractMistakeCards(savedRecord, Date.now());
        const merged = mergeMistakeCards(existingMistakes, extracted);
        await upsertMistakes(merged);
        setArchive((prev) => sortArchive([savedRecord, ...prev.filter((g) => g.id !== savedRecord.id)]));
        setStorageNotice("");
      } catch (e) {
        setStorageNotice(
          e instanceof Error ? e.message : "Could not save this game locally."
        );
        setArchive((prev) => sortArchive([savedRecord, ...prev.filter((g) => g.id !== savedRecord.id)]));
      }

      setAnalysis(result);
      setGameMeta(meta);
      setAnalysedPgn(gamePgn);
      setLastRun(runInfo);
      setLastArchiveId(savedRecord.id);
      setCurrentOpening(savedRecord.opening || opening);
      setCurrentPly(0);
      setFlipped(Boolean(settingsRef.current.flipDefault));
      setRetry(null);
      setPlaying(false);
      onGameEvent?.("game_analyzed");
    } catch (e) {
      if (e?.name === "AbortError" || controller.signal.aborted) return;
      setError(
        e instanceof Error ? `Analysis failed: ${e.message}` : "Analysis failed."
      );
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      if (!controller.signal.aborted) {
        setAnalyzing(false);
        setProgress(null);
      }
    }
  }

  /* Auto-run a game handed over from Play Engine. */
  useEffect(() => {
    if (!autoReview?.pgn || !engine) return;
    onAutoReviewHandled?.();
    handleAnalyze(autoReview.pgn, null, autoReview.meta ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoReview, engine]);

  async function handleFileChange(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      setPgnInput(text);
      handleAnalyze(text);
    } catch {
      setError("Could not read that PGN file.");
    }
  }

  function handlePasteAnalyse() {
    const text = pgnInput.trim();
    if (!text) {
      setError("Paste a PGN first.");
      return;
    }
    handleAnalyze(text);
  }

  /* ---- retry the move ---- */
  const canRetry =
    Boolean(activeMove) &&
    !retry &&
    MISTAKE_CLASSES.includes(activeMove.classification) &&
    Boolean(activeMove.bestMove) &&
    activeMove.bestMove !== "(none)" &&
    activeMove.bestMove.slice(0, 4) !== `${activeMove.from}${activeMove.to}`;

  function startRetry() {
    if (!activeMove) return;
    setPlaying(false);
    setRetry({
      fen: activeMove.fenBefore,
      feedback: null,
      solved: false,
    });
  }

  function handleRetryDrop({ sourceSquare, targetSquare }) {
    if (!retry || retry.solved || !activeMove || !targetSquare) return false;
    let chess;
    let move;
    try {
      chess = new Chess(retry.fen);
      move = chess.move({
        from: sourceSquare,
        to: targetSquare,
        promotion: "q",
      });
    } catch {
      return false;
    }
    if (!move) return false;

    const best = activeMove.bestMove;
    const bestFrom = best?.slice(0, 2);
    const bestTo = best?.slice(2, 4);
    if (sourceSquare === bestFrom && targetSquare === bestTo) {
      onGameEvent?.("mistake_retry_correct");
      playUiSound("success");
      setRetry({
        fen: chess.fen(),
        solved: true,
        feedback: {
          kind: "good",
          text: `Found it. ${bestSan ?? activeMove.bestMove} was the move. +20 XP`,
        },
      });
      return true;
    }
    const sameAsPlayed =
      sourceSquare === activeMove.from && targetSquare === activeMove.to;
    setRetry((r) => ({
      ...r,
      feedback: {
        kind: sameAsPlayed ? "bad" : "near",
        text: sameAsPlayed
          ? "That is the move from the game. Find a stronger one."
          : "Legal, but not the best. Try again.",
      },
    }));
    return false;
  }

  /* ---- board + eval ---- */
  const evalCp = activeMove && !retry ? activeMove.evalAfter : 0;
  const whiteWin = Math.min(96, Math.max(4, cpToWinRate(evalCp)));

  const bestSan = activeMove
    ? bestMoveSan(activeMove.fenBefore, activeMove.bestMove)
    : null;
  const bestUci =
    activeMove?.bestMove && activeMove.bestMove !== "(none)"
      ? activeMove.bestMove
      : null;
  const bestArrow = bestUci
    ? [
        {
          startSquare: bestUci.slice(0, 2),
          endSquare: bestUci.slice(2, 4),
          color: "#44cfff",
        },
      ]
    : [];
  const playedIsBest =
    activeMove &&
    bestUci &&
    `${activeMove.from}${activeMove.to}` === bestUci.slice(0, 4);

  let arrows = [];
  if (retry) {
    arrows = retry.solved && settings.showBestArrow ? bestArrow : [];
  } else if (activeMove && !playedIsBest && settings.showBestArrow) {
    arrows = bestArrow;
  }

  const squareStyles = {};
  if (activeMove && !retry) {
    for (const sq of [activeMove.from, activeMove.to]) {
      squareStyles[sq] = {
        backgroundColor: "rgba(68, 207, 255, 0.24)",
      };
    }
  }

  function handleExploreDrop({ sourceSquare, targetSquare }) {
    if (!explore.on || !targetSquare || retry) return false;
    const base = explore.fen || fen;
    try {
      const g = new Chess(base);
      const move = g.move({ from: sourceSquare, to: targetSquare, promotion: "q" });
      if (!move) return false;
      playMoveSound(move, { check: g.inCheck(), mate: g.isCheckmate() });
      setExplore((e) => ({ ...e, fen: g.fen(), sans: [...(e.sans || []), move.san] }));
      return true;
    } catch {
      return false;
    }
  }

  const exploreFen = explore.on ? (explore.fen || fen) : null;
  const boardOptions = {
    ...BOARD_STYLE,
    position: retry ? retry.fen : (exploreFen || fen),
    boardOrientation: flipped ? "black" : "white",
    allowDragging: Boolean((retry && !retry.solved) || (explore.on && !retry)),
    allowDrawingArrows: false,
    arrows: explore.on ? [] : arrows,
    squareStyles: explore.on ? {} : squareStyles,
    onPieceDrop: explore.on ? handleExploreDrop : handleRetryDrop,
  };

  const whiteName = gameMeta?.white ?? "White";
  const blackName = gameMeta?.black ?? "Black";
  const topSide = flipped ? "w" : "b";
  const bottomSide = flipped ? "b" : "w";
  const metaFor = (side) => ({
    side,
    name: side === "w" ? whiteName : blackName,
    acc: accuracy ? accuracy[side] : null,
  });

  const progressPct =
    progress && progress.total > 0
      ? Math.round((progress.done / progress.total) * 100)
      : 0;
  const questProgress = Math.max(0, Number(gamification?.quest?.progress) || 0);
  const questTarget = Math.max(1, Number(gamification?.quest?.target) || 3);
  const questRewardXp = gamification?.quest?.rewardXp ?? 50;

  let readout = "Awaiting game";
  if (analyzing) {
    const stageLabel = progress?.stage === "verify" ? "Verifying" : "Analysing";
    readout =
      progress && progress.total > 0
        ? `${stageLabel} ${pad(progress.done)} / ${pad(progress.total)} · ${elapsed.toFixed(1)}s`
        : `${stageLabel}… ${elapsed.toFixed(1)}s`;
  } else if (hasAnalysis) {
    readout = retry
      ? retry.solved
        ? "Retry solved"
        : "Retry · find the best move"
      : safePly === 0
        ? `Starting position · White to move${openingName ? ` · ${openingName}` : ""}`
        : `Move ${pad(safePly)} / ${pad(total)} · ${activeMove.classification} · ${formatEval(activeMove.evalAfter)}`;
  }

  const cardColor = activeMove
    ? CLASS_COLORS[activeMove.classification] ?? "var(--ink-muted)"
    : "var(--ink-faint)";
  const runDepth = lastRun?.depth ?? depth;
  const primaryAction = canRetry
    ? { key: "retry", label: "Retry (+20 XP)", onClick: startRetry, disabled: false }
    : mistakePlies.length > 0
      ? { key: "next-mistake", label: `Next mistake${mistakePlies.length ? ` (${mistakePlies.length})` : ""}`, onClick: () => jumpMistake(1), disabled: false }
      : analysedPgn
        ? { key: "analyze", label: "Re-analyse", onClick: () => handleAnalyze(analysedPgn), disabled: busy || !engine }
        : { key: "analyze", label: "Analyse sample", onClick: () => handleAnalyze(SAMPLE_PGN), disabled: busy || !engine };

  return (
    <>
      <div className="section-head rv-head">
        <span className="section-head__dot" aria-hidden="true" />
        <span className="section-head__name">Game Review</span>
        <span className="section-head__lead" aria-hidden="true" />
        <span className="section-head__meta">
          Stockfish 19 · {modeLabel(lastRun?.mode ?? mode)}
          {lastRun ? ` · ${(lastRun.ms / 1000).toFixed(1)}s` : ""}
          {lastRun?.plies ? ` · ${lastRun.plies} plies` : ""}
          {" · "}
          {engine ? "ready" : "starting"}
        </span>
      </div>

      <div className={`review-grid${hasAnalysis ? " has-analysis" : ""}`}>
        {/* Left: load games */}
        <aside className="load-panel rv-panel rv-load">
          <div className="panel-head">
            <span className="micro">Load game</span>
            <span className="panel-head__meta">Step 1 · chess.com</span>
          </div>

          <ol className="rv-steps" aria-label="How it works">
            <li className="is-on">
              <b>1</b>
              <span>Pick a game</span>
            </li>
            <li className={hasAnalysis || analyzing ? "is-on" : ""}>
              <b>2</b>
              <span>Analyse</span>
            </li>
          </ol>

          <form className="load-form" onSubmit={handleFetch}>
            <input
              className="field"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="Chess.com username"
              aria-label="Chess.com username"
              autoComplete="off"
              spellCheck="false"
            />
            <button
              type="submit"
              className="plaque plaque--sun plaque--wide rv-cta"
              disabled={busy}
            >
              {fetching ? "Fetching…" : "Fetch games"}
            </button>
          </form>

          <div className="load-actions rv-load-actions">
            <button
              type="button"
              className="plaque plaque--line plaque--sm"
              onClick={() => handleAnalyze(SAMPLE_PGN)}
              disabled={busy || !engine}
            >
              Sample game
            </button>
            <button
              type="button"
              className="plaque plaque--line plaque--sm"
              onClick={() => fileRef.current?.click()}
              disabled={busy}
            >
              Upload PGN
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".pgn,text/plain"
              className="sr-only"
              onChange={handleFileChange}
              aria-label="Upload PGN file"
            />
          </div>

          <details ref={loadRef} className="load-pgn load-secondary rv-pgn-details">
            <summary className="micro">Paste PGN / options</summary>
            <label className="load-pgn load-pgn--rating load-secondary__field">
              <span className="micro">Your rating (optional, anchors estimate)</span>
              <input
                className="field field--rating"
                type="number"
                min="100"
                max="3500"
                inputMode="numeric"
                value={playerRating}
                onChange={(e) => setPlayerRating(e.target.value)}
                placeholder="e.g. 1200"
                aria-label="Player rating"
              />
            </label>
            <textarea
              className="field field--area"
              rows={3}
              value={pgnInput}
              onChange={(e) => setPgnInput(e.target.value)}
              placeholder="1. e4 e5 2. Nf3 …"
              aria-label="Paste PGN"
              spellCheck="false"
            />
            <button
              type="button"
              className="plaque plaque--line plaque--sm plaque--wide"
              onClick={handlePasteAnalyse}
              disabled={busy || !engine || !pgnInput.trim()}
            >
              Analyse PGN
            </button>
          </details>

          {error && (
            <p className="notice notice--error load-notice" role="alert">
              {error}
            </p>
          )}

          {pgn && (
            <>
              <div className="load-sub">
                <span className="micro">From Play Engine</span>
                <span className="panel-head__meta">1 game</span>
              </div>
              <button
                type="button"
                className="plaque plaque--line plaque--sm plaque--wide"
                onClick={() => handleAnalyze(pgn)}
                disabled={busy || !engine}
              >
                {analyzing ? "Analysing…" : "Analyse last game"}
              </button>
            </>
          )}

          {games.length > 0 && (
            <>
              <div className="load-sub">
                <span className="micro">Latest games</span>
                <span className="panel-head__meta">{games.length}</span>
              </div>
              <ul className="game-list">
                {games.map((g, i) => (
                  <li key={g.url ?? i}>
                    <button
                      type="button"
                      className="game-row"
                      onClick={() => handleAnalyze(g.pgn, g)}
                      disabled={busy || !engine}
                    >
                      <span className="game-row__players">
                        <b>{g.white?.username ?? "White"}</b>
                        <i>vs</i>
                        <b>{g.black?.username ?? "Black"}</b>
                      </span>
                      <span className="game-row__meta">
                        {gameResult(g)} · {g.time_class ?? "chess"} ·{" "}
                        {gameDate(g)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              <p className="load-hint">Pick a game to analyse every move.</p>
            </>
          )}

          {games.length === 0 && !pgn && (
            <p className="load-hint">
              Pull the most recent public games from a Chess.com account.
            </p>
          )}

          <div className="rv-mode">
            <div className="load-sub">
              <span className="micro">Mode</span>
              <span className="panel-head__meta">Stockfish 19</span>
            </div>
            <div className="segmented segmented--sm rv-mode__control" role="group" aria-label="Analysis mode">
              {ANALYSIS_MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className={modeId === m.id ? "is-active" : ""}
                  aria-pressed={modeId === m.id}
                  onClick={() => setModeId(m.id)}
                  disabled={analyzing}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>
          {hasAnalysis && analysedPgn && !sameMode(mode, lastRun?.mode ?? (lastRun?.depth ? { kind: lastRun.depth === 16 ? "deep" : "quick", depth: lastRun.depth } : null)) && (
            <button
              type="button"
              className="plaque plaque--line plaque--sm plaque--wide load-rerun"
              onClick={() => handleAnalyze(analysedPgn)}
              disabled={busy || !engine}
            >
              Re-analyse · {modeLabel(mode)}
            </button>
          )}

          <details className="load-secondary load-secondary--archive rv-archive">
            <summary className="micro">Saved games <span className="panel-head__meta">{archive.length}</span></summary>
            {storageNotice && <p className="note" role="status">{storageNotice}</p>}
            {archive.length === 0 ? (
              <p className="load-hint">Analysed games appear here.</p>
            ) : (
              <ul className="game-list" aria-label="Saved games">
                {archive.slice(0, 8).map((g) => (
                  <li key={g.id} className="archive-row">
                    <button
                      type="button"
                      className={`game-row${lastArchiveId === g.id ? " is-active" : ""}`}
                      onClick={() => openArchiveRecord(g)}
                      disabled={analyzing}
                    >
                      <span className="game-row__players">
                        {g.meta?.white ?? "White"} vs {g.meta?.black ?? "Black"}
                      </span>
                      <span className="game-row__meta">
                        {g.meta?.result ?? "*"} · {g.opening || "Opening"} · {modeLabel(g.mode)} · {formatDate(g.playedAt ?? g.createdAt)}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="plaque plaque--line plaque--sm"
                      aria-label={`Delete ${g.meta?.white ?? "White"} vs ${g.meta?.black ?? "Black"}`}
                      onClick={(e) => { e.stopPropagation(); handleDeleteArchive(g.id); }}
                      disabled={analyzing}
                    >
                      Delete
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </details>
        </aside>

        {/* Middle: board */}
        <div className="work-col rv-board-col" ref={boardRef}>
          <div className="board-meta rv-boardmeta">
            <span className="micro rv-boardmeta__k">Review board</span>
            <span
              className={`board-meta__readout rv-readout${analyzing ? " is-live" : ""}`}
            >
              {explore.on ? `Explore: ${(explore.sans || []).join(" ") || "make a move"}` : readout}
            </span>
            <div className="board-meta__actions">
              <button type="button" className="plaque plaque--line plaque--sm" onClick={() => setShowProgress((v) => !v)} aria-expanded={showProgress} aria-label="Open progress">
                Progress
              </button>
              <button type="button" className="plaque plaque--line plaque--sm" onClick={() => setShowSettings(true)} aria-label="Open review settings">
                Settings
              </button>
            </div>
          </div>

          {hasAnalysis && (
            <PlayerStrip {...metaFor(topSide)} position="top" result={gameMeta?.result} />
          )}

          <div className="board-plate rv-boardplate">
            <span className="tick tick--tl" aria-hidden="true" />
            <span className="tick tick--tr" aria-hidden="true" />
            <span className="tick tick--bl" aria-hidden="true" />
            <span className="tick tick--br" aria-hidden="true" />

            {analyzing ? (
              <div className="board-empty board-empty--scanning rv-scan">
                <span className="board-empty__glyph rv-scan__glyph" aria-hidden="true">
                  ♞
                </span>
                <p className="rv-scan__title">Analysing your game…</p>
                <p className="board-empty__text">
                  Stockfish is reading every move. Verdicts land when the scan
                  ends.
                </p>
                <div className="rv-scan__bar">
                  <div className="progress" aria-hidden="true">
                    <span
                      className="progress__fill"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                  <span className="rv-scan__pct">{progressPct}%</span>
                </div>
                <div className="rv-scan__meta">
                  <span>{progress?.stage === "verify" ? "Verifying" : "Analysing"}</span>
                  <span>{elapsed.toFixed(1)}s</span>
                </div>
              </div>
            ) : hasAnalysis ? (
              <div className="board-stage">
                <div className="eval-bar-wrap">
                  <div
                    className="eval-bar"
                    role="img"
                    aria-label={`Evaluation ${formatEval(evalCp)}`}
                  >
                    <span
                      className="eval-bar__fill"
                      style={{ height: `${whiteWin}%` }}
                    />
                    <span className="eval-bar__mid" aria-hidden="true" />
                    <span className="eval-bar__score" aria-hidden="true">{formatEval(evalCp)}</span>
                  </div>
                </div>
                <div className="board-wrap">
                  <Chessboard options={boardOptions} />
                  {settings.showClassOnBoard && activeMove && !retry && (() => {
                    const sq = activeMove.to;
                    const file = sq.charCodeAt(0) - 97;
                    const rank = Number(sq[1]);
                    const col = flipped ? 7 - file : file;
                    const row = flipped ? rank - 1 : 8 - rank;
                    return (
                      <div
                        style={{
                          position: "absolute",
                          left: `${(col + 0.82) * 12.5}%`,
                          top: `${(row + 0.18) * 12.5}%`,
                          transform: "translate(-50%, -50%)",
                          zIndex: 5,
                          pointerEvents: "none",
                          filter: "drop-shadow(0 2px 6px rgba(0,0,0,.6))",
                        }}
                      >
                        <MoveBadge classification={activeMove.classification} size="sm" />
                      </div>
                    );
                  })()}
                </div>
              </div>
            ) : (
              <div className="board-empty board-empty--idle rv-empty">
                <span className="board-empty__glyph rv-empty__glyph" aria-hidden="true">
                  ♞
                </span>
                <p className="rv-empty__title">Your game report starts here</p>
                {pgn ? (
                  <>
                    <p className="board-empty__text">
                      A finished game from the Play Engine is waiting.
                    </p>
                    <button
                      type="button"
                      className="plaque plaque--sun plaque--sm rv-cta"
                      onClick={() => handleAnalyze(pgn)}
                      disabled={busy || !engine}
                    >
                      Analyse last game
                    </button>
                  </>
                ) : (
                  <>
                    <p className="board-empty__text">
                      Pick a game on the left, or load the sample. Stockfish will
                      walk every move and stamp a verdict on each one.
                    </p>
                    <ol className="rv-empty__steps">
                      <li>
                        <b>1</b>
                        <span>Pick a game or paste a PGN</span>
                      </li>
                      <li>
                        <b>2</b>
                        <span>Get a full quest debrief</span>
                      </li>
                    </ol>
                    <button
                      type="button"
                      className="plaque plaque--sun plaque--sm rv-cta"
                      onClick={() => handleAnalyze(SAMPLE_PGN)}
                      disabled={busy || !engine}
                    >
                      Analyse sample game
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          {hasAnalysis && (
            <>
              <PlayerStrip {...metaFor(bottomSide)} position="bottom" />

              <div className="transport rv-transport" role="group" aria-label="Move navigation">
                <div className="transport__group">
                  <button
                    type="button"
                    className="transport__btn"
                    onClick={() => goTo(0)}
                    disabled={safePly <= 0}
                    aria-label="Starting position"
                    title="Starting position (Home)"
                  >
                    <Icon>
                      <path d="M4 5h2v10H4zM16 5v10L8 10z" />
                    </Icon>
                  </button>
                  <button
                    type="button"
                    className="transport__btn"
                    onClick={() => goTo(safePly - 1)}
                    disabled={safePly <= 0}
                    aria-label="Previous move"
                    title="Previous move (←)"
                  >
                    <Icon>
                      <path d="M15 5v10L6 10z" />
                    </Icon>
                  </button>
                  <button
                    type="button"
                    className="transport__btn is-main"
                    onClick={togglePlay}
                    aria-label={playing ? "Pause review" : "Play review"}
                    title={playing ? "Pause" : "Play through game"}
                  >
                    <Icon>
                      {playing ? (
                        <path d="M6 4h3v12H6zM13 4h3v12h-3z" />
                      ) : (
                        <path d="M6 4v12l10-6z" />
                      )}
                    </Icon>
                  </button>
                  <button
                    type="button"
                    className="transport__btn"
                    onClick={() => goTo(safePly + 1)}
                    disabled={safePly >= total}
                    aria-label="Next move"
                    title="Next move (→)"
                  >
                    <Icon>
                      <path d="M5 5v10l9-5z" />
                    </Icon>
                  </button>
                  <button
                    type="button"
                    className="transport__btn"
                    onClick={() => goTo(total)}
                    disabled={safePly >= total}
                    aria-label="Final position"
                    title="Final position (End)"
                  >
                    <Icon>
                      <path d="M15 5h2v10h-2zM4 5v10l8-5z" />
                    </Icon>
                  </button>
                </div>

                <span className="transport__pos">
                  PLY {pad(safePly)} / {pad(total)}
                </span>

                <button
                  type="button"
                  className="transport__btn"
                  onClick={() => setFlipped((f) => !f)}
                  aria-label="Flip board"
                  aria-pressed={flipped}
                  title="Flip board (F)"
                >
                  <Icon>
                    <path d="M6 3l4 4H2zM14 17l-4-4h8z" />
                  </Icon>
                </button>
                <button
                  type="button"
                  className={`transport__btn${explore.on ? " is-active" : ""}`}
                  onClick={() => setExplore((e) => ({ on: !e.on, fen: null, sans: [] }))}
                  aria-label="Explore moves"
                  title="Explore moves from this position"
                  aria-pressed={explore.on}
                >
                  <span className="transport__glyph transport__glyph--label" aria-hidden="true">EXP</span>
                </button>
                <button
                  type="button"
                  className="transport__btn"
                  onClick={() => setShowShortcuts(true)}
                  aria-label="Keyboard shortcuts"
                  title="Keyboard shortcuts (?)"
                >
                  <span className="transport__glyph" aria-hidden="true">
                    ?
                  </span>
                </button>
              </div>
            </>
          )}
        </div>

        {/* Right: chess.com-style review sidebar */}
        {hasAnalysis && (
          <aside className="moves-panel rv-rail">
            <div className="panel-head rv-rail__head">
              <span className="micro">Game review</span>
              <span className="panel-head__meta">
                Stockfish 19 · {modeLabel(lastRun?.mode ?? mode)}
                {lastRun?.ms ? ` · ${(lastRun.ms / 1000).toFixed(1)}s` : ""}
                {` · ${total} plies`}
              </span>
            </div>
            {openingName && (
              <p className="note note--flush rv-opening">
                Opening: <strong>{openingName}</strong>
              </p>
            )}

            <div className="rv-card rv-graph-card">
              <div className="rv-card__head">
                <span className="rv-eyebrow">Eval trail</span>
                <span className="rv-card__hint">Tap graph to jump</span>
              </div>
              <EvalGraph
                points={graphPoints}
                total={total}
                ply={safePly}
                onJump={goTo}
              />
            </div>

            <div className="review-summary rv-report">
              <div className="rv-report__head">
                <div>
                  <span className="rv-eyebrow">Quest debrief</span>
                  <h3 className="rv-report__title">Game report</h3>
                </div>
                {gameMeta?.result && (
                  <span className="rv-chip rv-chip--gold">{gameMeta.result}</span>
                )}
              </div>
              <div className="rv-report__grid">
                {["w", "b"].map((side) => {
                  const m = metrics?.bySide?.[side];
                  const phases = m?.phases ?? {};
                  const pr = Number(playerRating);
                  const anchored =
                    Number.isFinite(pr) &&
                    pr > 0 &&
                    m?.accuracy != null &&
                    m?.acpl != null;
                  const estVal = anchored
                    ? estimateRating(m.accuracy, m.acpl, pr)
                    : m?.estRating;
                  const sideName = side === "w" ? whiteName : blackName;
                  return (
                    <article
                      className={`summary-row rv-acc-card rv-acc-card--${side}`}
                      key={side}
                    >
                      <div className="rv-acc-card__top">
                        <span
                          className={`player-chip player-chip--${side}`}
                          aria-hidden="true"
                        >
                          {sideName.trim()[0]?.toUpperCase() ?? side.toUpperCase()}
                        </span>
                        <span className="summary-row__name">{sideName}</span>
                        <span className="rv-acc-card__side">
                          {side === "w" ? "White" : "Black"}
                        </span>
                      </div>
                      <div className="rv-acc-card__score">
                        <span
                          className="summary-row__acc"
                          style={{ color: accuracyColor(accuracy?.[side]) }}
                        >
                          {accuracy?.[side] != null
                            ? accuracy[side].toFixed(1)
                            : "—"}
                          <small>%</small>
                        </span>
                        <span className="rv-acc-card__caption">Accuracy</span>
                      </div>
                      <dl className="rv-acc-card__meta">
                        <div>
                          <dt>ACPL</dt>
                          <dd>
                            {typeof m?.acpl === "number"
                              ? m.acpl.toFixed(1)
                              : "—"}
                          </dd>
                        </div>
                        <div>
                          <dt>{anchored ? "Anchored est." : "Est. rating"}</dt>
                          <dd>{estVal ?? "—"}</dd>
                        </div>
                      </dl>
                      <div
                        className="rv-phases"
                        title="Opening / Middlegame / Endgame accuracy"
                      >
                        {[
                          ["opening", "Opening"],
                          ["middlegame", "Middlegame"],
                          ["endgame", "Endgame"],
                        ].map(([key, label]) => {
                          const raw = phases?.[key]?.accuracy;
                          const num = typeof raw === "number" ? Math.round(raw) : null;
                          return (
                            <div className="rv-phase" key={key}>
                              <span className="rv-phase__k">{label}</span>
                              <span className="rv-phase__v">
                                {num ?? "—"}
                              </span>
                              <span className="rv-phase__bar" aria-hidden="true">
                                <i
                                  style={{
                                    width: `${Math.min(100, Math.max(0, num ?? 0))}%`,
                                  }}
                                />
                              </span>
                            </div>
                          );
                        })}
                      </div>
                      <div className="summary-row__tally rv-tally">
                        {tallies?.[side]?.length ? (
                          tallies[side].map(({ cls, count }) => (
                            <span
                              className="tally rv-tally__chip"
                              key={cls}
                              title={`${cls}: ${count}`}
                            >
                              <MoveBadge classification={cls} size="sm" />
                              <span className="tally__count">{count}</span>
                            </span>
                          ))
                        ) : (
                          <span className="summary-row__none">No moves</span>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>

              <div className="rv-next-mission">
                <div className="rv-next-mission__copy">
                  <span className="rv-eyebrow">Next mission</span>
                  <p className="rv-next-mission__title">
                    {mistakePlies.length > 0
                      ? `${mistakePlies.length} mistake${mistakePlies.length === 1 ? "" : "s"} to conquer`
                      : "Clean sheet — replay the highlights"}
                  </p>
                </div>
                <div className="rv-next-mission__actions">
                  {mistakePlies.length > 0 ? (
                    <button
                      type="button"
                      className="plaque plaque--sun plaque--sm rv-cta"
                      onClick={() => goTo(mistakePlies[0])}
                    >
                      Jump to first mistake
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="plaque plaque--sun plaque--sm rv-cta"
                      onClick={() => goTo(1)}
                      disabled={total === 0}
                    >
                      Replay from move 1
                    </button>
                  )}
                  {onTrainMistakes && (
                    <button
                      type="button"
                      className="plaque plaque--line plaque--sm"
                      onClick={onTrainMistakes}
                    >
                      Train mistakes
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="jump-row rv-jump">
              <button
                type="button"
                className="plaque plaque--line plaque--sm"
                onClick={() => jumpMistake(-1)}
                disabled={mistakePlies.length === 0}
                title="Previous mistake (Shift + M)"
              >
                Prev mistake
              </button>
              <button
                type="button"
                className="plaque plaque--line plaque--sm"
                onClick={() => jumpMistake(1)}
                disabled={mistakePlies.length === 0}
                title="Next mistake (M)"
              >
                Next mistake
                {mistakePlies.length > 0 ? ` · ${mistakePlies.length}` : ""}
              </button>
            </div>

            <div className="arcade-mission arcade-mission--boss rv-mission">
              <div className="arcade-mission__head">
                <span className="arcade-mission__glyph" aria-hidden="true">⚔️</span>
                <div className="rv-mission__titles">
                  <span className="arcade-mission__k">MISSION</span>
                  <p className="arcade-mission__title">{mistakePlies.length > 0 ? `Defeat ${mistakePlies.length} mistake${mistakePlies.length === 1 ? "" : "s"}` : "Clean game"}</p>
                </div>
                <span className="rv-chip rv-chip--cyan rv-mission__reward">
                  +{questRewardXp} XP quest
                </span>
              </div>
              <div className="rv-mission__pips" aria-hidden="true">
                {Array.from({ length: questTarget }).map((_, i) => (
                  <span key={i} className={i < questProgress ? "is-on" : ""} />
                ))}
              </div>
              <p className="arcade-mission__sub">
                Quest: {gamification?.quest?.progress ?? 0}/{gamification?.quest?.target ?? 3} fixed
                <span className="arcade-reward rv-mission__inline">+15 XP review</span>
              </p>
            </div>

            <div
              className={`move-card rv-card rv-move-card${activeMove ? "" : " is-start"}`}
              style={{ "--card-accent": cardColor }}
            >
              {activeMove ? (
                <>
                  <div className="rv-move-card__eyebrow">
                    <span className="rv-eyebrow">
                      {retry ? "Retry challenge" : "Move verdict"}
                    </span>
                    <span className="rv-move-card__ply">PLY {pad(safePly)}</span>
                  </div>
                  <div className="move-card__head">
                    <MoveBadge classification={activeMove.classification} size="lg" />
                    <div>
                      <p className="move-card__title">
                        {CLASS_META[activeMove.classification]?.label ??
                          activeMove.classification}
                      </p>
                      <p className="move-card__sub">
                        Move {pad(activeMove.moveNumber)} ·{" "}
                        {activeMove.color === "w" ? "White" : "Black"} ·{" "}
                        {activeMove.san}
                      </p>
                    </div>
                  </div>

                  <p className="move-card__note move-card__why">{reasonText}</p>

                  <div className="move-compare" aria-label="Played versus best move">
                    <div className="move-compare__row">
                      <span className="move-compare__k">Played</span>
                      <span className="move-compare__v">{activeMove.san}</span>
                      {playedIsBest && <span className="move-compare__tag is-good">best</span>}
                    </div>
                    <div className="move-compare__row">
                      <span className="move-compare__k">Best</span>
                      <span className="move-compare__v">
                        {retry && !retry.solved ? "find it" : (bestSan ?? activeMove.bestMove ?? "—")}
                      </span>
                    </div>
                    {!playedIsBest && activeMove.secondMove && activeMove.secondMove !== activeMove.bestMove && (
                      <div className="move-compare__row move-compare__row--muted">
                        <span className="move-compare__k">Alt</span>
                        <span className="move-compare__v">{bestMoveSan(activeMove.fenBefore, activeMove.secondMove) ?? activeMove.secondMove}</span>
                      </div>
                    )}
                  </div>

                  {settings.showMotifNotes && activeMotifs?.chips?.length > 0 && (
                    <div className="move-card__motifs">
                      {activeMotifs.chips.map((chip) => (
                        <span key={chip} className="motif-chip">{chip}</span>
                      ))}
                    </div>
                  )}
                  {settings.showMotifNotes && activeMotifs?.sentence && activeMotifs.sentence !== "Quiet improvement." && (
                    <p className="move-card__note">{activeMotifs.sentence}</p>
                  )}

                  <div className="move-card__kpis" aria-label="Move KPIs">
                    <div className="specs move-card__specs move-card__specs--primary">
                      <div className="spec">
                        <span className="spec__k">Eval after</span>
                        <span className="spec__lead" aria-hidden="true" />
                        <span className="spec__v">{formatEval(activeMove.evalAfter)}</span>
                      </div>
                      {typeof (activeMove.expectedLoss ?? activeMove.classificationLoss) === "number" && (
                        <div className="spec">
                          <span className="spec__k">EP loss</span>
                          <span className="spec__lead" aria-hidden="true" />
                          <span className="spec__v">{Number(activeMove.expectedLoss ?? activeMove.classificationLoss).toFixed(1)}</span>
                        </div>
                      )}
                      {typeof activeMove.accuracy === "number" && (
                        <div className="spec">
                          <span className="spec__k">Accuracy</span>
                          <span className="spec__lead" aria-hidden="true" />
                          <span className="spec__v">{activeMove.accuracy.toFixed(1)}%</span>
                        </div>
                      )}
                    </div>
                    <details className="move-card__kpis-more">
                      <summary className="micro move-card__kpis-toggle">More details</summary>
                      <div className="specs move-card__specs move-card__specs--secondary">
                        <div className="spec">
                          <span className="spec__k">Played</span>
                          <span className="spec__lead" aria-hidden="true" />
                          <span className="spec__v">{activeMove.san}</span>
                        </div>
                        <div className="spec">
                          <span className="spec__k">Best</span>
                          <span className="spec__lead" aria-hidden="true" />
                          <span className="spec__v">{bestSan ?? activeMove.bestMove ?? "—"}</span>
                        </div>
                        {(activeMove.reason || activeMove.classification) && (
                          <div className="spec">
                            <span className="spec__k">Reason</span>
                            <span className="spec__lead" aria-hidden="true" />
                            <span className="spec__v">{activeMove.reason || activeMove.classification}</span>
                          </div>
                        )}
                      </div>
                    </details>
                  </div>

                  {retry ? (
                    <div className={`retry-box rv-retry-box${retry.solved ? " is-solved" : ""}`}>
                      <div className="rv-retry-box__head">
                        <span className="rv-retry-box__icon" aria-hidden="true">
                          {retry.solved ? "🏆" : "🎯"}
                        </span>
                        <span className="rv-eyebrow">
                          {retry.solved ? "Victory! +20 XP" : "Boss move · find the best continuation"}
                        </span>
                      </div>
                      <p
                        className={`feedback retry-box__feedback is-${retry.feedback?.kind ?? "near"}`}
                        role="status"
                      >
                        {retry.feedback
                          ? retry.feedback.text
                          : `Board reset to before ${activeMove.san}. Drag the move you would play now.`}
                      </p>
                      <button
                        type="button"
                        className="plaque plaque--sun plaque--sm move-card__primary"
                        onClick={() => setRetry(null)}
                      >
                        {retry.solved ? "Back to review" : "Cancel retry"}
                      </button>
                    </div>
                  ) : (
                    <div className="move-card__actions">
                      <button
                        type="button"
                        className="plaque plaque--sun plaque--sm move-card__primary"
                        onClick={primaryAction.onClick}
                        disabled={primaryAction.disabled}
                      >
                        {primaryAction.label}
                      </button>
                      {primaryAction.key !== "next-mistake" && mistakePlies.length > 0 && (
                        <button
                          type="button"
                          className="plaque plaque--line plaque--sm move-card__secondary"
                          onClick={() => jumpMistake(1)}
                        >
                          Next mistake
                        </button>
                      )}
                      {primaryAction.key === "retry" && null}
                    </div>
                  )}

                  {activeMove && !retry && !playedIsBest && bestSan && (
                    <p className="move-card__hint">
                      Arrow shows the engine pick: {bestSan}
                    </p>
                  )}
                </>
              ) : (
                <>
                  <div className="rv-move-card__eyebrow">
                    <span className="rv-eyebrow">Kick-off</span>
                    <span className="rv-move-card__ply">PLY 00</span>
                  </div>
                  <p className="move-card__title">Starting position</p>
                  <p className="move-card__sub">
                    Opening: <strong>{openingName || "Uncommon Opening"}</strong>
                  </p>
                  <p className="move-card__note">
                    Step through the game from the first move. Click any move on
                    the list or use the arrow keys. Press ? for shortcuts.
                  </p>
                  <div className="move-card__actions">
                    <button
                      type="button"
                      className="plaque plaque--sun plaque--sm move-card__primary"
                      onClick={primaryAction.onClick}
                      disabled={primaryAction.disabled}
                    >
                      {primaryAction.label}
                    </button>
                  </div>
                </>
              )}
            </div>

            {moments.length > 0 && (
              <div className="key-moments rv-keymoments">
                <div className="panel-head key-moments__head">
                  <span className="micro">Key moments</span>
                  <span className="panel-head__meta">{moments.length}</span>
                </div>
                <div className="key-moments__list">
                  {moments.map((m) => {
                    const dotColor =
                      m.kind === "brilliant" ? CLASS_COLORS.Brilliant :
                      m.kind === "great" ? CLASS_COLORS.Great :
                      m.kind === "tricky" ? CLASS_COLORS.Tricky :
                      m.kind === "blunder" ? CLASS_COLORS.Blunder :
                      m.kind === "mistake" ? CLASS_COLORS.Mistake :
                      m.kind === "missed-opportunity" ? CLASS_COLORS.Miss :
                      m.kind === "missed-mate" ? CLASS_COLORS.Blunder :
                      "var(--ink-muted)";
                    return (
                      <button
                        key={`${m.index}-${m.kind}`}
                        type="button"
                        className="key-moment-chip"
                        style={{ "--moment-color": dotColor }}
                        onClick={() => goTo(m.index + 1)}
                        title={`Jump to ply ${m.index + 1}`}
                      >
                        <span className="key-moment-chip__dot" aria-hidden="true" />
                        <span className="key-moment-chip__label">{m.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <details ref={movesRef} className="move-list-disclosure rv-moves">
              <summary className="panel-head panel-head--moves move-list-disclosure__summary">
                <span className="micro">Moves</span>
                <span className="panel-head__meta">{pairs.length} moves</span>
              </summary>

              <div className="move-pairs" ref={listRef}>
                {pairs.map((pair) => (
                  <div className="move-pair" key={pair.num}>
                    <span className="move-pair__num">{pair.num}.</span>
                    <MoveCell
                      move={pair.white}
                      isActive={pair.white.ply === safePly}
                      cellRef={pair.white.ply === safePly ? activeCellRef : null}
                      onSelect={() => goTo(pair.white.ply)}
                    />
                    <MoveCell
                      move={pair.black}
                      isActive={pair.black?.ply === safePly}
                      cellRef={
                        pair.black?.ply === safePly ? activeCellRef : null
                      }
                      onSelect={() => pair.black && goTo(pair.black.ply)}
                    />
                  </div>
                ))}
              </div>
            </details>
          </aside>
        )}
      </div>

      {showShortcuts && <ShortcutsModal onClose={() => setShowShortcuts(false)} />}
      {showSettings && (
        <ReviewSettings
          settings={settings}
          onChange={handleSaveReviewSettings}
          onClose={() => setShowSettings(false)}
        />
      )}
      {showProgress && (
        <ProgressDrawer
          open={showProgress}
          onClose={() => setShowProgress(false)}
          onTrainMistakes={onTrainMistakes}
          onDrillFirstMiss={handleDrillFirstMiss}
        />
      )}
    </>
  );
}
