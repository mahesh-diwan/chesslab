import { useEffect, useMemo, useRef, useState } from "react";
import { Chess } from "chess.js";
import { Chessboard } from "react-chessboard";
import { BOARD_STYLE, CLASS_COLORS } from "../boardTheme";
import MoveBadge from "./MoveBadge";
import { playMoveSound, playUiSound } from "../services/sounds";
import {
  loadAllMistakes,
  recordMistakeReview,
  deleteMistake,
  loadTrainingStat,
  saveTrainingStat,
  loadArchive,
  recordBlunderDrill,
} from "../services/storage";
import {
  selectAllActive,
  nextDue,
  localDayKey,
  NEW_CARDS_PER_DAY,
} from "../services/srs";
import {
  buildBlunderDrills,
  evaluateBlunderAnswer,
  getPunishTarget,
} from "../services/blunderDrills";
import { searchPosition } from "../services/analyzer";
import { explainReason } from "../services/reviewModel";

function pad(n) {
  return String(n).padStart(2, "0");
}

function uciToSan(fen, uci) {
  if (!uci || uci === "(none)") return null;
  try {
    const chess = new Chess(fen);
    const move = chess.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci[4] || "q",
    });
    return move?.san ?? null;
  } catch {
    return null;
  }
}

function isFresh(card) {
  return (Number(card?.attempts) || 0) === 0 && card?.lastReviewedAt == null;
}

function isReview(card) {
  return (
    (Number(card?.attempts) || 0) > 0 ||
    (Number(card?.intervalIndex) || 0) > 0 ||
    card?.lastReviewedAt != null
  );
}

function localDayLabel(ts) {
  if (!ts) return "later";
  try {
    return new Date(ts).toLocaleDateString(undefined, {
      weekday: "short",
      month: "short",
      day: "numeric",
    });
  } catch {
    return "later";
  }
}

function pickTodayQueue(active, dayStat, now = Date.now()) {
  const seenIds = Array.isArray(dayStat?.ids) ? dayStat.ids : [];
  const reviews = active
    .filter((card) => card.dueAt <= now && isReview(card))
    .sort((a, b) => (a.dueAt - b.dueAt) || String(a.id).localeCompare(String(b.id)));

  const fresh = active
    .filter(isFresh)
    .sort((a, b) => (a.createdAt - b.createdAt) || String(a.id).localeCompare(String(b.id)));

  let unseenBudget = Math.max(0, NEW_CARDS_PER_DAY - seenIds.length);
  const freshPicked = [];
  for (const card of fresh) {
    if (seenIds.includes(card.id)) {
      freshPicked.push(card);
      continue;
    }
    if (unseenBudget > 0) {
      freshPicked.push(card);
      unseenBudget -= 1;
    }
  }
  return [...reviews, ...freshPicked];
}

function sameId(a, b) {
  return a != null && b != null && String(a) === String(b);
}

function QuestPips({ progress = 0, target = 3 }) {
  const total = Math.max(1, Number(target) || 3);
  const done = Math.max(0, Math.min(total, Number(progress) || 0));
  return (
    <span className="pz-pips" aria-hidden="true">
      {Array.from({ length: total }, (_, i) => (
        <span key={i} className={i < done ? "is-on" : ""} />
      ))}
    </span>
  );
}

export default function Puzzles({
  engine,
  analysis: _analysis,
  onGoReview,
  mode: modeProp,
  onModeChange,
  onGameEvent,
  gamification = null,
}) {
  const [modeLocal, setModeLocal] = useState("mistakes");
  const mode = modeProp ?? modeLocal;
  const setMode = onModeChange ?? setModeLocal;

  return (
    <>
      <div className="section-head">
        <span className="section-head__dot" aria-hidden="true" />
        <span className="section-head__name">Puzzles</span>
        <span className="section-head__lead" aria-hidden="true" />
        <span className="section-head__meta">
          {mode === "mistakes" ? "Mistake deck" : "Spot the blunder"}
        </span>
      </div>

      <div className="puzzle-mode-switch pz-mode-switch">
        <div
          className="puzzle-mode-switch__control pz-mode-switch__control"
          role="group"
          aria-label="Puzzle mode"
        >
          <button
            type="button"
            className={`pz-mode-tab pz-mode-tab--mistakes ${mode === "mistakes" ? "is-active" : ""}`}
            aria-pressed={mode === "mistakes"}
            aria-label="Mistake deck"
            onClick={() => setMode("mistakes")}
          >
            <span className="pz-mode-tab__glyph" aria-hidden="true">⚔️</span>
            <span className="pz-mode-tab__text">
              <span className="pz-mode-tab__name">Mistake deck</span>
              <span className="pz-mode-tab__sub">Refight your old bosses</span>
            </span>
          </button>
          <button
            type="button"
            className={`pz-mode-tab pz-mode-tab--blunder ${mode === "blunder" ? "is-active" : ""}`}
            aria-pressed={mode === "blunder"}
            aria-label="Spot the blunder"
            onClick={() => setMode("blunder")}
          >
            <span className="pz-mode-tab__glyph" aria-hidden="true"></span>
            <span className="pz-mode-tab__text">
              <span className="pz-mode-tab__name">Spot the blunder</span>
              <span className="pz-mode-tab__sub">Judge the move, punish it</span>
            </span>
          </button>
        </div>
      </div>

      {mode === "mistakes" ? (
        <MistakeDeck
          engine={engine}
          onGoReview={onGoReview}
          onGameEvent={onGameEvent}
          gamification={gamification}
        />
      ) : (
        <SpotBlunder
          engine={engine}
          onGoReview={onGoReview}
          onGameEvent={onGameEvent}
          gamification={gamification}
        />
      )}
    </>
  );
}

