# Chess.com-Parity Grading & Review Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move ChessLab's analysis from win%-only heuristics toward Chess.com/ChessGrader-style expected-points grading, while keeping Stockfish local and the existing UI flows working.

**Architecture:** Keep pure analysis in `src/services/analyzer.js` + `src/services/metrics.js`; add a small `grading.js` (expected-points, classification, accuracy) and `reviewModel.js` (per-move reason payload). GameReview consumes enriched move records; storage remains backward-compatible (new fields additive).

**Tech Stack:** React 19, Vite 8, chess.js 1.4, Stockfish 19 lite single WASM worker, Vitest.

**Spec:** research synthesis from ChessGrader methodology/pages (2026-12-30) + this plan. Primary evidence: https://chessgrader.com/methodology, https://chessgrader.com/blog/chess-move-classifications, https://chessgrader.com/blog/good-chess-accuracy, minified bundle `cg_3sl7-w-fg3o_5.js` (`engineNodes:100000`, `moveAccuracy = max(0,min(100,100-7.2*loss^1.75))`, `classifyMove` args include `expectedLoss,rating,pvGapWin,mateBefore/After,seeValue,isRecapture,verified,missedTactic`).

## Global Constraints

- Stockfish stays local in browser worker; no server analysis, no account, no uploads.
- Existing public flows must keep working: Chess.com fetch, PGN paste/upload, sample game, review nav/retry/explore, puzzles SRS/Spot Blunder, Play auto-review, Lab.
- Additive data only: old archived analyses without new fields must render without crashing.
- No claim of exact Chess.com/CAPS2 parity. Label heuristics must be documented as approximation.
- Node budgets remain explicit: first pass 100000 nodes, verify 600000 nodes MultiPV 2 (already supported by engine client).
- Tests/build must pass: `npm test` and `npm run build`.

## Review Focus

- Already-decided position: 100-400cp "technical" loss must not become Blunder when result was already overwhelming (expected-points flattening + backstop cap).
- Missed mate: skipping mate-in-1 is Miss even if another forced mate remains; losing forced mate while still winning is Miss, not Blunder.
- Forced/book moves: forced scores 100 accuracy and never harms grade; book only contiguous opening prefix (cap move 8) and low-loss.
- Equal-best move: different UCI but same/equal outcome (top-line tie within 10cp non-mating, or same mate distance) must not be graded as inaccuracy/mistake.
- Old saved records: missing `classificationLoss`/`reason`/rating fields must not break metrics, review, puzzles, or archive.

---

## File Map

| File | Responsibility |
|---|---|
| `src/services/grading.js` | Expected-points model, EP loss, classification rules, accuracy formula |
| `src/services/grading.test.js` | Unit tests for EP/accuracy/classification/mate safeguards |
| `src/services/analyzer.js` | Build move records; call grading; expose reason/EP/verification fields |
| `src/services/analyzer.test.js` | Update/add cases for new fields and classification reasons |
| `src/services/metrics.js` | Use new accuracy formula (`7.2*loss^1.75`) with fallback for old records |
| `src/services/metrics.test.js` | Accuracy/ACPL/forced-book behavior |
| `src/services/reviewModel.js` | Map move+reason to plain-English explanation/key-moment labels |
| `src/services/reviewModel.test.js` | Explanation/reason mapping tests |
| `src/components/GameReview.jsx` | Rating input (optional), show reason/explanation, key moments, EP/loss details |
| `src/components/MoveBadge.jsx` / `src/boardTheme.js` | Keep labels; add reason tooltips if needed |
| `docs/testing.md` | Add grading benchmark/smoke checks |

## Tasks

### Task 1: Add grading model (EP + accuracy)

**Files:** create `src/services/grading.js`, `src/services/grading.test.js`; modify `src/services/metrics.js`.

- [ ] Write failing tests for `winPercent(cp)`, `expectedPoints(cp,rating)`, `expectedPointsLoss(beforeCp, afterCp, moverRating)`, and `accuracyScore(loss)` = `max(0,min(100,100-7.2*loss^1.75))`.
- [ ] Run `npm test -- src/services/grading.test.js` (expect fail).
- [ ] Implement minimal pure functions. Rating default 1500 when unknown. Clamp evals to +-1500 for EP curve; keep mate sentinels explicit.
- [ ] Run grading tests (pass).

**Interfaces:**
- `export function winPercent(cp): number` (0..100, white win%)
- `export function expectedPoints(cp, rating=1500): number` (0..100 mover-perspective expected points)
- `export function expectedPointsLoss(evalBeforeCp, evalAfterCp, isWhite, rating=1500): number`
- `export function accuracyFromLoss(loss): number`
- `export function moveAccuracyPercent({ playedBest, evalBeforeForMover, evalAfterForMover, mateBefore, mateAfter, expectedLoss }): number` (Book/Forced handled by caller)

### Task 2: Classification with Chess.com-style reasons

**Files:** modify `src/services/grading.js`, `src/services/grading.test.js`.

