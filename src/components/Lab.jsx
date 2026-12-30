import { useEffect, useMemo, useRef, useState } from "react";
import { Chess } from "chess.js";
import { Chessboard } from "react-chessboard";
import { BOARD_STYLE } from "../boardTheme";
import { searchPosition } from "../services/analyzer";
import { playMoveSound, playUiSound } from "../services/sounds";
import {
  applyEditorDrop,
  buildShareUrl,
  clearBoardFen,
  isValidFen,
  parseShareHash,
  setPieceOnFen,
  setSideToMove,
  startFen as makeStartFen,
} from "../services/lab";

const START_FEN = makeStartFen();

const PALETTE = [
  { type: "k", color: "w", label: "White king", glyph: "♔" },
  { type: "q", color: "w", label: "White queen", glyph: "♕" },
  { type: "r", color: "w", label: "White rook", glyph: "♖" },
  { type: "b", color: "w", label: "White bishop", glyph: "♗" },
  { type: "n", color: "w", label: "White knight", glyph: "♘" },
  { type: "p", color: "w", label: "White pawn", glyph: "♙" },
  { type: "k", color: "b", label: "Black king", glyph: "♚" },
  { type: "q", color: "b", label: "Black queen", glyph: "♛" },
  { type: "r", color: "b", label: "Black rook", glyph: "♜" },
  { type: "b", color: "b", label: "Black bishop", glyph: "♝" },
  { type: "n", color: "b", label: "Black knight", glyph: "♞" },
  { type: "p", color: "b", label: "Black pawn", glyph: "♟" },
];

function clampScore(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.max(-1000, Math.min(1000, value));
}

function scoreToPercent(score, mate) {
  if (typeof mate === "number") {
    if (mate > 0) return 96;
    if (mate < 0) return 4;
  }
  const clamped = clampScore(score);
  return 50 + (clamped / 1000) * 46;
}

function formatEval(score, mate) {
  if (typeof mate === "number" && mate !== 0) {
    return `${mate > 0 ? "+" : "-"}M${Math.abs(mate)}`;
  }
  if (!Number.isFinite(score)) return "0.00";
  if (score >= 100000) return "+M";
  if (score <= -100000) return "-M";
  const pawns = score / 100;
  return `${pawns > 0 ? "+" : ""}${pawns.toFixed(2)}`;
}

function pvToSan(fen, pv) {
  if (!pv || typeof pv !== "string") return [];
  const game = new Chess(fen);
  const out = [];
  for (const token of pv.trim().split(/\s+/)) {
    if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(token)) break;
    let move = null;
    try {
      move = game.move({
        from: token.slice(0, 2),
        to: token.slice(2, 4),
        promotion: token[4],
      });
    } catch {
      move = null;
    }
    if (!move) break;
    out.push({ san: move.san, uci: token });
  }
  return out;
}

function lineToText(moves) {
  if (!moves.length) return "";
  return moves.map((m) => m.san).join(" ");
}

function parseUci(uci) {
  if (!uci || typeof uci !== "string" || uci.length < 4) return null;
  if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) return null;
  return { from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] };
}

function legalMoveStyles(fen, square) {
  const styles = {};
  if (!square) return styles;
  let game;
  try {
    game = new Chess(fen);
  } catch {
    return styles;
  }
  styles[square] = {
    backgroundColor: "rgba(206, 94, 50, 0.24)",
    boxShadow: "inset 0 0 0 3px rgba(206, 94, 50, 0.52)",
  };
  let moves = [];
  try {
    moves = game.moves({ square, verbose: true });
  } catch {
    moves = [];
  }
  const seen = new Set();
  for (const move of moves) {
    if (seen.has(move.to)) continue;
    seen.add(move.to);
    if (game.get(move.to)) {
      styles[move.to] = {
        boxShadow: "inset 0 0 0 4px rgba(206, 94, 50, 0.72)",
      };
    } else {
      styles[move.to] = {
        backgroundImage:
          "radial-gradient(circle at center, rgba(206, 94, 50, 0.85) 0 15%, transparent 17%)",
      };
    }
  }
  return styles;
}