function MistakeDeck({ onGoReview, onGameEvent, gamification = null }) {
  const [allCards, setAllCards] = useState([]);
  const [dayStat, setDayStat] = useState({ count: 0, ids: [] });
  const [dayKey, setDayKey] = useState(() => localDayKey());
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState("");
  const [practiceAhead, setPracticeAhead] = useState(false);
  const [queueIndex, setQueueIndex] = useState(0);
  const [feedback, setFeedback] = useState(null);
  const [solvedFen, setSolvedFen] = useState(null);
  const [hadWrong, setHadWrong] = useState(false);
  const [answered, setAnswered] = useState(false);
  const [attemptSquare, setAttemptSquare] = useState(null); // { from, to }
  const [solutionSquare, setSolutionSquare] = useState(null); // { from, to }
  const [sessionStreak, setSessionStreak] = useState(0);
  const seenPersistedRef = useRef(new Set());

  async function refresh(loadDay = true) {
    setLoading(true);
    try {
      const cards = await loadAllMistakes();
      setAllCards(Array.isArray(cards) ? cards : []);
      const key = localDayKey();
      setDayKey(key);
      if (loadDay) {
        const stat = (await loadTrainingStat(`newCards:${key}`)) ?? { count: 0, ids: [] };
        const ids = Array.isArray(stat.ids) ? stat.ids : [];
        setDayStat({ count: ids.length || Number(stat.count) || 0, ids });
        seenPersistedRef.current = new Set(ids);
      }
      setNotice("");
    } catch (err) {
      setNotice(err?.message || "Could not read local storage. Deck may be incomplete.");
      setAllCards([]);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    refresh(true);
  }, []);

  const activeCards = useMemo(
    () => allCards.filter((card) => card && card.active),
    [allCards]
  );

  const queue = useMemo(() => {
    if (practiceAhead) return selectAllActive(activeCards);
    return pickTodayQueue(activeCards, dayStat, Date.now());
  }, [activeCards, dayStat, practiceAhead]);

  const safeIndex = queue.length ? Math.min(queueIndex, queue.length - 1) : 0;
  const card = queue[safeIndex] ?? null;
  const dueCount = useMemo(
    () => activeCards.filter((c) => isReview(c) && c.dueAt <= Date.now()).length,
    [activeCards]
  );
  const nextDueAt = useMemo(() => nextDue(activeCards), [activeCards]);

  useEffect(() => {
    setQueueIndex((i) => (queue.length ? Math.min(i, queue.length - 1) : 0));
  }, [queue.length]);

  useEffect(() => {
    // Presenting a fresh card in Today mode counts toward daily cap once.
    if (!card || practiceAhead || loading) return;
    if (!isFresh(card)) return;
    if (seenPersistedRef.current.has(card.id)) return;
    const key = localDayKey();
    const ids = Array.from(seenPersistedRef.current);
    if (ids.includes(card.id)) return;
    const nextIds = [...ids, card.id];
    const nextStat = { count: nextIds.length, ids: nextIds };
    seenPersistedRef.current = new Set(nextIds);
    setDayStat(nextStat);
    setDayKey(key);
    saveTrainingStat(`newCards:${key}`, nextStat).catch((err) => {
      setNotice(err?.message || "Could not save daily counter.");
    });
  }, [card?.id, practiceAhead, loading]); // eslint-disable-line react-hooks/exhaustive-deps

  function resetCardState() {
    setFeedback(null);
    setSolvedFen(null);
    setHadWrong(false);
    setAnswered(false);
    setAttemptSquare(null);
    setSolutionSquare(null);
  }

  function goNext() {
    resetCardState();
    setQueueIndex((i) => {
      if (!queue.length) return 0;
      return i + 1 < queue.length ? i + 1 : 0;
    });
  }

  async function commitReview(result) {
    if (!card || answered) return;
    setAnswered(true);
    try {
      const updated = await recordMistakeReview(card.id, result, Date.now());
      if (updated) {
        setAllCards((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      } else {
        await refresh(false);
      }
    } catch (err) {
      setNotice(err?.message || "Could not save review.");
    }
  }

  async function handleDelete() {
    if (!card) return;
    try {
      await deleteMistake(card.id);
      setAllCards((prev) => prev.filter((c) => c.id !== card.id));
      resetCardState();
      setQueueIndex((i) => Math.max(0, i));
    } catch (err) {
      setNotice(err?.message || "Could not remove card.");
    }
  }

  function handlePieceDrop({ sourceSquare, targetSquare }) {
    if (!targetSquare || !card || solvedFen || answered) return false;
    const chess = new Chess(card.fen);
    let move;
    try {
      move = chess.move({ from: sourceSquare, to: targetSquare, promotion: "q" });
    } catch {
      return false;
    }
    if (!move) return false;

    setAttemptSquare({ from: sourceSquare, to: targetSquare });

    if (move.san === card.playedSan) {
      setHadWrong(true);
      playUiSound("error");
      setFeedback({
        kind: "bad",
        text: "That is the move you played back then. Find a better one.",
      });
      return false;
    }

    const hasBest = card.bestMove && card.bestMove !== "(none)";
    const bestSan = uciToSan(card.fen, card.bestMove);
    const isBest = hasBest
      ? bestSan
        ? move.san === bestSan
        : move.from + move.to === card.bestMove.slice(0, 4)
      : true;

    if (isBest) {
      setSolvedFen(chess.fen());
      const bestFrom = hasBest ? String(card.bestMove).slice(0, 2) : sourceSquare;
      const bestTo = hasBest ? String(card.bestMove).slice(2, 4) : targetSquare;
      setSolutionSquare({ from: bestFrom, to: bestTo });
      const result = hadWrong ? "missed" : "solved";
      setSessionStreak((s) => (hadWrong ? 0 : s + 1));
      playMoveSound(move, { check: chess.inCheck(), mate: chess.isCheckmate() });
      playUiSound("success");
      if (!hadWrong) onGameEvent?.("puzzle_correct");
      else onGameEvent?.("mistake_retry_correct");
      setFeedback({
        kind: hadWrong ? "near" : "good",
        text: hadWrong
          ? `Correct, after a miss. ${bestSan ?? move.san} was the move. +20 XP`
          : `Solved. ${bestSan ?? move.san} was the move. +10 XP`,
      });
      void commitReview(result);
      return true;
    }

    setHadWrong(true);
    playUiSound("error");
    onGameEvent?.("puzzle_wrong");
    setFeedback({ kind: "near", text: "Legal, but not the best. Look again." });
    return false;
  }

  async function handleReveal() {
    if (!card || answered) return;
    const bestSan = uciToSan(card.fen, card.bestMove);
    const hasBest = card.bestMove && card.bestMove !== "(none)";
    if (hasBest) {
      setSolutionSquare({
        from: String(card.bestMove).slice(0, 2),
        to: String(card.bestMove).slice(2, 4),
      });
    }
    setSessionStreak(0);
    setFeedback({
      kind: "bad",
      text: bestSan ? `Answer: ${bestSan}. Marked for review.` : "Answer unavailable. Marked for review.",
    });
    await commitReview("missed");
  }

  const bestSan = card ? uciToSan(card.fen, card.bestMove) : null;
  const squareStyles = {};
  if (attemptSquare?.from) {
    squareStyles[attemptSquare.from] = {
      backgroundColor: "rgba(255, 107, 87, 0.24)",
      boxShadow: "inset 0 0 0 2px rgba(255, 107, 87, 0.55)",
    };
  }
  if (attemptSquare?.to) {
    squareStyles[attemptSquare.to] = {
      backgroundColor: "rgba(255, 107, 87, 0.30)",
      boxShadow: "inset 0 0 0 2px rgba(255, 107, 87, 0.55)",
    };
  }
  if (solutionSquare?.from) {
    squareStyles[solutionSquare.from] = {
      ...(squareStyles[solutionSquare.from] || {}),
      backgroundColor: "rgba(95, 240, 192, 0.28)",
      boxShadow: "inset 0 0 0 2px rgba(95, 240, 192, 0.72)",
    };
  }
  if (solutionSquare?.to) {
    squareStyles[solutionSquare.to] = {
      ...(squareStyles[solutionSquare.to] || {}),
      backgroundColor: "rgba(95, 240, 192, 0.38)",
      boxShadow: "inset 0 0 0 2px rgba(95, 240, 192, 0.72)",
    };
  }
  const boardOptions = card
    ? {
        ...BOARD_STYLE,
        position: solvedFen ?? card.fen,
        allowDragging: !solvedFen && !answered,
        allowDrawingArrows: false,
        onPieceDrop: handlePieceDrop,
        squareStyles,
      }
    : null;
  const side = card ? card.fen?.split(" ")[1] : "w";
  const verdictColor = card ? CLASS_COLORS[card.classification] ?? "var(--ink-muted)" : "var(--ink-muted)";
  const whyText = card
    ? explainReason(card.reason, { classification: card.classification, san: card.playedSan })
    : "";
  const status = !card
    ? "Solving"
    : answered
      ? feedback?.kind === "good" || (feedback?.kind === "near" && solvedFen)
        ? "Correct"
        : "Wrong"
      : "Solving";
  const newTodayCount = Math.min(dayStat.ids?.length ?? 0, NEW_CARDS_PER_DAY);
  const questProgress = gamification?.quest?.progress ?? 0;
  const questTarget = gamification?.quest?.target ?? 3;
  const boardState = solvedFen
    ? "good"
    : feedback?.kind === "bad" || answered
      ? "bad"
      : feedback?.kind === "near"
        ? "near"
        : "";
  const earnedXp = solvedFen ? (hadWrong ? 20 : 10) : 0;
  if (loading) {
    return (
      <div className="pz-loading" role="status">
        <span className="pz-loading__spinner" aria-hidden="true" />
        <span>Summoning mistake deck…</span>
      </div>
    );
  }

  if (!activeCards.length) {
    return (
      <div className="empty-state pz-empty">
        <span className="pz-empty__glyph" aria-hidden="true">🛡️</span>
        <span className="pz-empty__kicker">YOUR MISTAKE DECK</span>
        <h2 className="empty-state__title">No mistake cards yet.</h2>
        <p className="empty-state__text">
          Analyse a game in Game Review first. Mistakes, misses, and blunders become cards here.
        </p>
        {notice ? <p className="feedback is-bad" role="status">{notice}</p> : null}
        <button type="button" className="plaque plaque--sun pz-btn pz-btn--primary" onClick={onGoReview}>
          Go to Game Review
        </button>
      </div>
    );
  }

  if (!card && !practiceAhead) {
    return (
      <div className="empty-state pz-empty pz-empty--clear">
        <span className="pz-empty__glyph" aria-hidden="true">🌙</span>
        <span className="pz-empty__kicker">QUEST CLEARED</span>
        <h2 className="empty-state__title">Today is clear.</h2>
        <p className="empty-state__text">
          No cards due now. Next due: {localDayLabel(nextDueAt)}.
        </p>
        <div className="pz-empty__stats">
          <span className="pz-mini-stat"><b>{dueCount}</b> due now</span>
          <span className="pz-mini-stat"><b>{activeCards.length}</b> cards</span>
          <span className="pz-mini-stat"><b>{newTodayCount}/{NEW_CARDS_PER_DAY}</b> new today</span>
        </div>
        {notice ? <p className="feedback is-bad" role="status">{notice}</p> : null}
        <div className="pz-empty__actions">
          <button type="button" className="plaque plaque--sun pz-btn pz-btn--primary" onClick={() => { setPracticeAhead(true); setQueueIndex(0); resetCardState(); }}>
            Practice ahead
          </button>
          <button type="button" className="plaque plaque--line pz-btn pz-btn--ghost" onClick={onGoReview}>
            Go to Game Review
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="trainer-grid puzzle-layout pz-layout">
      <div className="work-col puzzle-work-col pz-board-col">
        <div className="board-meta puzzle-board-meta pz-board-meta">
          <span className="micro puzzle-board-meta__left pz-round-chip">
            <span className="pz-round-chip__dot" aria-hidden="true" />
            {practiceAhead ? "Practice ahead" : "Today"} · {pad(safeIndex + 1)}/{pad(queue.length)}
          </span>
          <span className={`puzzle-status puzzle-status--${status.toLowerCase()} pz-status pz-status--${status.toLowerCase()}`} role="status" aria-live="polite">
            {status}
          </span>
        </div>

        <div className={`board-plate pz-board-plate ${boardState ? `is-${boardState}` : ""}`}>
          <span className="tick tick--tl" aria-hidden="true" />
          <span className="tick tick--tr" aria-hidden="true" />
          <span className="tick tick--bl" aria-hidden="true" />
          <span className="tick tick--br" aria-hidden="true" />
          <div className="board-wrap pz-board-wrap">
            {boardOptions ? <Chessboard options={boardOptions} /> : null}
          </div>
          {solvedFen ? (
            <div className="pz-reward-pop" aria-hidden="true">
              <span className="pz-reward-pop__xp">+{earnedXp} XP</span>
              {sessionStreak > 1 ? <span className="pz-reward-pop__combo">COMBO ×{sessionStreak}</span> : null}
            </div>
          ) : null}
        </div>

        <div className="puzzle-key-stats pz-stats" aria-label="Puzzle stats">
          <div className="puzzle-key-stat pz-stat pz-stat--due">
            <span className="pz-stat__icon" aria-hidden="true">📋</span>
            <span className="pz-stat__body">
              <span className="puzzle-key-stat__k pz-stat__k">Due</span>
              <span className="puzzle-key-stat__v pz-stat__v">{dueCount}</span>
            </span>
          </div>
          <div className="puzzle-key-stat pz-stat pz-stat--new">
            <span className="pz-stat__icon" aria-hidden="true">✨</span>
            <span className="pz-stat__body">
              <span className="puzzle-key-stat__k pz-stat__k">New today</span>
              <span className="puzzle-key-stat__v pz-stat__v">{newTodayCount}/{NEW_CARDS_PER_DAY}</span>
            </span>
          </div>
          <div className="puzzle-key-stat pz-stat pz-stat--streak">
            <span className="pz-stat__icon" aria-hidden="true">🔥</span>
            <span className="pz-stat__body">
              <span className="puzzle-key-stat__k pz-stat__k">Combo</span>
              <span className="puzzle-key-stat__v pz-stat__v">×{sessionStreak}</span>
            </span>
          </div>
        </div>
      </div>

      <aside className="rail puzzle-rail pz-rail">
        <div className="puzzle-rail__head pz-prompt">
          <span className="pz-kicker">{practiceAhead ? "Practice ahead" : "Your turn · Today’s deck"}</span>
          <p className="rail-prompt puzzle-rail__prompt pz-prompt__text">
            Find the best move for {side === "w" ? "White" : "Black"}.
          </p>
        </div>

        <div className="arcade-mission arcade-mission--boss pz-boss">
          <div className="arcade-mission__head pz-boss__head">
            <span className="arcade-mission__glyph pz-boss__glyph" aria-hidden="true">👾</span>
            <div className="pz-boss__titles">
              <span className="arcade-mission__k pz-boss__k">MISTAKE CARD</span>
              <p className="arcade-mission__title pz-boss__title">
                {card ? `Fix ${card.playedSan || "this move"}` : "No card loaded"}
              </p>
            </div>
            <span className="pz-reward-chip arcade-reward">+10 XP</span>
          </div>
          <div className="pz-boss__meta">
            <div className="pz-quest">
              <span className="pz-quest__label">
                Daily quest
                <QuestPips progress={questProgress} target={questTarget} />
              </span>
              <span className="pz-quest__value">
                {questProgress}/{questTarget} fixed
              </span>
            </div>
            {sessionStreak > 1 ? (
              <span className="pz-combo arcade-combo">🔥 COMBO ×{sessionStreak}</span>
            ) : (
              <span className="pz-combo pz-combo--idle">Combo ready</span>
            )}
          </div>
        </div>

        <div className={`puzzle-action-card pz-action-card ${feedback ? `is-${feedback.kind}` : ""}`}>
          <div className="puzzle-feedback-slot pz-feedback" aria-live="polite">
            {feedback ? (
              <p className={`feedback is-${feedback.kind} pz-feedback__msg`} role="status">
                {feedback.text}
              </p>
            ) : (
              <p className="rail-note puzzle-feedback-slot__hint pz-feedback__hint">
                <span className="pz-feedback__icon" aria-hidden="true">♞</span>
                <span>Drag a piece on the board. The move you played back then is not the answer.</span>
              </p>
            )}
            {answered ? (
              <p className="rail-note puzzle-why pz-why">
                <span className="puzzle-why__label pz-why__label">Why:</span> {whyText}
              </p>
            ) : null}
            {notice ? <p className="feedback is-bad pz-feedback__msg" role="status">{notice}</p> : null}
          </div>

          <div className="puzzle-primary-action pz-actions">
            {answered ? (
              <button type="button" className="plaque plaque--sun puzzle-primary-btn pz-btn pz-btn--primary" onClick={goNext}>
                {safeIndex === queue.length - 1 ? "Start over" : "Next puzzle"}
              </button>
            ) : (
              <button type="button" className="plaque plaque--line puzzle-primary-btn pz-btn pz-btn--secondary" onClick={handleReveal}>
                Show answer
              </button>
            )}
          </div>
        </div>

        <details className="puzzle-details pz-details">
          <summary className="puzzle-details__summary pz-details__summary">Details</summary>
          <div className="rail-specs puzzle-details__specs pz-details__specs">
            <div className="spec">
              <span className="spec__k">Source move</span>
              <span className="spec__lead" aria-hidden="true" />
              <span className="spec__v">
                {card?.playedSan ?? "—"} · {card ? String(card.moveNumber).padStart(2, "0") : "—"}
              </span>
            </div>
            <div className="spec">
              <span className="spec__k">Verdict</span>
              <span className="spec__lead" aria-hidden="true" />
              <span className="verdict" style={{ "--verdict": verdictColor }}>
                {card ? <MoveBadge classification={card.classification} size="sm" showLabel /> : "—"}
              </span>
            </div>
            <div className="spec">
              <span className="spec__k">Best move</span>
              <span className="spec__lead" aria-hidden="true" />
              <span className="spec__v">{solvedFen || answered ? (bestSan ?? "—") : "hidden"}</span>
            </div>
            <div className="spec">
              <span className="spec__k">Queue</span>
              <span className="spec__lead" aria-hidden="true" />
              <span className="spec__v">Due {dueCount} · Total {activeCards.length}</span>
            </div>
            <div className="spec">
              <span className="spec__k">Next due</span>
              <span className="spec__lead" aria-hidden="true" />
              <span className="spec__v">{nextDueAt ? localDayLabel(nextDueAt) : "none"}</span>
            </div>
            <div className="spec">
              <span className="spec__k">New today</span>
              <span className="spec__lead" aria-hidden="true" />
              <span className="spec__v">{newTodayCount}/{NEW_CARDS_PER_DAY}</span>
            </div>
          </div>
        </details>

        <div className="rail-actions puzzle-secondary-actions pz-secondary-actions">
          <button type="button" className="plaque plaque--line plaque--sm puzzle-secondary-btn pz-btn pz-btn--ghost pz-btn--sm" onClick={handleDelete}>
            Remove card
          </button>
          {practiceAhead ? (
            <button
              type="button"
              className="plaque plaque--line plaque--sm puzzle-secondary-btn pz-btn pz-btn--ghost pz-btn--sm"
              onClick={() => { setPracticeAhead(false); setQueueIndex(0); resetCardState(); }}
            >
              Back to today
            </button>
          ) : (
            <button
              type="button"
              className="plaque plaque--line plaque--sm puzzle-secondary-btn pz-btn pz-btn--ghost pz-btn--sm"
              onClick={() => { setPracticeAhead(true); setQueueIndex(0); resetCardState(); }}
            >
              Practice ahead
            </button>
          )}
        </div>
      </aside>
    </div>
  );
}

function SpotBlunder({ engine, onGoReview, onGameEvent, gamification = null }) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState("");
  const [index, setIndex] = useState(0);
  const [answer, setAnswer] = useState(null); // 'safe' | 'blunder'
  const [result, setResult] = useState(null);
  const [recorded, setRecorded] = useState(false);
  const [punishStage, setPunishStage] = useState(false);
  const [punishTarget, setPunishTarget] = useState(null);
  const [punishLoading, setPunishLoading] = useState(false);
  const [punishFeedback, setPunishFeedback] = useState(null);
  const [punishFen, setPunishFen] = useState(null);
  const [punishSolved, setPunishSolved] = useState(false);
  const [punishAttempt, setPunishAttempt] = useState(null); // { from, to }
  const [sessionStreak, setSessionStreak] = useState(0);
  const [sessionCorrect, setSessionCorrect] = useState(0);

  useEffect(() => {
    let alive = true;
    async function load() {
      setLoading(true);
      try {
        const games = await loadArchive();
        if (!alive) return;
        const seed = `${Date.now()}-${Math.random()}`;
        const drills = buildBlunderDrills(games, { limit: 20, seed });
        setItems(drills);
        setNotice("");
      } catch (err) {
        if (!alive) return;
        setItems([]);
        setNotice(err?.message || "Could not load archived games.");
      } finally {
        if (alive) setLoading(false);
      }
    }
    load();
    return () => {
      alive = false;
    };
  }, []);

  const item = items[index] ?? null;
  const safeIndex = items.length ? Math.min(index, items.length - 1) : 0;

  function resetItemState() {
    setAnswer(null);
    setResult(null);
    setRecorded(false);
    setPunishStage(false);
    setPunishTarget(null);
    setPunishLoading(false);
    setPunishFeedback(null);
    setPunishFen(null);
    setPunishSolved(false);
    setPunishAttempt(null);
  }

  function goNext() {
    resetItemState();
    setIndex((i) => (items.length ? (i + 1 < items.length ? i + 1 : 0) : 0));
  }

  async function handleAnswer(choice) {
    if (!item || answer) return;
    const evalResult = evaluateBlunderAnswer(item, choice);
    setAnswer(choice);
    setResult(evalResult);
    setSessionStreak((s) => (evalResult.correct ? s + 1 : 0));
    if (evalResult.correct) {
      setSessionCorrect((n) => n + 1);
      playUiSound("success");
      onGameEvent?.("puzzle_correct");
    } else {
      playUiSound("error");
      onGameEvent?.("puzzle_wrong");
    }
    if (!recorded) {
      setRecorded(true);
      try {
        await recordBlunderDrill(evalResult.correct);
      } catch (err) {
        setNotice(err?.message || "Could not save drill result.");
      }
    }
  }

  async function startPunish() {
    if (!item || item.kind !== "blunder" || !item.fenAfter) return;
    setPunishStage(true);
    setPunishFeedback(null);
    setPunishFen(null);
    setPunishSolved(false);

    const local = getPunishTarget(item, item.nextEntry);
    if (local) {
      setPunishTarget(local);
      return;
    }

    if (!engine) {
      setPunishTarget(null);
      setPunishFeedback({ kind: "near", text: "No engine available for the punish line. Skip to continue." });
      return;
    }

    setPunishLoading(true);
    try {
      const report = await searchPosition(engine, item.fenAfter, { depth: 12, multipv: 1 });
      const bestMove = report?.bestMove;
      const bestSan = uciToSan(item.fenAfter, bestMove);
      if (bestMove && bestMove !== "(none)" && bestSan) {
        setPunishTarget({ bestMove, bestSan });
      } else {
        setPunishTarget(null);
        setPunishFeedback({ kind: "near", text: "No punish line found. Skip to continue." });
      }
    } catch (err) {
      setPunishTarget(null);
      setPunishFeedback({
        kind: "near",
        text: err?.name === "AbortError" ? "Punish search stopped. Skip to continue." : "Punish search failed. Skip to continue.",
      });
    } finally {
      setPunishLoading(false);
    }
  }

  function handlePunishDrop({ sourceSquare, targetSquare }) {
    if (!item?.fenAfter || !punishTarget || punishSolved || punishLoading) return false;
    if (!targetSquare) return false;
    const chess = new Chess(item.fenAfter);
    let move;
    try {
      move = chess.move({ from: sourceSquare, to: targetSquare, promotion: "q" });
    } catch {
      return false;
    }
    if (!move) return false;

    setPunishAttempt({ from: sourceSquare, to: targetSquare });

    const target = punishTarget.bestMove;
    const targetSan = punishTarget.bestSan || uciToSan(item.fenAfter, target);
    const isMatch = targetSan
      ? move.san === targetSan
      : move.from + move.to === String(target).slice(0, 4);

    if (isMatch) {
      playMoveSound(move, { check: chess.inCheck(), mate: chess.isCheckmate() });
      playUiSound("success");
      setPunishFen(chess.fen());
      setPunishSolved(true);
      setPunishFeedback({ kind: "good", text: "Solved. That was the punish." });
      return true;
    }

    playUiSound("error");
    setPunishFeedback({ kind: "near", text: "Legal, but not the punish. Try again." });
    return false;
  }

  const boardFen = punishStage ? (punishFen ?? item?.fenAfter ?? null) : (item?.fenAfter ?? null);
  const squareStyles = {};
  if (item && !punishStage) {
    for (const sq of [item.playedFrom, item.playedTo]) {
      if (sq) squareStyles[sq] = { backgroundColor: "rgba(92, 200, 255, 0.24)" };
    }
  }
  if (item && punishStage) {
    if (punishAttempt?.from) {
      squareStyles[punishAttempt.from] = {
        backgroundColor: "rgba(255, 107, 87, 0.24)",
        boxShadow: "inset 0 0 0 2px rgba(255, 107, 87, 0.55)",
      };
    }
    if (punishAttempt?.to) {
      squareStyles[punishAttempt.to] = {
        backgroundColor: "rgba(255, 107, 87, 0.30)",
        boxShadow: "inset 0 0 0 2px rgba(255, 107, 87, 0.55)",
      };
    }
    const sol = punishTarget?.bestMove;
    if (sol && (punishSolved || punishAttempt)) {
      const from = String(sol).slice(0, 2);
      const to = String(sol).slice(2, 4);
      if (from) {
        squareStyles[from] = {
          ...(squareStyles[from] || {}),
          backgroundColor: "rgba(95, 240, 192, 0.28)",
          boxShadow: "inset 0 0 0 2px rgba(95, 240, 192, 0.72)",
        };
      }
      if (to) {
        squareStyles[to] = {
          ...(squareStyles[to] || {}),
          backgroundColor: "rgba(95, 240, 192, 0.38)",
          boxShadow: "inset 0 0 0 2px rgba(95, 240, 192, 0.72)",
        };
      }
    }
  }

  const sideToMove = boardFen ? boardFen.split(" ")[1] : "w";
  const boardOptions = item && boardFen
    ? {
        ...BOARD_STYLE,
        position: boardFen,
        allowDragging: Boolean(punishStage && punishTarget && !punishSolved && !punishLoading),
        allowDrawingArrows: false,
        squareStyles,
        onPieceDrop: handlePunishDrop,
      }
    : null;

  const canOfferPunish = item?.kind === "blunder" && answer != null && !punishStage;
  const verdictColor = item ? CLASS_COLORS[item.classification] ?? "var(--ink-muted)" : "var(--ink-muted)";
  const status = !answer ? "Solving" : result?.correct ? "Correct" : "Wrong";
  const showNext = answer && (!punishStage || punishSolved || (punishStage && !punishTarget && !punishLoading));
  const questProgress = gamification?.quest?.progress ?? 0;
  const questTarget = gamification?.quest?.target ?? 3;
  const boardState = punishSolved || punishFeedback?.kind === "good"
    ? "good"
    : punishStage
      ? (punishAttempt || punishFeedback?.kind === "near" ? "near" : "")
      : result
        ? (result.correct ? "good" : "bad")
        : "";
  const rewardPop = punishSolved ? "PUNISH!" : result?.correct ? "+10 XP" : null;
  if (loading) {
    return (
      <div className="pz-loading" role="status">
        <span className="pz-loading__spinner" aria-hidden="true" />
        <span>Scouting blunder drills…</span>
      </div>
    );
  }

  if (!items.length) {
    return (
      <div className="empty-state pz-empty">
        <span className="pz-empty__glyph" aria-hidden="true"></span>
        <span className="pz-empty__kicker">NO DRILLS YET</span>
        <h2 className="empty-state__title">No drills yet.</h2>
        <p className="empty-state__text">
          Analyse games in Game Review first. This drill mixes safe moves and blunders from your archive.
        </p>
        {notice ? <p className="feedback is-bad" role="status">{notice}</p> : null}
        <button type="button" className="plaque plaque--sun pz-btn pz-btn--primary" onClick={onGoReview}>
          Go to Game Review
        </button>
      </div>
    );
  }

  return (
    <div className="trainer-grid puzzle-layout pz-layout">
      <div className="work-col puzzle-work-col pz-board-col">
        <div className="board-meta puzzle-board-meta pz-board-meta">
          <span className="micro puzzle-board-meta__left pz-round-chip">
            <span className="pz-round-chip__dot" aria-hidden="true" />
            Drill {pad(safeIndex + 1)}/{pad(items.length)}
          </span>
          <span className={`puzzle-status puzzle-status--${status.toLowerCase()} pz-status pz-status--${status.toLowerCase()}`} role="status" aria-live="polite">
            {status}
          </span>
        </div>

        <div className={`board-plate pz-board-plate ${boardState ? `is-${boardState}` : ""}`}>
          <span className="tick tick--tl" aria-hidden="true" />
          <span className="tick tick--tr" aria-hidden="true" />
          <span className="tick tick--bl" aria-hidden="true" />
          <span className="tick tick--br" aria-hidden="true" />
          <div className="board-wrap pz-board-wrap">
            {boardOptions ? <Chessboard options={boardOptions} /> : null}
          </div>
          {rewardPop ? (
            <div className="pz-reward-pop" aria-hidden="true">
              <span className="pz-reward-pop__xp">{rewardPop}</span>
              {sessionStreak > 1 ? <span className="pz-reward-pop__combo">COMBO ×{sessionStreak}</span> : null}
            </div>
          ) : null}
        </div>

        <div className="puzzle-key-stats pz-stats" aria-label="Drill stats">
          <div className="puzzle-key-stat pz-stat pz-stat--due">
            <span className="pz-stat__icon" aria-hidden="true"></span>
            <span className="pz-stat__body">
              <span className="puzzle-key-stat__k pz-stat__k">Drill</span>
              <span className="puzzle-key-stat__v pz-stat__v">{safeIndex + 1}/{items.length}</span>
            </span>
          </div>
          <div className="puzzle-key-stat pz-stat pz-stat--new">
            <span className="pz-stat__icon" aria-hidden="true">✅</span>
            <span className="pz-stat__body">
              <span className="puzzle-key-stat__k pz-stat__k">Correct</span>
              <span className="puzzle-key-stat__v pz-stat__v">{sessionCorrect}</span>
            </span>
          </div>
          <div className="puzzle-key-stat pz-stat pz-stat--streak">
            <span className="pz-stat__icon" aria-hidden="true">🔥</span>
            <span className="pz-stat__body">
              <span className="puzzle-key-stat__k pz-stat__k">Combo</span>
              <span className="puzzle-key-stat__v pz-stat__v">×{sessionStreak}</span>
            </span>
          </div>
        </div>
      </div>

      <aside className="rail puzzle-rail pz-rail">
        <div className="puzzle-rail__head pz-prompt">
          <span className="pz-kicker">Your turn · Spot the blunder</span>
          <p className="rail-prompt puzzle-rail__prompt pz-prompt__text">
            {punishStage
              ? "Find the punish. Drag the move that makes the blunder hurt."
              : "Was this move safe?"}
          </p>
        </div>

        <div className="arcade-mission arcade-mission--boss pz-boss">
          <div className="arcade-mission__head pz-boss__head">
            <span className="arcade-mission__glyph pz-boss__glyph" aria-hidden="true"></span>
            <div className="pz-boss__titles">
              <span className="arcade-mission__k pz-boss__k">BOSS CHECK</span>
              <p className="arcade-mission__title pz-boss__title">
                {item?.kind === "blunder" ? "Punish the blunder" : "Spot the trap"}
              </p>
            </div>
            <span className="pz-reward-chip arcade-reward">+10 XP</span>
          </div>
          <div className="pz-boss__meta">
            <div className="pz-quest">
              <span className="pz-quest__label">
                Daily quest
                <QuestPips progress={questProgress} target={questTarget} />
              </span>
              <span className="pz-quest__value">
                {questProgress}/{questTarget} fixed
              </span>
            </div>
            {sessionStreak > 1 ? (
              <span className="pz-combo arcade-combo">🔥 COMBO ×{sessionStreak}</span>
            ) : (
              <span className="pz-combo pz-combo--idle">Combo ready</span>
            )}
          </div>
        </div>

        <div className={`puzzle-action-card pz-action-card ${boardState ? `is-${boardState}` : ""}`}>
          <div className="puzzle-feedback-slot pz-feedback" aria-live="polite">
            {!punishStage && !result ? (
              <p className="rail-note puzzle-feedback-slot__hint pz-feedback__hint">
                <span className="pz-feedback__icon" aria-hidden="true">♟</span>
                <span>Position shown after the played move. Judge the move, then answer.</span>
              </p>
            ) : null}

            {result && !punishStage ? (
              <p className={`feedback is-${result.correct ? "good" : "bad"} pz-feedback__msg`} role="status">
                {result.text}
              </p>
            ) : null}

            {result && !punishStage && item?.kind === "blunder" ? (
              <p className="rail-note puzzle-why pz-why">
                <span className="puzzle-why__label pz-why__label">Why:</span>{" "}
                {explainReason(item?.reason, { classification: item?.classification, san: item?.playedSan })}
              </p>
            ) : null}

            {punishLoading ? <p className="rail-note pz-feedback__loading" role="status">Finding punish line…</p> : null}
            {punishFeedback ? (
              <p className={`feedback is-${punishFeedback.kind} pz-feedback__msg`} role="status">
                {punishFeedback.text}
              </p>
            ) : null}
            {notice ? <p className="feedback is-bad pz-feedback__msg" role="status">{notice}</p> : null}
          </div>

          <div className="puzzle-primary-action pz-actions">
            {!answer ? (
              <>
                <button type="button" className="plaque puzzle-primary-btn pz-btn pz-btn--danger pz-choice" onClick={() => handleAnswer("blunder")}>
                  <span className="pz-choice__icon" aria-hidden="true">💥</span>
                  Blunder
                </button>
                <button type="button" className="plaque puzzle-secondary-btn pz-btn pz-btn--safe pz-choice" onClick={() => handleAnswer("safe")}>
                  <span className="pz-choice__icon" aria-hidden="true">🛡️</span>
                  Safe
                </button>
              </>
            ) : null}

            {canOfferPunish ? (
              <>
                <button type="button" className="plaque plaque--sun puzzle-primary-btn pz-btn pz-btn--primary" onClick={startPunish}>
                  Find the punish
                </button>
                <button type="button" className="plaque plaque--line puzzle-secondary-btn pz-btn pz-btn--ghost" onClick={goNext}>
                  Next
                </button>
              </>
            ) : null}

            {punishStage && !punishSolved ? (
              <button type="button" className="plaque plaque--line puzzle-primary-btn pz-btn pz-btn--ghost" onClick={goNext}>
                Skip
              </button>
            ) : null}

            {showNext && !canOfferPunish ? (
              <button type="button" className="plaque plaque--sun puzzle-primary-btn pz-btn pz-btn--primary" onClick={goNext}>
                {safeIndex === items.length - 1 ? "Start over" : "Next"}
              </button>
            ) : null}
          </div>
        </div>

        <details className="puzzle-details pz-details">
          <summary className="puzzle-details__summary pz-details__summary">Details</summary>
          <div className="rail-specs puzzle-details__specs pz-details__specs">
            <div className="spec">
              <span className="spec__k">Played move</span>
              <span className="spec__lead" aria-hidden="true" />
              <span className="spec__v">{item?.playedSan || "—"}</span>
            </div>
            <div className="spec">
              <span className="spec__k">Verdict</span>
              <span className="spec__lead" aria-hidden="true" />
              <span className="verdict" style={{ "--verdict": verdictColor }}>
                {answer ? <MoveBadge classification={item?.classification} size="sm" showLabel /> : "hidden"}
              </span>
            </div>
            <div className="spec">
              <span className="spec__k">Answer</span>
              <span className="spec__lead" aria-hidden="true" />
              <span className="spec__v">{answer ? (answer === "blunder" ? "Blunder" : "Safe") : "—"}</span>
            </div>
            <div className="spec">
              <span className="spec__k">Best move</span>
              <span className="spec__lead" aria-hidden="true" />
              <span className="spec__v">{answer && item?.kind === "blunder" ? (item?.bestSan ?? "—") : "—"}</span>
            </div>
          </div>
        </details>
      </aside>
    </div>
  );
}