- [ ] Write failing tests for ordinary bands (0/2/5/10/20 EP): Best/Excellent/Good/Inaccuracy/Mistake/Blunder.
- [ ] Write failing tests for safeguards: mate-in-1 missed => Miss; lost forced mate but still winning => Miss; defender already mated not charged; forced move => Forced; book move low-loss => Book.
- [ ] Write failing tests for Best equivalence: same mate distance => Best; ties 2nd line within 10cp in non-mating position => Best.
- [ ] Write failing tests for Brilliant/Great gates: Brilliant only when best/equivalent-best + sacrifice + not already totally winning + verified; Great only good move (pv gap >=18 win%) or precise punish.
- [ ] Implement `classifyMove(input)` returning `{ grade, reason, expectedLoss, accuracyLoss }`.
- [ ] Run tests.

**Input (minimum):** `playedBest, isBestEquivalent, winBefore, winAfter, cpBefore, cpAfter, cpLoss, expectedLoss, rating, plyIndex, seeValue/sacrifice, legalMoves, isBook, isForced, isRecapture, verified, pvGapWin, secondEvalCp, mateBefore, mateAfter, opponentPrevDrop, moverWinTwoPliesAgo, missedTactic`.

### Task 3: Wire analyzer to grading model

**Files:** modify `src/services/analyzer.js`, `src/services/analyzer.test.js`.

- [ ] Add move record fields: `reason`, `expectedLoss`, `classificationLoss`, `accuracy`, `pvGapWin`, `playedBest`, `isBestEquivalent`, `verified` (bool), `engineNodes`, `mateBefore/After` kept.
- [ ] Compute `isBestEquivalent`: exact UCI best OR same mate distance OR (non-mating and abs(evalAfter - secondEvalAsPlayedProxy) <= 10cp; when unavailable use <=0.5 win% fallback).
- [ ] Compute `pvGapWin` from top line vs second line (mover perspective).
- [ ] Pass EP loss + reason into classification. Exclude forced from loss/accuracy; Book/Forced accuracy 100.
- [ ] Keep verified pass authoritative for Brilliant/Great (downgrade if not verified/sound).
- [ ] Update tests for new fields and reason codes. Run analyzer tests.

### Task 4: Metrics uses new accuracy, keeps compatibility

**Files:** modify `src/services/metrics.js`, `src/services/metrics.test.js`.

- [ ] For each counted move: use `move.accuracy` when numeric; else compute from `move.expectedLoss`/`classificationLoss`; fallback to old win% loss for legacy records.
- [ ] Exclude Forced from accuracy/ACPL. Do not exclude Book (score 100 by move accuracy).
- [ ] Keep `moveAccuracy(winRateLoss)` as legacy helper (or rename internal) but document.
- [ ] Add tests: forced excluded, book scores 100, legacy record fallback works.
- [ ] Run tests.

### Task 5: Review UI shows reason + key moments

**Files:** modify `src/components/GameReview.jsx`, add `src/services/reviewModel.js` + test.

- [ ] Add `reviewModel.js`: `explainReason(reason, move)` returns short plain-English sentence; `keyMoments(analysis)` returns best/brilliant/missed/worst indices.
- [ ] Show reason/explanation in move card (uses existing motif area; no layout break).
- [ ] Show key-moment chips row (Best/Brilliant, Miss/Blunder, Worst). Click jumps.
- [ ] Show EP loss / accuracy detail in move card small spec row when available.
- [ ] Keep old records working (missing reason -> fallback to classification note).
- [ ] Run tests/build.

### Task 6: Rating input + calibrated estimate

**Files:** modify `src/components/GameReview.jsx`, `src/services/metrics.js`, tests.

- [ ] Add optional player rating inputs (white/black) in load panel; pass to analyzer/metrics.
- [ ] Estimate: when rating known, anchor = playerRating + clamp(adjEP+adjCPL, -600, 600), min 10 counted moves; else current heuristic.
- [ ] Display "Est. game rating (anchored)" vs "rough estimate" label.
- [ ] Run tests/build.

### Task 7: Benchmark harness (honest calibration)

**Files:** create `scripts/benchmark-grading.mjs`, `docs/benchmarks/README.md`.

- [ ] Script reads local PGN fixtures + expected labels/accuracy JSON (not committed private data required).
- [ ] Outputs per-move agreement %, accuracy MAE, confusion pairs.
- [ ] Add README with how to run and caveat (no Chess.com private model claim).
- [ ] Run `node --check scripts/benchmark-grading.mjs`.

## Verification (after each task / final)

- [ ] `npm test`
- [ ] `npm run build`
- [ ] CDP smoke: analyze sample, verify mistake/miss/blunder labels shown, forced/book not penalized, old archive record loads, puzzles still work.

## Notes / Non-goals now

- No server Stockfish, no cloud eval DB, no opening explorer API.
- No exact Chess.com label parity promise.
- No full coach/training backend; keep local SRS.
