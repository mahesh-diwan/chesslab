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

const START_COUNTS = { p: 8, n: 2, b: 2, r: 2, q: 1 };
const CAPTURE_ORDER = ["q", "r", "b", "n", "p"];
const CAPTURE_GLYPHS = {
  w: { q: "♕", r: "♖", b: "♗", n: "♘", p: "♙" },
  b: { q: "♛", r: "♜", b: "♝", n: "♞", p: "♟" },
};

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

function capturedPieces(game) {
  const counts = {
    w: { p: 0, n: 0, b: 0, r: 0, q: 0 },
    b: { p: 0, n: 0, b: 0, r: 0, q: 0 },
  };
  for (const row of game.board()) {
    for (const sq of row) {
      if (sq && counts[sq.color] && sq.type in counts[sq.color]) {
        counts[sq.color][sq.type] += 1;
      }
    }
  }
  const missing = (color) => {
    const pieces = [];
    for (const type of CAPTURE_ORDER) {
      const lost = Math.max(0, START_COUNTS[type] - counts[color][type]);
      for (let i = 0; i < lost; i += 1) pieces.push(CAPTURE_GLYPHS[color][type]);
    }
    return pieces;
  };
  // Pieces captured BY White are missing Black pieces, and vice versa.
  return { w: missing("b"), b: missing("w") };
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
      addSquareStyle(square, { backgroundColor: "rgba(92, 200, 255, 0.24)" });
    }
  }
  if (selectedSquare) {
    addSquareStyle(selectedSquare, {
      backgroundColor: "rgba(182, 140, 255, 0.30)",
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
          boxShadow: "inset 0 0 0 4px rgba(92, 200, 255, 0.72)",
        });
      } else {
        addSquareStyle(move.to, {
          backgroundImage:
            "radial-gradient(circle at center, rgba(92, 200, 255, 0.85) 0 15%, transparent 17%)",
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
        : game.inCheck()
          ? "Check"
          : "Your move";

  const material = materialDelta(game, playerColor);
  const captured = capturedPieces(game);
  const playerCaptured = playerColor === "w" ? captured.w : captured.b;
  const bossCaptured = playerColor === "w" ? captured.b : captured.w;
  const history = game.history();
  const movePairs = [];
  for (let i = 0; i < history.length; i += 2) {
    movePairs.push({
      n: i / 2 + 1,
      w: history[i],
      b: history[i + 1] ?? "",
    });
  }
  const activeLevel = LEVELS.find((level) => level.elo === difficulty) ?? LEVELS[1];
  const playerGlyph = playerColor === "w" ? "♔" : "♚";
  const bossSide = playerColor === "w" ? "Black" : "White";
  const playerSide = playerColor === "w" ? "White" : "Black";
  const turnSide = game.turn() === "w" ? "White" : "Black";
  const reviewGame = () => {
    clearTimeout(autoReviewTimer.current);
    onGameEnd?.(gameOver.pgn, gameOver.meta);
  };
  const outcomeTitle = gameOver
    ? gameOver.outcome === "win"
      ? "Victory!"
      : gameOver.outcome === "loss"
        ? "Defeat"
        : "Draw"
    : "";
  const outcomeGlyph = gameOver
    ? gameOver.outcome === "win"
      ? "♛"
      : gameOver.outcome === "loss"
        ? "♚"
        : "♞"
    : "";
  const statusTone = gameOver
    ? ` is-${gameOver.outcome}`
    : thinking
      ? " is-thinking"
      : game.inCheck()
        ? " is-check"
        : playerTurn
          ? " is-your-turn"
          : "";

  return (
    <div className="pl-arena">
      <header className="pl-hero">
        <div className="pl-hero__badge">
          <span aria-hidden="true">⚔</span> Arcade Arena
        </div>
        <div className="pl-hero__copy">
          <h1 className="pl-hero__title">Stockfish Arena</h1>
          <p className="pl-hero__sub">
            Pick your side and rating, then outplay the engine on the board.
          </p>
        </div>
        <div className="pl-hero__chips">
          <span className="pl-chip">Stockfish 19 · Lite</span>
          <span className="pl-chip">Depth 10</span>
          <span className="pl-chip pl-chip--gold">Elo {difficulty}</span>
        </div>
      </header>

      <div className="trainer-grid play-layout pl-layout">
        <div className="work-col play-work pl-work">
          <div className="pl-strip pl-strip--boss" data-active={thinking && !gameOver}>
            <span className="pl-strip__avatar" aria-hidden="true">♞</span>
            <span className="pl-strip__id">
              <span className="pl-strip__name">Stockfish 19</span>
              <span className="pl-strip__meta">
                Boss · {bossSide} · Elo {difficulty}
              </span>
            </span>
            <span
              className="pl-strip__captured"
              aria-label={`Pieces Stockfish captured: ${bossCaptured.length}`}
            >
              {bossCaptured.length ? (
                bossCaptured.map((glyph, i) => (
                  <span key={`${glyph}-${i}`} aria-hidden="true">{glyph}</span>
                ))
              ) : (
                <span className="pl-strip__nocap" aria-hidden="true">—</span>
              )}
            </span>
            <span className="pl-strip__tag">
              {thinking && !gameOver ? "Thinking…" : activeLevel.label}
            </span>
          </div>

          <div className="board-plate pl-board">
            <span className="tick tick--tl" aria-hidden="true" />
            <span className="tick tick--tr" aria-hidden="true" />
            <span className="tick tick--bl" aria-hidden="true" />
            <span className="tick tick--br" aria-hidden="true" />
            <div className="board-wrap">
              <Chessboard options={boardOptions} />
            </div>

            {pendingPromotion && (
              <div
                className="promo-picker pl-promo"
                role="dialog"
                aria-label="Choose promotion piece"
              >
                <span className="pl-promo__title">Promote to</span>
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
                  className="promo-cancel pl-promo__cancel"
                  onClick={() => setPendingPromotion(null)}
                >
                  Cancel
                </button>
              </div>
            )}
          </div>

          <div className="pl-strip pl-strip--you" data-active={(playerTurn || (!engine && !gameOver)) && !thinking}>
            <span className="pl-strip__avatar" aria-hidden="true">{playerGlyph}</span>
            <span className="pl-strip__id">
              <span className="pl-strip__name">You</span>
              <span className="pl-strip__meta">
                {playerSide} · {playerTurn ? "Your turn" : thinking ? "Engine thinking" : gameOver ? "Battle over" : "Waiting"}
              </span>
            </span>
            <span
              className="pl-strip__captured"
              aria-label={`Pieces you captured: ${playerCaptured.length}`}
            >
              {playerCaptured.length ? (
                playerCaptured.map((glyph, i) => (
                  <span key={`${glyph}-${i}`} aria-hidden="true">{glyph}</span>
                ))
              ) : (
                <span className="pl-strip__nocap" aria-hidden="true">—</span>
              )}
            </span>
            <span
              className={`pl-mat pl-mat--${material.tone}`}
              aria-label={`Material ${material.label}`}
            >
              <span className="pl-mat__k">Material</span>
              <span className="pl-mat__v">{material.label}</span>
            </span>
          </div>

          {gameOver ? (
            <div
              className={`pl-result pl-result--${gameOver.outcome}`}
              role="status"
              aria-live="polite"
            >
              <div className="pl-result__burst" aria-hidden="true">{outcomeGlyph}</div>
              <div className="pl-result__copy">
                <span className="pl-result__k">Battle Complete</span>
                <h2 className="pl-result__title">{outcomeTitle}</h2>
                <p className="pl-result__msg">{statusText}</p>
                <div className="pl-result__pills">
                  <span className="pl-pill">{gameOver.meta.result}</span>
                  <span className="pl-pill pl-pill--xp">+10 XP</span>
                  <span className="pl-pill">{playerSide}</span>
                </div>
              </div>
              <div className="pl-result__actions">
                <button
                  type="button"
                  className="pl-btn pl-btn--primary"
                  onClick={reviewGame}
                >
                  Review game
                </button>
                <button
                  type="button"
                  className="pl-btn pl-btn--ghost"
                  onClick={() => startGame(playerColor)}
                  disabled={!engine}
                >
                  Rematch
                </button>
              </div>
              <p className="pl-result__auto">
                Opening Game Review automatically — verdicts land in a moment.
              </p>
            </div>
          ) : (
            <div
              className={`pl-status${statusTone}`}
              role="status"
              aria-live="polite"
            >
              <span
                className={`pl-status__orb${dotClass ? ` ${dotClass}` : ""}`}
                aria-hidden="true"
              />
              <div className="pl-status__copy">
                <span className="pl-status__label">{statusLabel}</span>
                <span className="pl-status__text">{statusText}</span>
              </div>
              <div className="pl-status__chips">
                <span className="pl-chip pl-chip--sm">
                  {!engine ? "Engine offline" : `${turnSide} to move`}
                </span>
                <span className="pl-chip pl-chip--sm pl-chip--ghost">
                  Depth 10
                </span>
              </div>
              <button
                type="button"
                className="pl-btn pl-btn--ghost pl-btn--sm"
                onClick={() => startGame(playerColor)}
                disabled={!engine}
              >
                New game
              </button>
            </div>
          )}

          <div className="pl-moves" aria-label="Move list">
            <div className="pl-moves__head">
              <span className="pl-card__k">Moves</span>
              <span className="pl-moves__count">{history.length} plies</span>
            </div>
            <div className="pl-moves__body">
              {movePairs.length === 0 ? (
                <span className="pl-moves__empty">No moves yet. Make the first move.</span>
              ) : (
                movePairs.map((pair) => (
                  <span className="play-move-pair pl-move-pair" key={pair.n}>
                    <span className="play-move-pair__n pl-move-pair__n">{pair.n}.</span>
                    <span className="play-move-pair__w pl-move-pair__w">{pair.w}</span>
                    {pair.b ? <span className="play-move-pair__b pl-move-pair__b">{pair.b}</span> : null}
                  </span>
                ))
              )}
            </div>
          </div>

          <p className="play-hint pl-hint">
            Drag a piece or tap a square to move. Legal moves show as dots.
          </p>
        </div>

        <aside className="rail play-rail pl-rail">
          <section className="pl-card pl-boss">
            <div className="pl-boss__head">
              <span className="pl-boss__glyph" aria-hidden="true">♞</span>
              <div className="pl-boss__id">
                <span className="pl-card__k">Arena Boss</span>
                <h2 className="pl-boss__name">Stockfish 19</h2>
              </div>
              <span className="pl-pill pl-pill--pink">{activeLevel.label}</span>
            </div>
            <div className="pl-boss__stats">
              <div className="pl-stat">
                <span className="pl-stat__k">Rating</span>
                <span className="pl-stat__v">{difficulty}</span>
              </div>
              <div className="pl-stat">
                <span className="pl-stat__k">Search</span>
                <span className="pl-stat__v">Depth 10</span>
              </div>
              <div className="pl-stat pl-stat--xp">
                <span className="pl-stat__k">Reward</span>
                <span className="pl-stat__v">+10 XP</span>
              </div>
            </div>
            <p className="pl-boss__note">
              {gameOver
                ? "Battle complete. Reward secured."
                : "Finish the game to claim +10 XP."}
            </p>
          </section>

          <section className="pl-card pl-setup">
            <span className="pl-card__k">Battle Setup</span>
            <div className="pl-field">
              <span className="pl-field__label">Play as</span>
              <div className="pl-side" role="group" aria-label="Play as">
                <button
                  type="button"
                  className={`pl-side__btn${playerColor === "w" ? " is-active" : ""}`}
                  aria-pressed={playerColor === "w"}
                  onClick={() => {
                    if (!engine || playerColor === "w") return;
                    startGame("w");
                  }}
                >
                  <span className="pl-side__glyph" aria-hidden="true">♔</span>
                  <span>White</span>
                </button>
                <button
                  type="button"
                  className={`pl-side__btn${playerColor === "b" ? " is-active" : ""}`}
                  aria-pressed={playerColor === "b"}
                  onClick={() => {
                    if (!engine || playerColor === "b") return;
                    startGame("b");
                  }}
                >
                  <span className="pl-side__glyph" aria-hidden="true">♚</span>
                  <span>Black</span>
                </button>
              </div>
            </div>

            <div className="pl-field">
              <span className="pl-field__label">Opponent rating</span>
              <div className="pl-levels" role="radiogroup" aria-label="Difficulty">
                {LEVELS.map((level) => (
                  <button
                    key={level.elo}
                    type="button"
                    role="radio"
                    aria-checked={difficulty === level.elo}
                    className={`pl-level${difficulty === level.elo ? " is-active" : ""}`}
                    onClick={() => setDifficulty(level.elo)}
                  >
                    <span className="pl-level__elo">{level.note}</span>
                    <span className="pl-level__label">{level.label}</span>
                  </button>
                ))}
              </div>
            </div>

            <button
              type="button"
              className="pl-btn pl-btn--primary pl-btn--cta"
              onClick={() => startGame(playerColor)}
              disabled={!engine}
            >
              <span aria-hidden="true">⚔</span>
              {gameOver ? "Rematch" : history.length ? "New battle" : "Start battle"}
            </button>
            <p className="pl-setup__note">
              Changing side starts a fresh game. Difficulty applies to the next engine move.
            </p>
          </section>

          <div className="pl-quick">
            <button
              type="button"
              className="pl-btn pl-btn--ghost pl-btn--sm"
              onClick={() => startGame(playerColor)}
              disabled={!engine}
            >
              Restart
            </button>
            {gameOver && (
              <button
                type="button"
                className="pl-btn pl-btn--ghost pl-btn--sm"
                onClick={reviewGame}
              >
                Review now
              </button>
            )}
          </div>

          <div className="pl-chips">
            <span className="pl-chip pl-chip--sm">Stockfish 19 Lite</span>
            <span className="pl-chip pl-chip--sm">Auto-review</span>
          </div>
        </aside>
      </div>
    </div>
  );
}
