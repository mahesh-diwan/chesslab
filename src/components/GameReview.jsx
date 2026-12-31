import { useEffect, useMemo, useRef, useState } from "react";
import { Chess } from "chess.js";
import { Chessboard } from "react-chessboard";
import { analyzeReviewGame } from "../engine/reviewPipeline";
import { barPercent, formatEval as formatEvalValue } from "../engine/evaluation";
import {
  buildEvalGraphPoints,
  graphCursorPoint,
  graphPlyFromRatio,
} from "../engine/reviewGraph";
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
  {
    id: "quick",
    label: "Quick Review",
    kind: "quick",
    detail: "Stockfish 19 Lite · every position · ~180ms each",
  },
  {
    id: "full",
    label: "Full Review",
    kind: "full",
    detail: "Stockfish 19 Full · deep critical pass · ~900ms each",
  },
];

function modeForId(id) {
  return ANALYSIS_MODES.find((mode) => mode.id === id) ?? ANALYSIS_MODES[0];
}

function modeKind(mode) {
  if (!mode) return "quick";
  if (mode.kind === "full" || mode.requestedKind === "full") return "full";
  if (mode.kind === "verified" || mode.kind === "deep") return "full";
  return "quick";
}

function modeLabel(mode) {
  const kind = modeKind(mode);
  if (kind === "full") return "Full Review";
  return "Quick Review";
}

