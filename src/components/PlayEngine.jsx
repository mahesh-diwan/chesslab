import { useEffect, useRef, useState } from "react";
import { Chess } from "chess.js";
import { Chessboard } from "react-chessboard";
import { BOARD_STYLE } from "../boardTheme";
import { playMoveSound, playUiSound } from "../services/sounds";

const LEVELS = [
  { elo: 1320, label: "Beginner", note: "~1320" },
  { elo: 1600, label: "Intermediate", note: "1600" },
  { elo: 2000, label: "Advanced", note: "2000" },
  { elo: 2400, label: "Master", note: "2400" },
];

const PROMOTION_PIECES = [
  { key: "q", label: "Queen" },
  { key: "r", label: "Rook" },
  { key: "b", label: "Bishop" },
  { key: "n", label: "Knight" },
];

const PROMOTION_GLYPHS = {
  w: { q: "♕", r: "♖", b: "♗", n: "♘" },
  b: { q: "♛", r: "♜", b: "♝", n: "♞" },
};

const PIECE_VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

function materialDelta(game, playerColor) {
  let white = 0;
  let black = 0;
  for (const row of game.board()) {
    for (const sq of row) {
      if (!sq) continue;
      const value = PIECE_VALUES[sq.type] ?? 0;
      if (sq.color === "w") white += value;
      else black += value;
    }
  }
  const diff = white - black;
  const playerDiff = playerColor === "w" ? diff : -diff;
  if (playerDiff === 0) return { label: "Even", tone: "even", playerDiff: 0 };
  return {
    label: playerDiff > 0 ? `+${playerDiff}` : `${playerDiff}`,
    tone: playerDiff > 0 ? "up" : "down",
    playerDiff,
  };
}

function describeResult(game, playerColor) {
  if (game.isCheckmate()) {
    const lost = game.turn() === playerColor;
    return {
      outcome: lost ? "loss" : "win",
      message: lost
        ? "Checkmate. Stockfish takes it."
        : "Checkmate. You win.",
    };
  }
  if (game.isStalemate()) {
    return { outcome: "draw", message: "Draw by stalemate." };
  }
  if (game.isThreefoldRepetition()) {
    return { outcome: "draw", message: "Draw by repetition." };
  }
  if (game.isInsufficientMaterial()) {
    return { outcome: "draw", message: "Draw. Insufficient material." };
  }
  if (game.isDraw()) {
    return { outcome: "draw", message: "Draw." };
  }
  return { outcome: "draw", message: "Game over." };
}

function findKing(game, color) {
  for (const row of game.board()) {
    for (const square of row) {
      if (square && square.type === "k" && square.color === color) {
        return square.square;
      }
    }
  }
  return null;
}

function resultForPlayer(outcome, color) {
  if (outcome === "win") return color === "w" ? "1–0" : "0–1";
  if (outcome === "loss") return color === "w" ? "0–1" : "1–0";
  return "½–½";
}

function pgnResult(outcome, color) {
  if (outcome === "draw") return "1/2-1/2";
  if (outcome === "win") return color === "w" ? "1-0" : "0-1";
  return color === "w" ? "0-1" : "1-0";
}

function pgnDate() {
  const now = new Date();
  return `${now.getFullYear()}.${String(now.getMonth() + 1).padStart(2, "0")}.${String(now.getDate()).padStart(2, "0")}`;
}