async function searchLines(client, fen, { depth = 14, multipv = 3, signal } = {}) {
  if (!client) return { aborted: true, lines: [], bestMove: null };
  const report = await searchPosition(client, fen, { depth, multipv, signal });
  if (signal?.aborted) return { aborted: true, lines: [], bestMove: null };
  const lines = Array.isArray(report?.lines) ? report.lines : [];
  return { aborted: false, lines, bestMove: report?.bestMove ?? null };
}
export default function Lab({ engine }) {
  const [mode, setMode] = useState("analyse");
  const [fen, setFen] = useState(START_FEN);
  const [rootFen, setRootFen] = useState(START_FEN);
  const [history, setHistory] = useState([]); // { fen, san, uci }
  const [selectedSquare, setSelectedSquare] = useState(null);
  const [flipped, setFlipped] = useState(false);
  const [editTool, setEditTool] = useState({ type: "p", color: "w" }); // or {erase:true}
  const [editError, setEditError] = useState("");
  const [notice, setNotice] = useState("");
  const [copyFallback, setCopyFallback] = useState("");
  const [engineLines, setEngineLines] = useState([]);
  const [engineBest, setEngineBest] = useState(null);
  const [engineStatus, setEngineStatus] = useState("idle");
  const [fenInput, setFenInput] = useState(START_FEN);

  const searchRef = useRef(0);

  useEffect(() => {
    const parsed = parseShareHash(typeof window !== "undefined" ? window.location.hash : "");
    if (parsed.fen && isValidFen(parsed.fen)) {
      setFen(parsed.fen);
      setRootFen(parsed.fen);
      setFenInput(parsed.fen);
      setMode(parsed.mode === "analyse" ? "analyse" : "analyse");
      setHistory([]);
      setSelectedSquare(null);
    }
  }, []);

  useEffect(() => {
    setFenInput(fen);
  }, [fen]);

  useEffect(() => {
    if (mode !== "analyse" || !engine || !isValidFen(fen)) {
      setEngineLines([]);
      setEngineBest(null);
      setEngineStatus(mode === "analyse" ? "idle" : "edit");
      return;
    }

    const controller = new AbortController();
    const id = searchRef.current + 1;
    searchRef.current = id;
    setEngineStatus("searching");

    searchLines(engine, fen, { depth: 14, multipv: 3, signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted || searchRef.current !== id) return;
        if (result.aborted) {
          setEngineStatus("idle");
          return;
        }
        setEngineLines(result.lines ?? []);
        setEngineBest(result.bestMove ?? null);
        setEngineStatus("ready");
      })
      .catch((error) => {
        if (controller.signal.aborted || searchRef.current !== id) return;
        if (error?.name === "AbortError") return;
        setEngineStatus("error");
      });

    return () => {
      controller.abort();
    };
  }, [engine, fen, mode]);

  const turn = useMemo(() => {
    if (!isValidFen(fen)) return "w";
    return fen.split(/\s+/)[1] === "b" ? "b" : "w";
  }, [fen]);

  function clearMessages() {
    setNotice("");
    setCopyFallback("");
  }

  async function copyText(text, label) {
    clearMessages();
    const value = String(text ?? "");
    try {
      await navigator.clipboard.writeText(value);
      setNotice(`${label} copied.`);
      return true;
    } catch {
      setCopyFallback(value);
      setNotice(`${label} copy failed. Copy from the field below.`);
      return false;
    }
  }

  function resetToRoot() {
    setFen(rootFen);
    setFenInput(rootFen);
    setHistory([]);
    setSelectedSquare(null);
    setEditError("");
    clearMessages();
  }

  function loadFen(nextFen, { asRoot = false } = {}) {
    if (!isValidFen(nextFen)) {
      setEditError("Invalid FEN. Position not changed.");
      return false;
    }
    setFen(nextFen);
    setFenInput(nextFen);
    if (asRoot) setRootFen(nextFen);
    setHistory([]);
    setSelectedSquare(null);
    setEditError("");
    clearMessages();
    return true;
  }

  function playUci(uci) {
    const parsed = parseUci(uci);
    if (!parsed) return false;
    let game;
    try {
      game = new Chess(fen);
    } catch {
      return false;
    }
    let move = null;
    try {
      move = game.move(parsed);
    } catch {
      move = null;
    }
    if (!move) return false;
    const nextFen = game.fen();
    playMoveSound(move, { check: game.inCheck(), mate: game.isCheckmate() });
    setHistory((prev) => [...prev, { fen: nextFen, san: move.san, uci: `${move.from}${move.to}${move.promotion ?? ""}` }]);
    setFen(nextFen);
    setSelectedSquare(null);
    setEditError("");
    clearMessages();
    return true;
  }

  function onAnalysePieceDrop({ sourceSquare, targetSquare }) {
    if (mode !== "analyse") return false;
    if (!sourceSquare || !targetSquare) return false;
    if (sourceSquare === targetSquare) return false;
    // Try direct move
    let game;
    try {
      game = new Chess(fen);
    } catch {
      return false;
    }
    const piece = game.get(sourceSquare);
    if (!piece || piece.color !== game.turn()) return false;
    const isPromotion =
      piece.type === "p" &&
      ((piece.color === "w" && targetSquare[1] === "8") ||
        (piece.color === "b" && targetSquare[1] === "1"));
    let move = null;
    try {
      move = game.move({
        from: sourceSquare,
        to: targetSquare,
        promotion: isPromotion ? "q" : undefined,
      });
    } catch {
      move = null;
    }
    if (!move) return false;
    const nextFen = game.fen();
    playMoveSound(move, { check: game.inCheck(), mate: game.isCheckmate() });
    setHistory((prev) => [...prev, { fen: nextFen, san: move.san, uci: `${move.from}${move.to}${move.promotion ?? ""}` }]);
    setFen(nextFen);
    setSelectedSquare(null);
    setEditError("");
    clearMessages();
    return true;
  }

  function onAnalyseSquareClick({ square }) {
    if (mode !== "analyse" || !square) return;
    let game;
    try {
      game = new Chess(fen);
    } catch {
      return;
    }

    if (selectedSquare) {
      if (square === selectedSquare) {
        setSelectedSquare(null);
        return;
      }
      // attempt move
      const piece = game.get(selectedSquare);
      if (!piece || piece.color !== game.turn()) {
        setSelectedSquare(null);
        return;
      }
      const isPromotion =
        piece.type === "p" &&
        ((piece.color === "w" && square[1] === "8") ||
          (piece.color === "b" && square[1] === "1"));
      let move = null;
      try {
        move = game.move({ from: selectedSquare, to: square, promotion: isPromotion ? "q" : undefined });
      } catch {
        move = null;
      }
      if (move) {
        const nextFen = game.fen();
        playMoveSound(move, { check: game.inCheck(), mate: game.isCheckmate() });
        setHistory((prev) => [...prev, { fen: nextFen, san: move.san, uci: `${move.from}${move.to}${move.promotion ?? ""}` }]);
        setFen(nextFen);
        setSelectedSquare(null);
        setEditError("");
        clearMessages();
        return;
      }
      // select another own piece
      const clicked = game.get(square);
      setSelectedSquare(clicked && clicked.color === game.turn() ? square : null);
      return;
    }

    const piece = game.get(square);
    if (piece && piece.color === game.turn()) {
      setSelectedSquare(square);
    }
  }
  function onEditSquareClick({ square }) {
    if (mode !== "edit" || !square) return;
    clearMessages();
    if (editTool?.erase) {
      const next = setPieceOnFen(fen, square, null);
      if (!next) {
        setEditError("Cannot remove that piece. Both kings must stay on the board.");
        return;
      }
      setFen(next);
      setEditError("");
      return;
    }
    const piece = editTool?.type && editTool?.color ? { type: editTool.type, color: editTool.color } : null;
    if (!piece) return;
    const next = setPieceOnFen(fen, square, piece);
    if (!next) {
      setEditError("Invalid piece placement. Both kings must stay on the board.");
      return;
    }
    setFen(next);
    setEditError("");
  }

  function onEditPieceDrop({ sourceSquare, targetSquare }) {
    if (mode !== "edit") return false;
    if (!sourceSquare) return false;
    clearMessages();

    // Off-board drop: remove piece if not king.
    if (!targetSquare || targetSquare === "offBoard") {
      const next = setPieceOnFen(fen, sourceSquare, null);
      if (!next) {
        setEditError("Cannot remove king. Both kings must stay on the board.");
        return false;
      }
      setFen(next);
      setEditError("");
      return true;
    }

    if (sourceSquare === targetSquare) return false;
    const next = applyEditorDrop(fen, sourceSquare, targetSquare);
    if (!next) {
      setEditError("Invalid move. Both kings must stay on the board.");
      return false;
    }
    setFen(next);
    setEditError("");
    return true;
  }

  function handleCopyFen() {
    void copyText(fen, "FEN");
  }

  function handleCopyLink() {
    const url = buildShareUrl(
      typeof window !== "undefined" ? window.location.href : "",
      fen
    );
    try {
      if (typeof window !== "undefined") {
        window.history.replaceState(null, "", `#fen=${encodeURIComponent(fen)}`);
      }
    } catch {
      // ignore history errors
    }
    void copyText(url, "Link");
  }

  function buildPgn() {
    const moves = history.map((h) => h.san);
    const headers = [];
    if (rootFen !== START_FEN) {
      headers.push(`[SetUp "1"]`);
      headers.push(`[FEN "${rootFen}"]`);
    } else {
      headers.push('[SetUp "0"]');
    }
    const parts = fen.trim().split(/\s+/);
    const startTurn = (rootFen.trim().split(/\s+/)[1] ?? "w");
    const startFull = Number(rootFen.trim().split(/\s+/)[5] ?? "1");
    let number = Number.isFinite(startFull) && startFull > 0 ? startFull : 1;
    let turnNow = startTurn;
    let line = "";
    for (let i = 0; i < moves.length; i++) {
      if (turnNow === "w") {
        line += `${number}. ${moves[i]} `;
        turnNow = "b";
      } else {
        if (i === 0) line += `${number}... ${moves[i]} `;
        else line += `${moves[i]} `;
        turnNow = "w";
        number += 1;
      }
    }
    return `${headers.join("\n")}\n\n${line.trim()} *`.trim();
  }

  function handleCopyPgn() {
    void copyText(buildPgn(), "PGN");
  }

  function handleStartPosition() {
    loadFen(START_FEN, { asRoot: false });
    setRootFen(START_FEN);
    setHistory([]);
  }

  function handleClearBoard() {
    const cleared = clearBoardFen(turn);
    if (!isValidFen(cleared)) {
      setEditError("Could not clear board.");
      return;
    }
    setFen(cleared);
    setFenInput(cleared);
    setEditError("");
    clearMessages();
  }

  function handleAnalyseThis() {
    if (!isValidFen(fen)) {
      setEditError("Invalid FEN. Fix position before analysing.");
      return;
    }
    setRootFen(fen);
    setHistory([]);
    setSelectedSquare(null);
    setEditError("");
    clearMessages();
    setMode("analyse");
  }

  function handleBack() {
    if (history.length === 0) {
      setFen(rootFen);
      setSelectedSquare(null);
      return;
    }
    const nextHistory = history.slice(0, -1);
    const prevFen = nextHistory.length > 0 ? nextHistory[nextHistory.length - 1].fen : rootFen;
    setHistory(nextHistory);
    setFen(prevFen);
    setSelectedSquare(null);
    clearMessages();
  }

  function handleReset() {
    resetToRoot();
  }

  function handleFlip() {
    setFlipped((v) => !v);
  }

  function handleApplyFenInput() {
    const value = fenInput.trim();
    if (!isValidFen(value)) {
      setEditError("Invalid FEN. Position not changed.");
      return;
    }
    loadFen(value, { asRoot: mode === "edit" });
    if (mode === "analyse") setRootFen(value);
  }

  function handleSideToMove(nextTurn) {
    clearMessages();
    const next = setSideToMove(fen, nextTurn);
    if (!next) {
      setEditError("Cannot change side to move for this position.");
      return;
    }
    setFen(next);
    setEditError("");
  }
  const lastMove = history.length > 0 ? history[history.length - 1] : null;
  const topLine = engineLines[0] ?? null;
  const evalPercent = topLine ? scoreToPercent(topLine.score, topLine.mate) : 50;
  const evalLabel = topLine ? formatEval(topLine.score, topLine.mate) : "—";

  const arrows = useMemo(() => {
    if (mode !== "analyse" || !engineBest) return [];
    const parsed = parseUci(engineBest);
    if (!parsed) return [];
    return [{ startSquare: parsed.from, endSquare: parsed.to, color: "rgba(206, 94, 50, 0.85)" }];
  }, [mode, engineBest]);

  const squareStyles = useMemo(() => {
    const styles = {};
    if (mode === "analyse" && lastMove?.uci) {
      const u = lastMove.uci;
      if (u.length >= 4) {
        styles[u.slice(0, 2)] = { backgroundColor: "rgba(206, 94, 50, 0.22)" };
        styles[u.slice(2, 4)] = { backgroundColor: "rgba(206, 94, 50, 0.22)" };
      }
    }
    if (mode === "analyse" && selectedSquare) {
      const legal = legalMoveStyles(fen, selectedSquare);
      for (const [sq, style] of Object.entries(legal)) {
        styles[sq] = { ...(styles[sq] ?? {}), ...style };
      }
    }
    return styles;
  }, [mode, fen, selectedSquare, lastMove]);

  const boardOptions = {
    ...BOARD_STYLE,
    id: "lab-board",
    position: fen,
    boardOrientation: flipped ? "black" : "white",
    allowDragging: true,
    animationDurationInMs: 120,
    arrows,
    squareStyles,
    onPieceDrop: mode === "edit" ? onEditPieceDrop : onAnalysePieceDrop,
    onSquareClick: mode === "edit" ? onEditSquareClick : onAnalyseSquareClick,
  };

  const pgnPreview = useMemo(() => {
    if (history.length === 0) return "";
    return history.map((h) => h.san).join(" ");
  }, [history]);

  const modeLabel = mode === "analyse" ? "Analyse" : "Edit";
  const turnLabel = turn === "w" ? "White" : "Black";

  return (
    <>
      <div className="section-head">
        <span className="section-head__dot" aria-hidden="true" />
        <span className="section-head__name">Lab</span>
        <span className="section-head__lead" aria-hidden="true" />
        <span className="section-head__meta">{modeLabel} · {turnLabel} to move</span>
      </div>

      <div className="lab-layout" style={{ display: "grid", gridTemplateColumns: "minmax(280px, min(72vw, 560px)) minmax(260px, 1fr)", gap: "1rem", alignItems: "start" }}>
        <div className="lab-board-col">
          <div className="board-meta" style={{ display: "flex", gap: "0.5rem", alignItems: "center", marginBottom: "0.5rem", flexWrap: "wrap" }}>
            <span className="micro">Position</span>
            <span className="board-meta__readout">{mode === "analyse" ? (engineStatus === "searching" ? "Engine searching…" : "Free analysis") : "Edit board"}</span>
            <div style={{ marginLeft: "auto", display: "flex", gap: "0.35rem" }}>
              <button type="button" className={`plaque plaque--line plaque--sm${mode === "analyse" ? " is-active" : ""}`} aria-pressed={mode === "analyse"} onClick={() => { setMode("analyse"); setEditError(""); clearMessages(); setSelectedSquare(null); }}>Analyse</button>
              <button type="button" className={`plaque plaque--line plaque--sm${mode === "edit" ? " is-active" : ""}`} aria-pressed={mode === "edit"} onClick={() => { setMode("edit"); setSelectedSquare(null); clearMessages(); }}>Edit</button>
            </div>
          </div>

          <div className="board-stage" style={{ display: "grid", gridTemplateColumns: "24px minmax(0, 1fr)", gap: "0.5rem", alignItems: "stretch" }}>
            <div className="eval-bar" role="img" aria-label={`Evaluation ${evalLabel}`} style={{ minHeight: 280 }}>
              <span className="eval-bar__fill" style={{ height: `${evalPercent}%` }} />
              <span className="eval-bar__mid" aria-hidden="true" />
            </div>
            <div className="board-wrap">
              <Chessboard options={boardOptions} />
            </div>
          </div>

          <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap", marginTop: "0.75rem" }}>
            <button type="button" className="plaque plaque--line plaque--sm" onClick={handleFlip}>Flip</button>
            <button type="button" className="plaque plaque--line plaque--sm" onClick={handleReset}>Reset</button>
            {mode === "analyse" && (
              <button type="button" className="plaque plaque--line plaque--sm" onClick={handleBack} disabled={history.length === 0}>Back</button>
            )}
            <button type="button" className="plaque plaque--line plaque--sm" onClick={handleCopyFen}>Copy FEN</button>
            <button type="button" className="plaque plaque--line plaque--sm" onClick={handleCopyLink}>Copy link</button>
            <button type="button" className="plaque plaque--line plaque--sm" onClick={handleCopyPgn}>Copy PGN</button>
          </div>

          {(notice || copyFallback) && (
            <div style={{ marginTop: "0.6rem" }}>
              {notice && <p className="note" role="status">{notice}</p>}
              {copyFallback && (
                <textarea className="field field--area" rows={2} readOnly value={copyFallback} aria-label="Copy fallback" style={{ width: "100%", marginTop: "0.35rem" }} />
              )}
            </div>
          )}
        </div>

        <div className="lab-side" style={{ display: "grid", gap: "0.9rem" }}>
          <div className="panel-head">
            <span className="micro">{mode === "analyse" ? "Engine" : "Editor"}</span>
            <span className="panel-head__meta">{mode === "analyse" ? `Depth 14 · 3 lines · ${evalLabel}` : "FEN editor"}</span>
          </div>

          {mode === "analyse" ? (
            <div style={{ display: "grid", gap: "0.75rem" }}>
              <div className="analysis-lines" aria-label="Engine lines" style={{ display: "grid", gap: "0.45rem" }}>
                {engineLines.length === 0 ? (
                  <p className="load-hint">{engineStatus === "searching" ? "Searching position…" : engine ? "No engine lines yet." : "Engine starting…"}</p>
                ) : (
                  engineLines.map((line, index) => {
                    const pvMoves = pvToSan(fen, line.pv || line.move || "");
                    const first = pvMoves[0]?.uci ?? line.move ?? null;
                    const pvText = lineToText(pvMoves);
                    return (
                      <button
                        key={`${line.multipv ?? index}-${index}-${line.move ?? "line"}`}
                        type="button"
                        className="game-row"
                        style={{ textAlign: "left", width: "100%", display: "grid", gridTemplateColumns: "auto auto 1fr", gap: "0.5rem", alignItems: "baseline" }}
                        onClick={() => first && playUci(first)}
                        disabled={!first}
                        aria-label={`Play engine line ${line.multipv ?? index + 1}`}
                      >
                        <span className="micro" style={{ minWidth: "2.5rem" }}>{formatEval(line.score, line.mate)}</span>
                        <span className="micro">{line.multipv ?? index + 1}.</span>
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                          {pvText || first || "—"}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>

              <div>
                <span className="micro">Move history</span>
                <div style={{ marginTop: "0.35rem", minHeight: "2.2rem", padding: "0.5rem 0", borderTop: "1px solid var(--line)", borderBottom: "1px solid var(--line)", fontSize: "0.92rem", lineHeight: 1.6 }}>
                  {pgnPreview || <span style={{ color: "var(--ink-muted)" }}>No moves yet.</span>}
                </div>
                <p className="load-hint" style={{ marginTop: "0.35rem" }}>Click a line to play its first move. Back undoes.</p>
              </div>
            </div>
          ) : (
            <div style={{ display: "grid", gap: "0.75rem" }}>
              <div>
                <span className="micro">Piece palette</span>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(6, minmax(0, 1fr))", gap: "0.35rem", marginTop: "0.4rem" }}>
                  {PALETTE.map((p) => {
                    const selected = !editTool?.erase && editTool?.type === p.type && editTool?.color === p.color;
                    return (
                      <button
                        key={p.label}
                        type="button"
                        className={`plaque plaque--line plaque--sm${selected ? " is-active" : ""}`}
                        aria-pressed={selected}
                        aria-label={p.label}
                        title={p.label}
                        onClick={() => { setEditTool({ type: p.type, color: p.color }); setEditError(""); }}
                        style={{ fontSize: "1.2rem", lineHeight: 1, padding: "0.45rem 0.2rem" }}
                      >
                        {p.glyph}
                      </button>
                    );
                  })}
                </div>
                <div style={{ marginTop: "0.4rem" }}>
                  <button
                    type="button"
                    className={`plaque plaque--line plaque--sm${editTool?.erase ? " is-active" : ""}`}
                    aria-pressed={Boolean(editTool?.erase)}
                    aria-label="Eraser"
                    onClick={() => { setEditTool({ erase: true }); setEditError(""); }}
                  >
                    Eraser
                  </button>
                </div>
              </div>

              <div>
                <span className="micro">Side to move</span>
                <div className="segmented segmented--sm" role="group" aria-label="Side to move" style={{ marginTop: "0.4rem" }}>
                  <button type="button" className={turn === "w" ? "is-active" : ""} aria-pressed={turn === "w"} onClick={() => handleSideToMove("w")}>White</button>
                  <button type="button" className={turn === "b" ? "is-active" : ""} aria-pressed={turn === "b"} onClick={() => handleSideToMove("b")}>Black</button>
                </div>
              </div>

              <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
                <button type="button" className="plaque plaque--line plaque--sm" onClick={handleStartPosition}>Start position</button>
                <button type="button" className="plaque plaque--line plaque--sm" onClick={handleClearBoard}>Clear board</button>
                <button type="button" className="plaque plaque--sun plaque--sm" onClick={handleAnalyseThis}>Analyse this position</button>
              </div>
            </div>
          )}

          <div>
            <span className="micro">FEN</span>
            <textarea
              className="field field--area"
              rows={3}
              value={fenInput}
              onChange={(e) => setFenInput(e.target.value)}
              aria-label="FEN"
              spellCheck="false"
              style={{ width: "100%", marginTop: "0.35rem" }}
            />
            <div style={{ marginTop: "0.4rem", display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
              <button type="button" className="plaque plaque--line plaque--sm" onClick={handleApplyFenInput}>Load FEN</button>
              <button type="button" className="plaque plaque--line plaque--sm" onClick={() => { setFenInput(fen); setEditError(""); }}>Use current</button>
            </div>
          </div>

          {editError && <p className="notice notice--error" role="alert">{editError}</p>}

          <div className="note">
            <span className="micro">Lab note</span>
            <p style={{ marginTop: "0.35rem" }}>
              {mode === "analyse"
                ? "Moves are legal for the side to move. Engine uses local Stockfish depth 14, three lines."
                : "Place or erase pieces. Castling and en passant clear on edits. Both kings must remain."}
            </p>
          </div>
        </div>
      </div>

      <style>{`
        @media (max-width: 980px) {
          .lab-layout { grid-template-columns: 1fr !important; }
        }
      `}</style>
    </>
  );
}