function sameMode(a, b) {
  if (!a || !b) return false;
  return modeKind(a) === modeKind(b);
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

function formatEval(cp, mate = null) {
  return formatEvalValue({ cp, mate });
}

function evalOfMove(move, which = "after") {
  if (!move) return { cp: 0, mate: null };
  const cpKey = which === "before" ? "evalBefore" : "evalAfter";
  const mateKey = which === "before" ? "mateBefore" : "mateAfter";
  return {
    cp: Number.isFinite(move[cpKey]) ? move[cpKey] : 0,
    mate: move[mateKey] ?? null,
  };
}

function lineToSans(fen, uciTokens) {
  if (!fen || !Array.isArray(uciTokens) || uciTokens.length === 0) {
    return { sans: [], fen };
  }
  const game = new Chess(fen);
  const sans = [];
  for (const token of uciTokens) {
    if (!token || token === "(none)") break;
    try {
      const move = game.move({
        from: token.slice(0, 2),
        to: token.slice(2, 4),
        promotion: token[4] || "q",
      });
      if (!move) break;
      sans.push(move.san);
    } catch {
      break;
    }
  }
  return { sans, fen: game.fen() };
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
  const safePly = Math.min(Math.max(Number(ply) || 0, 0), total);
  const cursor = graphCursorPoint(points, safePly);
  const cursorX = xOf(safePly);
  const cursorY = yOf(cursor?.value ?? 50);

  function handleClick(event) {
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width) return;
    const ratio = (event.clientX - rect.left) / rect.width;
    onJump(graphPlyFromRatio(ratio, total));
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
          .map((p, index) => ({ ...p, _key: `${p.ply}-${index}` }))
          .filter((p) => p.critical || GRAPH_MARK_CLASSES.includes(p.cls))
          .map((p) => (
            <circle
              key={p._key}
              cx={xOf(p.ply)}
              cy={yOf(p.value)}
              r={p.critical ? "3.2" : "2.4"}
              className={`eval-graph__marker${p.critical ? " eval-graph__marker--critical" : ""}`}
              style={{
                fill: CLASS_COLORS[p.cls] ?? "var(--accent)",
              }}
            >
              <title>{`Ply ${p.ply}${p.critical ? " · critical" : ""}`}</title>
            </circle>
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
    return <span className="rv-mv rv-mv--empty" aria-hidden="true" />;
  }
  const meta = CLASS_META[move.classification];
  const color = CLASS_COLORS[move.classification] ?? "var(--muted)";
  return (
    <button
      type="button"
      ref={cellRef}
      className={`rv-mv${isActive ? " is-active" : ""}`}
      style={{ "--mv-color": color }}
      onClick={onSelect}
      aria-current={isActive ? "true" : undefined}
      aria-label={`${move.san}, ${move.label ?? meta?.label ?? move.classification}, ${formatEval(move.evalAfter, move.mateAfter)}`}
    >
      <span className="rv-mv__top">
        <span className="rv-mv__san">{move.san}</span>
        <span className="rv-mv__eval">{formatEval(move.evalAfter, move.mateAfter)}</span>
      </span>
      <span className="rv-mv__verdict">
        <span aria-hidden="true">{meta?.glyph ?? "·"}</span>
        {move.label ?? meta?.label ?? move.classification}
        {move.critical ? " · critical" : ""}
      </span>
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
  const [showLoad, setShowLoad] = useState(false);
  const [lastArchiveId, setLastArchiveId] = useState(null);
  const [currentOpening, setCurrentOpening] = useState("");
  const listRef = useRef(null);
  const activeCellRef = useRef(null);
  const boardRef = useRef(null);
  const fileRef = useRef(null);
  const drawerRef = useRef(null);

  const abortRef = useRef(null);
  const settingsRef = useRef(settings);
  const archiveRef = useRef(archive);
  const modeIdRef = useRef(modeId);

  useEffect(() => { settingsRef.current = settings; }, [settings]);
  useEffect(() => { archiveRef.current = archive; }, [archive]);
  useEffect(() => { modeIdRef.current = modeId; }, [modeId]);

  const mode = modeForId(modeId);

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

  useEffect(() => {
    if (!showLoad) return;
    const panel = drawerRef.current;
    if (!panel) return;
    const previous =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const prevHtmlOverflow = document.documentElement.style.overflow;
    const prevBodyOverflow = document.body.style.overflow;
    document.documentElement.style.overflow = "hidden";
    document.body.style.overflow = "hidden";

    const focusables = () =>
      Array.from(
        panel.querySelectorAll(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])'
        )
      ).filter(
        (el) =>
          !el.classList.contains("sr-only") &&
          !el.closest("[hidden]") &&
          el.getClientRects().length > 0
      );

    panel.focus({ preventScroll: true });

    const onKeyDown = (event) => {
      if (event.key !== "Tab") return;
      const items = focusables();
      if (items.length === 0) {
        event.preventDefault();
        panel.focus({ preventScroll: true });
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      const inside = items.includes(active);
      if (event.shiftKey) {
        if (!inside || active === first) {
          event.preventDefault();
          last.focus();
        }
      } else if (!inside || active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    panel.addEventListener("keydown", onKeyDown);
    return () => {
      panel.removeEventListener("keydown", onKeyDown);
      document.documentElement.style.overflow = prevHtmlOverflow;
      document.body.style.overflow = prevBodyOverflow;
      if (previous && document.contains(previous)) {
        previous.focus({ preventScroll: true });
      }
    };
  }, [showLoad]);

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
  const engineEvidence = activeMove?.bestMove
    ? (() => {
        const playedEval = formatEval(activeMove.evalAfter, activeMove.mateAfter);
        const bestEval = formatEval(activeMove.evalBefore, activeMove.mateBefore);
        const best = bestMoveSan(activeMove.fenBefore, activeMove.bestMove) ?? activeMove.bestMove;
        const diff = Number.isFinite(activeMove.expectedLoss)
          ? ` · ${activeMove.expectedLoss.toFixed(1)} EP loss`
          : "";
        return `Engine: ${best} (${bestEval}) was best; ${activeMove.san} leaves ${playedEval}${diff}.`;
      })()
    : "";

  /* ---- navigation ---- */
  function playPlySound(ply) {
    if (!hasAnalysis || ply <= 0) return;
    const move = analysis[ply - 1];
    if (!move) return;
    try {
      const g = new Chess(move.fenBefore);
      const m = g.move(move.san);
      if (m) playMoveSound(m, { check: g.inCheck(), mate: g.isCheckmate() });
    } catch {}
  }

  function goTo(ply) {
    if (!hasAnalysis) return;
    const next = Math.min(Math.max(ply, 0), total);
    if (next !== safePly) playPlySound(next);
    setPlaying(false);
    setRetry(null);
    setExplore({ on: false, fen: null, sans: [] });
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
    const onKey = (event) => {
      const tag = event.target?.tagName;
      if (event.key === "Escape") {
        if (showLoad) {
          event.preventDefault();
          setShowLoad(false);
        } else if (showShortcuts) {
          event.preventDefault();
          setShowShortcuts(false);
        } else if (showProgress) {
          event.preventDefault();
          setShowProgress(false);
        } else if (showSettings) {
          event.preventDefault();
          setShowSettings(false);
        } else if (retry) {
          event.preventDefault();
          setRetry(null);
        }
        return;
      }
      if (
        tag === "INPUT" ||
        tag === "SELECT" ||
        tag === "TEXTAREA" ||
        event.target?.isContentEditable
      ) {
        return;
      }
      if (!hasAnalysis) return;
      if (showLoad || showProgress || showSettings) return;
      if (event.key === "?") {
        event.preventDefault();
        setShowShortcuts((open) => !open);
        return;
      }
      if (showShortcuts) return;
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        goTo(safePly - 1);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        goTo(safePly + 1);
      } else if (event.key === "Home") {
        event.preventDefault();
        goTo(0);
      } else if (event.key === "End") {
        event.preventDefault();
        goTo(total);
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
  }, [hasAnalysis, total, playing, safePly, showShortcuts, retry, mistakePlies, showProgress, showLoad, showSettings]);

  /* ---- autoplay ---- */
  useEffect(() => {
    if (!playing || !hasAnalysis) return;
    if (safePly >= total) {
      setPlaying(false);
      return;
    }
    const id = setTimeout(() => {
      const next = Math.min(total, safePly + 1);
      playPlySound(next);
      setCurrentPly(next);
    }, settings.autoplayDelayMs ?? 850);
    return () => clearTimeout(id);
  }, [playing, hasAnalysis, safePly, total, settings.autoplayDelayMs, analysis]);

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

  const graphPoints = useMemo(
    () => (hasAnalysis ? buildEvalGraphPoints(analysis) : []),
    [analysis, hasAnalysis]
  );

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
    setShowLoad(false);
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
    const recordMode =
      modeKind(record.mode ?? record.lastRun?.mode) === "full" ? "full" : "quick";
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
      setShowLoad(true);
      return;
    }
    setShowLoad(false);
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
    setProgress({ stage: "loading", engine: runMode.kind, done: 0, total: 0 });
    setAnalysis(null);
    const startedAt = performance.now();
    try {
      const ratingNum = Number(playerRating);
      const result = await analyzeReviewGame(
        engine,
        gamePgn,
        {
          kind: runMode.kind,
          rating: Number.isFinite(ratingNum) && ratingNum > 0 ? ratingNum : undefined,
          signal: controller.signal,
        },
        (event) => {
          if (controller.signal.aborted) return;
          setProgress((prev) => {
            if (event.stage === "download") return { ...prev, ...event };
            if (event.stage === "scan" || event.stage === "critical") {
              return { ...prev, ...event };
            }
            return { ...(prev ?? {}), ...event };
          });
        }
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
      const runMeta = result.meta ?? {};
      const modeMeta = {
        kind: modeKind({ kind: runMeta.requestedKind ?? runMode.kind }),
        engineType: runMeta.engineType ?? runMode.kind,
        depth: Number.isFinite(runMeta.averageDepth)
          ? Math.round(runMeta.averageDepth * 10) / 10
          : null,
        engine: runMeta.actualEngineLabel ?? null,
      };
      const runInfo = {
        ms: Number.isFinite(runMeta.totalMs)
          ? runMeta.totalMs
          : performance.now() - startedAt,
        plies: result.length,
        depth: modeMeta.depth,
        mode: modeMeta,
        label: modeLabel(modeMeta),
        requestedKind: runMeta.requestedKind ?? runMode.kind,
        engineType: runMeta.engineType ?? runMode.kind,
        fallback: Boolean(runMeta.fallback),
        warning: runMeta.warning ?? null,
        criticalSelected: runMeta.criticalSelected ?? 0,
        criticalAnalyzed: runMeta.criticalAnalyzed ?? 0,
        criticalCount: runMeta.criticalCount ?? 0,
        criticalSkippedForBudget: runMeta.criticalSkippedForBudget ?? 0,
        provisionalCount: runMeta.provisionalCount ?? 0,
        cacheHits: runMeta.cacheHits ?? 0,
        cacheHitRate: runMeta.cacheHitRate ?? 0,
        averageDepth: runMeta.averageDepth ?? null,
        maxDepth: runMeta.maxDepth ?? null,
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
      playMoveSound(move, { check: chess.inCheck(), mate: chess.isCheckmate() });
      playUiSound("success");
      setRetry({
        fen: chess.fen(),
        solved: true,
        feedback: {
          kind: "good",
          text: `Found it. ${bestSan ?? activeMove.bestMove} was the move.`,
        },
      });
      return true;
    }
    playUiSound("error");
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
  const startEval = hasAnalysis && analysis[0]
    ? { cp: analysis[0].evalBefore ?? 0, mate: analysis[0].mateBefore ?? null }
    : { cp: 0, mate: null };
  const activeEval = activeMove
    ? retry
      ? evalOfMove(activeMove, "before")
      : evalOfMove(activeMove, "after")
    : startEval;
  const evalCp = activeEval.cp;
  const whiteWin = barPercent(activeEval);

  const bestSan = activeMove
    ? bestMoveSan(activeMove.fenBefore, activeMove.bestMove)
    : null;
  const bestLineTokens = activeMove?.pvTokens?.length
    ? activeMove.pvTokens
    : activeMove?.pv
      ? String(activeMove.pv).trim().split(/\s+/)
      : [];
  const bestLine = activeMove
    ? lineToSans(activeMove.fenBefore, bestLineTokens)
    : { sans: [], fen: null };
  const showBestLine = () => {
    if (!activeMove || bestLine.sans.length === 0) return;
    setRetry(null);
    setPlaying(false);
    setExplore({ on: true, fen: bestLine.fen, sans: bestLine.sans });
  };
  const bestUci =
    activeMove?.bestMove && activeMove.bestMove !== "(none)"
      ? activeMove.bestMove
      : null;
  const bestArrow = bestUci
    ? [
        {
          startSquare: bestUci.slice(0, 2),
          endSquare: bestUci.slice(2, 4),
          color: "#ff6b3d",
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
        backgroundColor: "rgba(255, 107, 61, 0.24)",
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
    progress?.stage === "download" && Number.isFinite(progress.percent)
      ? progress.percent
      : progress && progress.total > 0
        ? Math.round((progress.done / progress.total) * 100)
        : 0;

  let readout = "Awaiting game";
  if (analyzing) {
    const stageLabel =
      progress?.stage === "download"
        ? "Downloading Full engine"
        : progress?.stage === "critical"
          ? "Verifying critical moves"
          : "Analysing";
    readout =
      progress?.stage === "download"
        ? `${stageLabel} ${progressPct}%`
        : progress && progress.total > 0
          ? `${stageLabel} ${pad(progress.done)} / ${pad(progress.total)} · ${elapsed.toFixed(1)}s`
          : `${stageLabel}… ${elapsed.toFixed(1)}s`;
  } else if (hasAnalysis) {
    readout = retry
      ? retry.solved
        ? "Retry solved"
        : "Retry · find the best move"
      : safePly === 0
        ? `Starting position · White to move${openingName ? ` · ${openingName}` : ""}`
        : `Move ${pad(safePly)} / ${pad(total)} · ${activeMove.label ?? activeMove.classification} · ${formatEval(activeMove.evalAfter, activeMove.mateAfter)}${activeMove.critical ? " · critical" : ""}`;
  }

  const cardColor = activeMove
    ? CLASS_COLORS[activeMove.classification] ?? "var(--ink-muted)"
    : "var(--ink-faint)";
  const primaryAction = canRetry
    ? { key: "retry", label: "Retry move", onClick: startRetry, disabled: false }
    : mistakePlies.length > 0
      ? { key: "next-mistake", label: `Next mistake${mistakePlies.length ? ` (${mistakePlies.length})` : ""}`, onClick: () => jumpMistake(1), disabled: false }
      : analysedPgn
        ? { key: "analyze", label: "Re-analyse", onClick: () => handleAnalyze(analysedPgn), disabled: busy || !engine }
        : { key: "analyze", label: "Analyse sample", onClick: () => handleAnalyze(SAMPLE_PGN), disabled: busy || !engine };

  return (
    <>
      <div className="rv-toolbar">
        <div className="rv-toolbar__info">
          <span className="rv-toolbar__title">Game review</span>
          <span className="rv-toolbar__meta">
            {lastRun?.engineType === "full" ? "Stockfish 19 Full" : "Stockfish 19 Lite"} · {modeLabel(lastRun?.mode ?? mode)}
            {lastRun ? ` · ${(lastRun.ms / 1000).toFixed(1)}s` : ""}
            {lastRun?.plies ? ` · ${lastRun.plies} plies` : ""}
            {lastRun?.criticalCount ? ` · ${lastRun.criticalAnalyzed}/${lastRun.criticalCount} critical` : ""}
            {lastRun?.provisionalCount ? ` · ${lastRun.provisionalCount} provisional` : ""}
            {" · "}
            {engine ? "ready" : "starting"}
          </span>
        </div>
        <div className="rv-toolbar__actions">
          <button
            type="button"
            className="rv-btn rv-btn--load"
            onClick={() => setShowLoad(true)}
            aria-haspopup="dialog"
          >
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 3v12m0 0l-4-4m4 4l4-4M4 21h16" />
            </svg>
            Load game
          </button>
          <button type="button" className="rv-btn" onClick={() => setShowProgress(true)}>
            Progress
          </button>
          <button type="button" className="rv-btn" onClick={() => setShowSettings(true)}>
            Settings
          </button>
        </div>
      </div>

      {!hasAnalysis && !analyzing && (
        <section className="rv-welcome">
          <div className="rv-welcome__card">
            <span className="rv-welcome__glyph" aria-hidden="true">♞</span>
            <h2 className="rv-welcome__title">
              {pgn ? "Your last game is ready" : "Load a game to review"}
            </h2>
            <p className="rv-welcome__text">
              {pgn
                ? "A finished game from Play is waiting. Analyse it to grade every move and find what to fix."
                : "Fetch from Chess.com, upload a PGN, or try the sample. Stockfish grades every move and shows the ones to fix."}
            </p>
            <div className="rv-welcome__actions">
              {pgn ? (
                <>
                  <button
                    type="button"
                    className="rv-btn rv-btn--primary"
                    onClick={() => handleAnalyze(pgn)}
                    disabled={busy || !engine}
                  >
                    Analyse last game
                  </button>
                  <button type="button" className="rv-btn" onClick={() => setShowLoad(true)}>
                    Load another game
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="rv-btn rv-btn--primary"
                    onClick={() => setShowLoad(true)}
                  >
                    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M12 3v12m0 0l-4-4m4 4l4-4M4 21h16" />
                    </svg>
                    Load game
                  </button>
                  <button
                    type="button"
                    className="rv-btn"
                    onClick={() => handleAnalyze(SAMPLE_PGN)}
                    disabled={busy || !engine}
                  >
                    Try a sample game
                  </button>
                </>
              )}
            </div>
            {error && (
              <p className="notice notice--error rv-welcome__error" role="alert">
                {error}
              </p>
            )}
            <p className="rv-welcome__hint">Chess.com · PGN upload · saved games</p>
          </div>
        </section>
      )}

      {analyzing && (
        <section className="rv-scanning">
          <div className="board-empty board-empty--scanning rv-scan rv-scanning__card">
            <span className="board-empty__glyph rv-scan__glyph" aria-hidden="true">
              ♞
            </span>
            <p className="rv-scan__title">
              {progress?.stage === "download"
                ? "Loading Stockfish 19 Full…"
                : "Analysing your game…"}
            </p>
            <p className="board-empty__text">
              {progress?.stage === "download"
                ? `One-time download · ${progress.loaded != null && progress.total != null ? `${(progress.loaded / 1048576).toFixed(1)} / ${(progress.total / 1048576).toFixed(1)} MB` : "starting"}${progress.speedText ? ` · ${progress.speedText}` : ""}${progress.etaText ? ` · ETA ${progress.etaText}` : ""}`
                : "Stockfish is reading every move. Verdicts land when the scan ends."}
            </p>
            <div className="rv-scan__bar">
              <div className="progress" aria-hidden="true">
                <span className="progress__fill" style={{ width: `${progressPct}%` }} />
              </div>
              <span className="rv-scan__pct">{progressPct}%</span>
            </div>
            <div className="rv-scan__meta">
              <span>
                {progress?.stage === "download"
                  ? "Downloading Full engine"
                  : progress?.stage === "critical"
                    ? "Verifying critical moves"
                    : "Analysing"}
              </span>
              <span>{elapsed.toFixed(1)}s</span>
            </div>
          </div>
        </section>
      )}

      {hasAnalysis && lastRun?.warning && (
        <p className="notice rv-warning" role="status">{lastRun.warning}</p>
      )}

      {hasAnalysis && (
        <div className="rv-workspace">
          <div className="work-col rv-stage" ref={boardRef}>
            <div className="rv-stage__meta">
              <span className="rv-stage__label">Review board</span>
              <span className={`rv-stage__readout${analyzing ? " is-live" : ""}`}>
                {explore.on ? `Explore: ${(explore.sans || []).join(" ") || "make a move"}` : readout}
              </span>
            </div>

            <PlayerStrip {...metaFor(topSide)} position="top" result={gameMeta?.result} />

            <div className="board-plate rv-boardplate">
              <span className="tick tick--tl" aria-hidden="true" />
              <span className="tick tick--tr" aria-hidden="true" />
              <span className="tick tick--bl" aria-hidden="true" />
              <span className="tick tick--br" aria-hidden="true" />
              <div className="board-stage">
                <div className="eval-bar-wrap">
                  <div
                    className="eval-bar"
                    role="img"
                    aria-label={`Evaluation ${formatEval(evalCp, activeEval.mate)}`}
                  >
                    <span className="eval-bar__fill" style={{ height: `${whiteWin}%` }} />
                    <span className="eval-bar__mid" aria-hidden="true" />
                    <span className="eval-bar__score" aria-hidden="true">{formatEval(evalCp, activeEval.mate)}</span>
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
                        <MoveBadge classification={activeMove.classification} label={activeMove.label} size="sm" />
                      </div>
                    );
                  })()}
                </div>
              </div>
            </div>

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
          </div>

          <aside className="rv-sidepanel">
            <div
              className={`rv-current${activeMove ? "" : " is-start"}`}
              style={{ "--card-accent": cardColor }}
            >
              {activeMove ? (
                <>
                  <div className="rv-current__head">
                    <span className="rv-eyebrow">{retry ? "Retry challenge" : "Current move"}</span>
                    <span className="rv-current__ply">PLY {pad(safePly)}</span>
                  </div>
                  <div className="rv-current__main">
                    <MoveBadge classification={activeMove.classification} label={activeMove.label} size="lg" />
                    <div className="rv-current__ident">
                      <span className="rv-current__label" style={{ color: cardColor }}>
                        {activeMove.label ?? CLASS_META[activeMove.classification]?.label ?? activeMove.classification}
                        {activeMove.critical ? " · critical" : ""}
                      </span>
                      <span className="rv-current__sub">
                        {activeMove.san} · Move {pad(activeMove.moveNumber)} · {activeMove.color === "w" ? "White" : "Black"}
                        {activeMove.depth ? ` · d${activeMove.depth}` : ""}
                        {activeMove.verified ? " · verified" : activeMove.provisional ? " · provisional" : ""}
                      </span>
                    </div>
                    <span className="rv-current__eval">{formatEval(activeMove.evalAfter, activeMove.mateAfter)}</span>
                  </div>

                  <p className="rv-current__note">
                    {reasonText}
                    {activeMove.provisional ? " Provisional: budget-limited or shallow search." : ""}
                  </p>
                  {engineEvidence && (
                    <p className="rv-current__evidence">{engineEvidence}</p>
                  )}

                  <div className="rv-compare">
                    <div className="rv-compare__row">
                      <span className="rv-compare__k">Before</span>
                      <span className="rv-compare__v">{formatEval(activeMove.evalBefore, activeMove.mateBefore)}</span>
                      <span className="rv-compare__best">actual eval</span>
                    </div>
                    <div className="rv-compare__row">
                      <span className="rv-compare__k">Played</span>
                      <span className="rv-compare__v">{activeMove.san}</span>
                      <span className="rv-compare__v">{formatEval(activeMove.evalAfter, activeMove.mateAfter)}</span>
                      {playedIsBest && <span className="rv-compare__best">best</span>}
                    </div>
                    <div className="rv-compare__row">
                      <span className="rv-compare__k">Best</span>
                      <span className="rv-compare__v">
                        {retry && !retry.solved ? "find it" : (bestSan ?? activeMove.bestMove ?? "—")}
                      </span>
                    </div>
                    {activeMove.secondMove && activeMove.secondMove !== activeMove.bestMove && (
                      <div className="rv-compare__row rv-compare__row--muted">
                        <span className="rv-compare__k">Alt</span>
                        <span className="rv-compare__v">
                          {bestMoveSan(activeMove.fenBefore, activeMove.secondMove) ?? activeMove.secondMove}
                          {activeMove.pvGapWin != null ? ` · ${Number(activeMove.pvGapWin).toFixed(1)} EP gap` : ""}
                        </span>
                      </div>
                    )}
                    {bestLine.sans.length > 0 && (
                      <div className="rv-compare__row rv-compare__row--muted">
                        <span className="rv-compare__k">Line</span>
                        <span className="rv-compare__v rv-compare__line">
                          {bestLine.sans.slice(0, 8).join(" ")}
                        </span>
                      </div>
                    )}
                    {Number.isFinite(activeMove.expectedLoss) && (
                      <div className="rv-compare__row rv-compare__row--muted">
                        <span className="rv-compare__k">Diff</span>
                        <span className="rv-compare__v">
                          {activeMove.expectedLoss.toFixed(1)} EP loss
                          {Number.isFinite(activeMove.cpLoss) ? ` · ${Math.round(activeMove.cpLoss)} cp` : ""}
                        </span>
                      </div>
                    )}
                  </div>

                  {settings.showMotifNotes && activeMotifs?.chips?.length > 0 && (
                    <div className="rv-motifs">
                      {activeMotifs.chips.map((chip) => (
                        <span key={chip} className="rv-motif">{chip}</span>
                      ))}
                    </div>
                  )}

                  {retry ? (
                    <div className={`rv-retry${retry.solved ? " is-solved" : ""}`}>
                      <p
                        className={`feedback rv-retry__msg is-${retry.feedback?.kind ?? "near"}`}
                        role="status"
                      >
                        {retry.feedback
                          ? retry.feedback.text
                          : `Board reset to before ${activeMove.san}. Drag the move you would play now.`}
                      </p>
                      <button
                        type="button"
                        className="rv-btn rv-btn--primary rv-current__btn"
                        onClick={() => setRetry(null)}
                      >
                        {retry.solved ? "Back to review" : "Cancel retry"}
                      </button>
                    </div>
                  ) : (
                    <div className="rv-current__actions">
                      <button
                        type="button"
                        className="rv-btn rv-btn--primary rv-current__btn"
                        onClick={primaryAction.onClick}
                        disabled={primaryAction.disabled}
                      >
                        {primaryAction.label}
                      </button>
                      {bestLine.sans.length > 0 && (
                        <button
                          type="button"
                          className="rv-btn rv-current__btn"
                          onClick={showBestLine}
                          title="Show the engine's suggested continuation on the board"
                        >
                          Play continuation
                        </button>
                      )}
                      {onTrainMistakes && mistakePlies.length > 0 && (
                        <button
                          type="button"
                          className="rv-btn rv-current__btn"
                          onClick={onTrainMistakes}
                        >
                          Train mistakes
                        </button>
                      )}
                    </div>
                  )}
                </>
              ) : (
                <>
                  <div className="rv-current__head">
                    <span className="rv-eyebrow">Current move</span>
                    <span className="rv-current__ply">PLY 00</span>
                  </div>
                  <p className="rv-current__start">Starting position</p>
                  <p className="rv-current__note">
                    Opening: <strong>{openingName || "Uncommon Opening"}</strong>. Tap any move in the list or use the arrow keys.
                  </p>
                  <div className="rv-current__actions">
                    <button
                      type="button"
                      className="rv-btn rv-btn--primary rv-current__btn"
                      onClick={primaryAction.onClick}
                      disabled={primaryAction.disabled}
                    >
                      {primaryAction.label}
                    </button>
                  </div>
                </>
              )}
            </div>

            {mistakePlies.length > 0 && !retry && (
              <div className="rv-mistake-bar">
                <span className="rv-mistake-bar__label">
                  {mistakePlies.length} mistake{mistakePlies.length === 1 ? "" : "s"}
                </span>
                <div className="rv-mistake-bar__actions">
                  <button type="button" className="rv-btn rv-btn--tiny" onClick={() => jumpMistake(-1)} title="Previous mistake (Shift + M)">
                    Prev
                  </button>
                  <button type="button" className="rv-btn rv-btn--tiny" onClick={() => jumpMistake(1)} title="Next mistake (M)">
                    Next
                  </button>
                  {mistakePlies.length > 0 && (
                    <button type="button" className="rv-btn rv-btn--tiny" onClick={() => goTo(mistakePlies[0])}>
                      First
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="rv-moves-card">
              <div className="rv-moves-head">
                <b>Moves</b>
                <span>{pairs.length} moves · tap to jump</span>
              </div>
              <div className="rv-movelist" ref={listRef}>
                {pairs.map((pair) => (
                  <div className="rv-move-row" key={pair.num}>
                    <span className="rv-move-num">{pair.num}</span>
                    <MoveCell
                      move={pair.white}
                      isActive={pair.white.ply === safePly}
                      cellRef={pair.white.ply === safePly ? activeCellRef : null}
                      onSelect={() => goTo(pair.white.ply)}
                    />
                    <MoveCell
                      move={pair.black}
                      isActive={pair.black?.ply === safePly}
                      cellRef={pair.black?.ply === safePly ? activeCellRef : null}
                      onSelect={() => pair.black && goTo(pair.black.ply)}
                    />
                  </div>
                ))}
                {pairs.length === 0 && <p className="rv-movelist__empty">No moves.</p>}
              </div>
            </div>

            <div className="rv-acc-row">
              {["w", "b"].map((side) => {
                const m = metrics?.bySide?.[side];
                const sideName = side === "w" ? whiteName : blackName;
                const val = accuracy?.[side];
                return (
                  <div className={`rv-acc rv-acc--${side}`} key={side}>
                    <div className="rv-acc__top">
                      <span className="rv-acc__side">{side === "w" ? "White" : "Black"}</span>
                      <span className="rv-acc__name">{sideName}</span>
                    </div>
                    <div className="rv-acc__score" style={{ color: accuracyColor(val) }}>
                      {val != null ? val.toFixed(1) : "—"}
                      <small>%</small>
                    </div>
                    <span className="rv-acc__sub">
                      Accuracy · ACPL {typeof m?.acpl === "number" ? m.acpl.toFixed(1) : "—"}
                    </span>
                  </div>
                );
              })}
            </div>


            <details className="rv-fold">
              <summary className="rv-fold__summary">
                <span>Game report &amp; accuracy details</span>
                {gameMeta?.result && <span className="rv-chip">{gameMeta.result}</span>}
              </summary>
              <div className="rv-fold__body">
                {openingName && (
                  <p className="rv-opening">
                    Opening: <strong>{openingName}</strong>
                  </p>
                )}
                {["w", "b"].map((side) => {
                  const m = metrics?.bySide?.[side];
                  const phases = m?.phases ?? {};
                  const pr = Number(playerRating);
                  const anchored =
                    Number.isFinite(pr) &&
                    pr > 0 &&
                    m?.accuracy != null &&
                    m?.acpl != null;
                  const estVal = anchored ? estimateRating(m.accuracy, m.acpl, pr) : m?.estRating;
                  const sideName = side === "w" ? whiteName : blackName;
                  return (
                    <article className={`rv-report-card rv-report-card--${side}`} key={side}>
                      <div className="rv-report-card__head">
                        <span className={`player-chip player-chip--${side}`} aria-hidden="true">
                          {sideName.trim()[0]?.toUpperCase() ?? side.toUpperCase()}
                        </span>
                        <span className="rv-report-card__name">{sideName}</span>
                        <span className="rv-report-card__acc" style={{ color: accuracyColor(accuracy?.[side]) }}>
                          {accuracy?.[side] != null ? accuracy[side].toFixed(1) : "—"}%
                        </span>
                      </div>
                      <div className="rv-report-card__meta">
                        <span>ACPL {typeof m?.acpl === "number" ? m.acpl.toFixed(1) : "—"}</span>
                        <span>{anchored ? "Anchored est." : "Est. rating"} {estVal ?? "—"}</span>
                      </div>
                      <div className="rv-report-card__phases">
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
                              <span className="rv-phase__v">{num ?? "—"}</span>
                            </div>
                          );
                        })}
                      </div>
                      <div className="rv-report-card__tally">
                        {tallies?.[side]?.length ? (
                          tallies[side].map(({ cls, count }) => (
                            <span className="rv-tally" key={cls} title={`${cls}: ${count}`}>
                              <MoveBadge classification={cls} size="sm" />
                              <span>{count}</span>
                            </span>
                          ))
                        ) : (
                          <span className="rv-report-card__none">No moves</span>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            </details>

            <details className="rv-fold">
              <summary className="rv-fold__summary">
                <span>Eval trail</span>
                <span className="rv-fold__hint">Tap graph to jump</span>
              </summary>
              <div className="rv-fold__body rv-fold__graph">
                <EvalGraph
                  points={graphPoints}
                  total={total}
                  ply={safePly}
                  onJump={goTo}
                />
              </div>
            </details>

            {moments.length > 0 && (
              <details className="rv-fold">
                <summary className="rv-fold__summary">
                  <span>Key moments</span>
                  <span className="rv-fold__hint">{moments.length}</span>
                </summary>
                <div className="rv-fold__body">
                  <div className="rv-keymoments">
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
                          className="rv-moment"
                          style={{ "--moment-color": dotColor }}
                          onClick={() => goTo(m.index + 1)}
                          title={`Jump to ply ${m.index + 1}`}
                        >
                          <span className="rv-moment__dot" aria-hidden="true" />
                          <span>{m.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </details>
            )}

            <div className="rv-side-actions">
              {mistakePlies.length > 0 ? (
                <button
                  type="button"
                  className="rv-btn rv-btn--accent"
                  onClick={() => goTo(mistakePlies[0])}
                >
                  Jump to first mistake
                </button>
              ) : (
                <button
                  type="button"
                  className="rv-btn rv-btn--accent"
                  onClick={() => goTo(1)}
                  disabled={total === 0}
                >
                  Replay from move 1
                </button>
              )}
              {onTrainMistakes && (
                <button type="button" className="rv-btn" onClick={onTrainMistakes}>
                  Train mistakes
                </button>
              )}
            </div>
          </aside>
        </div>
      )}

      {showLoad && (
        <div className="rv-drawer" role="dialog" aria-modal="true" aria-label="Load game">
          <div className="rv-drawer__scrim" onClick={() => setShowLoad(false)} />
          <aside className="rv-drawer__panel" ref={drawerRef} tabIndex={-1}>
            <div className="rv-drawer__head">
              <div>
                <span className="rv-eyebrow">Load game</span>
                <strong className="rv-drawer__title">Pick a game to review</strong>
              </div>
              <button
                type="button"
                className="rv-drawer__close"
                onClick={() => setShowLoad(false)}
                aria-label="Close load game"
              >
                ×
              </button>
            </div>

            <div className="rv-drawer__body">
              <form className="load-form" onSubmit={handleFetch}>
                <label className="rv-drawer__label" htmlFor="rv-username">Chess.com username</label>
                <input
                  id="rv-username"
                  className="field"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="e.g. hikaru"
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

              <details className="load-pgn load-secondary rv-pgn-details">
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
                            {gameResult(g)} · {g.time_class ?? "chess"} · {gameDate(g)}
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
                <p className="load-hint">{mode.detail}</p>
              </div>

              {hasAnalysis && analysedPgn && !sameMode(mode, lastRun?.mode ?? null) && (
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
            </div>
          </aside>
        </div>
      )}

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