export default function PlayEngine({ engine, onGameEnd, onGameEvent, gamification = null }) {
  const gameRef = useRef(null);
  if (!gameRef.current) gameRef.current = new Chess();

  const sessionRef = useRef(0);
  const abortRef = useRef(null);
  const autoReviewTimer = useRef(null);

  const [fen, setFen] = useState(() => gameRef.current.fen());
  const [playerColor, setPlayerColor] = useState("w");
  const [difficulty, setDifficulty] = useState(1600);
  const [thinking, setThinking] = useState(false);
  const [status, setStatus] = useState("Your move.");
  const [gameOver, setGameOver] = useState(null);
  const [selectedSquare, setSelectedSquare] = useState(null);
  const [pendingPromotion, setPendingPromotion] = useState(null);
  const [lastMove, setLastMove] = useState(null);

  useEffect(() => {
    return () => {
      sessionRef.current += 1;
      clearTimeout(autoReviewTimer.current);
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [engine]);

  function freshAbortController() {
    abortRef.current?.abort();
    abortRef.current = new AbortController();
    return abortRef.current;
  }

  /*
   * The engine client serialises jobs, so a restarted game aborts its stale
   * search and the queue waits for the worker to settle before the next one.
   */
  function engineRequest(position, elo, signal) {
    if (!engine) return Promise.resolve(null);
    return engine
      .run(
        {
          commands: [
            "setoption name UCI_LimitStrength value true",
            `setoption name UCI_Elo value ${Math.max(1320, elo)}`,
            "setoption name MultiPV value 1",
            `position fen ${position}`,
            "go depth 10",
          ],
        },
        { signal }
      )
      .then((result) =>
        result?.aborted ? null : (result?.bestMove ?? null)
      )
      .catch((error) => {
        console.error("Engine request failed:", error);
        return null;
      });
  }

  function finalize(game, color) {
    const { outcome, message } = describeResult(game, color);
    setThinking(false);
    setStatus(message);
    const meta = {
      white: color === "w" ? "You" : "Stockfish 19",
      black: color === "w" ? "Stockfish 19" : "You",
      result: resultForPlayer(outcome, color),
      you: color,
    };
    game.setHeader("Event", "ChessLab Play Engine");
    game.setHeader("Site", "ChessLab");
    game.setHeader("Date", pgnDate());
    game.setHeader("White", meta.white);
    game.setHeader("Black", meta.black);
    game.setHeader("Result", pgnResult(outcome, color));
    const gamePgn = game.pgn();
    setGameOver({ pgn: gamePgn, outcome, message, meta });
    clearTimeout(autoReviewTimer.current);
    const session = sessionRef.current;
    autoReviewTimer.current = setTimeout(() => {
      if (session !== sessionRef.current) return;
      onGameEnd?.(gamePgn, meta);
    }, 1400);
  }

  async function engineTurn(session, color) {
    if (!engine) {
      setStatus("Engine unavailable. Reload the page.");
      return;
    }
    const game = gameRef.current;
    if (game.isGameOver()) return;

    setThinking(true);
    setStatus("Stockfish is thinking…");
    const controller =
      abortRef.current && !abortRef.current.signal.aborted
        ? abortRef.current
        : freshAbortController();
    const best = await engineRequest(
      game.fen(),
      difficulty,
      controller.signal
    );
    if (session !== sessionRef.current) return;

    setThinking(false);
    if (best && best !== "(none)") {
      let engineMove = null;
      try {
        engineMove = game.move({
          from: best.slice(0, 2),
          to: best.slice(2, 4),
          promotion: best[4] || "q",
        });
      } catch (error) {
        console.error("Engine move failed:", error);
        setStatus("Engine move could not be played. Restart the game.");
        return;
      }
      if (engineMove) playMoveSound(engineMove, { check: game.inCheck(), mate: game.isCheckmate() });
      setLastMove({ from: best.slice(0, 2), to: best.slice(2, 4) });
      setFen(game.fen());
      if (game.isGameOver()) {
        finalize(game, color);
        return;
      }
      setStatus(game.inCheck() ? "Check. Your move." : "Your move.");
    } else {
      setStatus("Engine returned no move. Restart the game.");
    }
  }

  function startGame(color) {
    if (!engine) return;
    sessionRef.current += 1;
    clearTimeout(autoReviewTimer.current);
    freshAbortController();
    const game = new Chess();
    gameRef.current = game;
    setFen(game.fen());
    setPlayerColor(color);
    setThinking(false);
    setGameOver(null);
    setSelectedSquare(null);
    setPendingPromotion(null);
    setLastMove(null);
    setStatus(color === "w" ? "Your move." : "Stockfish opens.");
    if (color === "b") {
      engineTurn(sessionRef.current, color);
    }
  }

  function tryPlayerMove(from, to, promotion = null) {
    if (!engine || gameOver || thinking) return false;
    const game = gameRef.current;
    if (game.turn() !== playerColor) return false;
    const piece = game.get(from);
    if (!piece || piece.color !== playerColor) return false;

    let legal;
    try {
      legal = game.moves({ square: from, verbose: true });
    } catch {
      return false;
    }
    const candidates = legal.filter((m) => m.to === to);
    if (candidates.length === 0) return false;

    if (candidates.some((m) => m.promotion) && !promotion) {
      setPendingPromotion({ from, to });
      setSelectedSquare(null);
      return false;
    }

    let move;
    try {
      move = game.move({ from, to, promotion: promotion ?? "q" });
    } catch {
      return false;
    }
    if (!move) return false;

    playMoveSound(move, { check: game.inCheck(), mate: game.isCheckmate() });
    setPendingPromotion(null);
    setSelectedSquare(null);
    setLastMove({ from, to });
    setFen(game.fen());
    if (game.isGameOver()) {
      finalize(game, playerColor);
      return true;
    }
    engineTurn(sessionRef.current, playerColor);
    return true;
  }

  function handlePieceDrop({ sourceSquare, targetSquare }) {
    if (!targetSquare || gameOver || pendingPromotion) return false;
    return tryPlayerMove(sourceSquare, targetSquare);
  }

  function handleSquareClick({ square }) {
    if (gameOver || pendingPromotion) return;
    const game = gameRef.current;
    if (game.turn() !== playerColor) return;
    const piece = game.get(square);

    if (selectedSquare) {
      if (square === selectedSquare) {
        setSelectedSquare(null);
        return;
      }
      const moved = tryPlayerMove(selectedSquare, square);
      if (moved) return;
      setSelectedSquare(piece && piece.color === playerColor ? square : null);
      return;
    }
    if (piece && piece.color === playerColor) {
      setSelectedSquare(square);
    }
  }

  function choosePromotion(piece) {
    const pending = pendingPromotion;
    setPendingPromotion(null);
    if (pending) {
      tryPlayerMove(pending.from, pending.to, piece);
    }
  }

  const game = gameRef.current;
  const playerTurn = !gameOver && game.turn() === playerColor;
  const squareStyles = {};

  function addSquareStyle(square, style) {
    if (!square) return;
    squareStyles[square] = { ...(squareStyles[square] ?? {}), ...style };
  }

  if (lastMove) {
    for (const square of [lastMove.from, lastMove.to]) {
      addSquareStyle(square, { backgroundColor: "rgba(206, 94, 50, 0.24)" });
    }
  }
  if (selectedSquare) {
    addSquareStyle(selectedSquare, {
      backgroundColor: "rgba(122, 184, 160, 0.30)",
      boxShadow: "inset 0 0 0 3px var(--jade)",
    });
    let legal = [];
    try {
      legal = game.moves({ square: selectedSquare, verbose: true });
    } catch {
      legal = [];
    }
    const seen = new Set();
    for (const move of legal) {
      if (seen.has(move.to)) continue;
      seen.add(move.to);
      if (game.get(move.to)) {
        addSquareStyle(move.to, {
          boxShadow: "inset 0 0 0 4px rgba(206, 94, 50, 0.72)",
        });
      } else {
        addSquareStyle(move.to, {
          backgroundImage:
            "radial-gradient(circle at center, rgba(206, 94, 50, 0.85) 0 15%, transparent 17%)",
        });
      }
    }
  }
  if (game.inCheck()) {
    const kingSquare = findKing(game, game.turn());
    addSquareStyle(kingSquare, {
      backgroundColor: "rgba(235, 89, 108, 0.5)",
    });
  }

  const boardOptions = {
    ...BOARD_STYLE,
    position: fen,
    boardOrientation: playerColor === "w" ? "white" : "black",
    allowDragging: Boolean(engine) && playerTurn && !thinking && !pendingPromotion,
    allowDrawingArrows: false,
    squareStyles,
    onPieceDrop: handlePieceDrop,
    onSquareClick: handleSquareClick,
  };

  const dotClass = gameOver
    ? gameOver.outcome === "win"
      ? "is-good"
      : gameOver.outcome === "loss"
        ? "is-bad"
        : ""
    : thinking
      ? "is-live"
      : "";

  const statusText = !engine ? "Waking Stockfish…" : status;
  const readout = !engine
    ? "Waiting for engine"
    : gameOver
      ? "Game over"
      : `${game.turn() === "w" ? "White" : "Black"} to move · depth 10`;

  const material = materialDelta(game, playerColor);
  const history = game.history();
  const movePairs = [];
  for (let i = 0; i < history.length; i += 2) {
    movePairs.push({
      n: i / 2 + 1,
      w: history[i],
      b: history[i + 1] ?? "",
    });
  }
  const statusLabel = !engine
    ? "Engine"
    : gameOver
      ? gameOver.outcome === "win"
        ? "You won"
        : gameOver.outcome === "loss"
          ? "You lost"
          : "Draw"
      : thinking
        ? "Engine thinking"
        : "Your move";

  return (
    <>
      <div className="section-head">
        <span className="section-head__dot" aria-hidden="true" />
        <span className="section-head__name">Play Engine</span>
        <span className="section-head__lead" aria-hidden="true" />
        <span className="section-head__meta">
          Stockfish 19 · depth 10 · Elo {difficulty}
        </span>
      </div>

      <div className="trainer-grid play-layout">
        <div className="work-col play-work">
          <div className="board-meta play-board-meta">
            <div className="play-board-meta__left">
              <span className="micro">
                Playing {playerColor === "w" ? "White" : "Black"}
              </span>
              <span className="board-meta__readout">{readout}</span>
            </div>
            <div className={`play-material play-material--${material.tone}`} aria-label={`Material ${material.label}`}>
              <span className="play-material__label">Material</span>
              <span className="play-material__value">{material.label}</span>
            </div>
          </div>

          <div className="board-plate">
            <span className="tick tick--tl" aria-hidden="true" />
            <span className="tick tick--tr" aria-hidden="true" />
            <span className="tick tick--bl" aria-hidden="true" />
            <span className="tick tick--br" aria-hidden="true" />
            <div className="board-wrap">
              <Chessboard options={boardOptions} />
            </div>

            {pendingPromotion && (
              <div
                className="promo-picker"
                role="dialog"
                aria-label="Choose promotion piece"
              >
                <span className="micro">Promote to</span>
                <div className="promo-picker__opts">
                  {PROMOTION_PIECES.map((p) => (
                    <button
                      key={p.key}
                      type="button"
                      className="promo-btn"
                      onClick={() => choosePromotion(p.key)}
                      aria-label={p.label}
                      title={p.label}
                    >
                      {PROMOTION_GLYPHS[playerColor][p.key]}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="promo-cancel"
                  onClick={() => setPendingPromotion(null)}
                >
                  Cancel
                </button>
              </div>
            )}
          </div>

          <div className="play-move-strip" aria-label="Move list">
            <div className="play-move-strip__head">
              <span className="micro">Moves</span>
              <span className="play-move-strip__count">{history.length} plies</span>
            </div>
            <div className="play-move-strip__body">
              {movePairs.length === 0 ? (
                <span className="play-move-strip__empty">No moves yet.</span>
              ) : (
                movePairs.map((pair) => (
                  <span className="play-move-pair" key={pair.n}>
                    <span className="play-move-pair__n">{pair.n}.</span>
                    <span className="play-move-pair__w">{pair.w}</span>
                    {pair.b ? <span className="play-move-pair__b">{pair.b}</span> : null}
                  </span>
                ))
              )}
            </div>
          </div>

          <div className="arcade-mission arcade-mission--boss">
            <div className="arcade-mission__head">
              <span className="arcade-mission__glyph" aria-hidden="true">♞</span>
              <div>
                <span className="arcade-mission__k">ARENA</span>
                <p className="arcade-mission__title">{gameOver ? "Battle complete" : "Face Stockfish"}</p>
              </div>
            </div>
            <p className="arcade-mission__sub">
              Win XP by finishing games. {gameOver ? <span className="arcade-reward">+10 XP</span> : <span className="arcade-reward">+10 XP on finish</span>}
            </p>
          </div>

          <div className={`play-status-card${gameOver ? " is-over" : ""}${thinking ? " is-thinking" : ""}`} role="status" aria-live="polite">
            <div className="play-status-card__main">
              <span className={`status-dot${dotClass ? ` ${dotClass}` : ""}`} aria-hidden="true" />
              <div className="play-status-card__copy">
                <span className="play-status-card__label">{statusLabel}</span>
                <span className="play-status-card__text">{statusText}</span>
              </div>
            </div>
            <div className="play-status-card__actions">
              {gameOver ? (
                <>
                  <button
                    type="button"
                    className="plaque plaque--sun play-cta-primary"
                    onClick={() => {
                      clearTimeout(autoReviewTimer.current);
                      onGameEnd?.(gameOver.pgn, gameOver.meta);
                    }}
                  >
                    Review game
                  </button>
                  <button
                    type="button"
                    className="plaque plaque--line plaque--sm play-cta-secondary"
                    onClick={() => startGame(playerColor)}
                    disabled={!engine}
                  >
                    New game
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="plaque plaque--sun play-cta-primary"
                  onClick={() => startGame(playerColor)}
                  disabled={!engine}
                >
                  New game
                </button>
              )}
            </div>
          </div>

          <p className="play-hint">
            Drag a piece or tap a square to move. Legal moves show as dots.
          </p>
        </div>

        <aside className="rail play-rail">
          <div className="play-rail__head">
            <span className="eyebrow">Opponent</span>
            <p className="rail-index play-rail__index">
              SF <small>19 · lite</small>
            </p>
          </div>

          <div className="rail-block">
            <span className="micro">Play as</span>
            <div className="segmented" role="group" aria-label="Play as">
              <button
                type="button"
                className={playerColor === "w" ? "is-active" : ""}
                aria-pressed={playerColor === "w"}
                onClick={() => {
                  if (!engine || playerColor === "w") return;
                  startGame("w");
                }}
              >
                White
              </button>
              <button
                type="button"
                className={playerColor === "b" ? "is-active" : ""}
                aria-pressed={playerColor === "b"}
                onClick={() => {
                  if (!engine || playerColor === "b") return;
                  startGame("b");
                }}
              >
                Black
              </button>
            </div>
            <p className="rail-note">Changing side starts a new game.</p>
          </div>

          <div className="rail-block">
            <span className="micro">Difficulty</span>
            <div className="play-levels" role="radiogroup" aria-label="Difficulty">
              {LEVELS.map((level) => (
                <button
                  key={level.elo}
                  type="button"
                  role="radio"
                  aria-checked={difficulty === level.elo}
                  className={`play-level-chip${difficulty === level.elo ? " is-active" : ""}`}
                  onClick={() => setDifficulty(level.elo)}
                >
                  <span className="play-level-chip__label">{level.label}</span>
                  <span className="play-level-chip__elo">{level.note}</span>
                </button>
              ))}
            </div>
            <p className="rail-note">Applies to the next engine move.</p>
          </div>

          <div className="rail-specs">
            <div className="spec">
              <span className="spec__k">Engine</span>
              <span className="spec__lead" aria-hidden="true" />
              <span className="spec__v">Stockfish 19 Lite</span>
            </div>
            <div className="spec">
              <span className="spec__k">Strength</span>
              <span className="spec__lead" aria-hidden="true" />
              <span className="spec__v">Elo {difficulty}</span>
            </div>
            <div className="spec">
              <span className="spec__k">Search</span>
              <span className="spec__lead" aria-hidden="true" />
              <span className="spec__v">Depth 10</span>
            </div>
            <div className="spec">
              <span className="spec__k">Finish</span>
              <span className="spec__lead" aria-hidden="true" />
              <span className="spec__v">Auto-review</span>
            </div>
          </div>

          <div className="rail-actions play-rail-actions">
            <button
              type="button"
              className="plaque plaque--line plaque--sm play-secondary-action"
              onClick={() => startGame(playerColor)}
              disabled={!engine}
            >
              Restart
            </button>
            {gameOver && (
              <button
                type="button"
                className="plaque plaque--line plaque--sm play-secondary-action"
                onClick={() => {
                  clearTimeout(autoReviewTimer.current);
                  onGameEnd?.(gameOver.pgn, gameOver.meta);
                }}
              >
                Review now
              </button>
            )}
          </div>

          {gameOver && (
            <p className="rail-note">
              Finished. Opening Game Review automatically — verdicts land in a
              moment.
            </p>
          )}
        </aside>
      </div>
    </>
  );
}
