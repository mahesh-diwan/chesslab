# ChessLab First Ten Features + Scorebook UI — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the ten approved training features and the original Scorebook visual direction on top of ChessLab's local Stockfish 19 engine.

**Architecture:** Pure service modules under `src/services/` own scheduling, storage, archive, openings, metrics, motifs, drills, weakness reports, lab FEN helpers, and analysis. A queued engine client wraps the existing Stockfish worker. React components consume those services and IndexedDB storage; no backend is added.

**Tech Stack:** Vite 8, React 19, chess.js 1.4, react-chessboard 5, Stockfish 19 lite-single worker, Vitest + fake-indexeddb for pure/storage tests.

**Spec:** `docs/superpowers/specs/2026-12-25-first-ten-features-design.md`

## Global Constraints

- No backend, accounts, cloud sync, or remote engine. Stockfish 19 lite-single stays local and genuine.
- Project is not a git repository. Do NOT run `git init` or `git commit`; every task ends with a test/build checkpoint instead.
- All new runtime code must work from `npm run build` and the built `dist/` served by preview.
- No copied assets, CSS, SVG paths, copy, or brand marks from ryoku.dev or omp.sh. All rail icons are original ChessLab SVGs.
- New fonts must be self-hosted open-source assets with their license file included.
- All visible UI copy is original, plain English, in ChessLab's warm editorial voice.
- Preserve existing flows: Sample game, Chess.com fetch, PGN paste/upload, retry, keyboard shortcuts, Play Engine auto-review.
- Every task: run its listed tests and `npm run build` before marking complete.

## Review Focus (failure modes to pin)

1. Re-analysis changes a move's grade: existing card must keep SRS fields, set `active: false` when no longer Mistake/Miss/Blunder, not delete.
2. Today new-card cap: exactly 8 per local day; `Practice ahead` bypasses cap and due date but still updates SRS; daily counter does not increment from Practice ahead.
3. Archive ordering: `playedAt` from PGN Date, fallback `createdAt`; re-analysis must not reorder.
4. Verified mode: mandatory candidates (`mateBefore !== mateAfter` or `mateInOne`) verified beyond 20 cap; Brilliant/Great downgrade unless verified.
5. Storage failure: app stays usable in-memory with a gentle notice; no crash.

## File Map

| Path | Responsibility |
|---|---|
| `src/services/storage.js` | IndexedDB stores `games`, `mistakes`, `settings`, `training`; memory fallback; defaults merge |
| `src/services/srs.js` | Intervals, scheduling, card extraction/merge, Today queue, Practice ahead |
| `src/services/archive.js` | PGN normalise/hash/id, archive record build, date parse, sorting |
| `src/services/openings.js` | Named line table, detection, per-opening summary, first miss lookup |
| `src/services/metrics.js` | Accuracy, ACPL, material-based phases, game metrics, rating estimate |
| `src/services/motifs.js` | Motif detection and copy templates |
| `src/services/blunderDrills.js` | Spot-the-Blunder queue, answer evaluation, punish target |
| `src/services/weakness.js` | 30-game weakness axes and findings |
| `src/services/lab.js` | FEN editor helpers, share hash, move application |
| `src/services/analyzer.js` | Search wrapper accepting engine client, quick/deep/verified, candidate verification |
| `src/engine/stockfish.js` | `createEngineClient()` serial queue, abort, `go depth`/`go nodes` |
| `src/services/test-utils.js` | Shared test fixtures (sample analysis, fake now) |
| `src/components/GameReview.jsx` | Archive, settings, progress buttons, metrics, opening, motif notes, verified label, auto save |
| `src/components/ReviewSettings.jsx` | Settings drawer |
| `src/components/ProgressDrawer.jsx` | Weakness + openings drawer |
| `src/components/ChessPuzzel.jsx` | Mode switch, persistent deck, Spot the Blunder, punish |
| `src/components/PlayEngine.jsx` | Use engine client; pass `meta.you`; preserve auto-review |
| `src/components/Lab.jsx` | Analyse + Edit modes |
| `src/components/AppRail.jsx` / icons | Original rail/dock icons |
| `src/App.jsx` | Scorebook shell, 4 tabs, engine client prop |
| `src/boardTheme.js`, `src/index.css`, `src/App.css` | Scorebook tokens/styles |

## Test Setup

Vitest runs in Node by default. Pure service tests use Node; `storage.test.js` imports `fake-indexeddb/auto`. Add `test` config to `vite.config.js` using `environment: "node"`. Tests that need `structuredClone` etc. are fine in Node 20+.

---

## Phase 1 — Tooling and Pure Services

### Task 1: Add test tooling

**Files:**
- Modify: `package.json`
- Create: `vite.config.js` (if missing; check first)

- [ ] Install dev deps: `npm install -D vitest fake-indexeddb`
- [ ] Set `"test": "vitest run"` in `package.json` scripts.
- [ ] Create/update `vite.config.js`:
  ```js
  import { defineConfig } from "vite";
  import react from "@vitejs/plugin-react";

  export default defineConfig({
    plugins: [react()],
    test: { environment: "node" },
  });
  ```
  (If existing config already has plugins, add only `test`.)
- [ ] Create `src/services/test-utils.js` with a `makeAnalysis(n)` helper and small fixtures used across tests.
- [ ] Run `npm test` — expect "No test files found" exit; add a trivial `src/services/smoke.test.js` asserting `true` so test script is proven, then delete it after later real tests exist? Keep minimal real tests from Task 2 onward; `vitest` exits 1 with no tests, so add `passWithNoTests`? No: add real tests in Task 2 immediately; this task check is `npx vitest --version` and `npm run build`.
- [ ] Checkpoint: `npm run build` passes.

### Task 2: Storage service

**Files:**
- Create: `src/services/storage.js`
- Test: `src/services/storage.test.js`

**Interfaces (exact exports):**
```js
export const STORES = ["games", "mistakes", "settings", "training"];
export function isStorageAvailable(): boolean
export async function loadArchive(): Promise<GameRecord[]>        // playedAt desc, createdAt desc
export async function getArchivedGame(id): Promise<GameRecord|null>
export async function saveArchivedGame(record): Promise<GameRecord> // upsert by id
export async function deleteArchivedGame(id): Promise<void>
export async function clearArchive(): Promise<void>                 // test helper
export async function loadAllMistakes(): Promise<MistakeCard[]>
export async function upsertMistakes(cards): Promise<MistakeCard[]>
export async function recordMistakeReview(id, result, at): Promise<MistakeCard|null>
export async function deleteMistake(id): Promise<void>
export async function loadSettings(key): Promise<object>            // merged over defaults
export async function saveSettings(key, patch): Promise<object>
export async function loadTrainingStat(key): Promise<object|null>
export async function saveTrainingStat(key, patch): Promise<object>
export async function recordBlunderDrill(correct: boolean): Promise<{attempted:number, correct:number}>
```
- [ ] Defaults: `DEFAULT_REVIEW_SETTINGS = { showBestArrow: true, showClassOnBoard: true, keySide: "both", autoplayDelayMs: 850, flipDefault: false, showMotifNotes: true }`; settings key `"review"` merges over defaults. `"dashboard"` defaults `{ side: "w" }`.
- [ ] DB `chesslab` v1; `games` keyPath `id`; `mistakes` keyPath `id`; `settings` keyPath `key` (value `{key, ...data}`); `training` keyPath `key`.
- [ ] Memory fallback: when `typeof indexedDB === "undefined"` or open fails, use Maps so app/tests still work. `isStorageAvailable()` reflects real IDB. Storage errors from operations reject with a friendly `Error` the UI can catch.
- [ ] Tests (`fake-indexeddb/auto`): save two games with different `playedAt`, `loadArchive()` order; upsert same id updates; delete removes; settings merge retains unspecified defaults; training `recordBlunderDrill(true)` → `{attempted:1, correct:1}` then `false` → `{attempted:2, correct:1}`; mistake upsert preserves existing SRS fields (merge by id with existing-first spread) — storage upsert must merge `{ ...existing, ...incoming }` only for non-SRS? No: `upsertMistakes` is a dumb upsert; SRS preservation logic lives in `srs.js` `mergeMistakeCards`, which reads existing cards and passes merged cards. Keep storage simple: incoming replaces existing by id.
- [ ] Checkpoint: `npm test -- storage`, `npm run build`.

### Task 3: SRS service

**Files:**
- Create: `src/services/srs.js`
- Test: `src/services/srs.test.js`

**Interfaces:**
```js
export const INTERVALS_DAYS = [1, 3, 7, 16, 35];
export const DAY_MS = 86400000;
export const NEW_CARDS_PER_DAY = 8;
export function extractMistakeCards(gameRecord, now = Date.now()): MistakeCard[]
export function mergeMistakeCards(existingCards, extractedCards): MistakeCard[]
export function scheduleReview(card, result, at = Date.now()): MistakeCard
// result: "solved" (first-try) | "missed"
export function selectTodayDeck(cards, newUsedToday, now = Date.now()):
  { reviews: MistakeCard[], fresh: MistakeCard[], remainingNew: number }
export function selectAllActive(cards): MistakeCard[]
export function nextDue(cards): number | null
export function localDayKey(now = Date.now()): string   // YYYY-MM-DD local
```
- [ ] `extractMistakeCards`: from `gameRecord.analysis`, include entries with classification in `Mistake|Miss|Blunder`, valid `bestMove` (not null/empty/`(none)`), and `bestMove.slice(0,4) !== from+to`. `id = `${gameRecord.id}:${ply}`` where `ply = index` (0-based analysis index; document that this equals array index). Card fields per spec including `active: true`, `playedSan: san`, `playedFrom/To`, `color`, `moveNumber`, `opening: gameRecord.opening ?? ""`, `fen: fenBefore`, `bestSan` computed via chess.js `uciToSan(fenBefore, bestMove)` fallback null, SRS init `createdAt: now, dueAt: now, intervalIndex: 0, streak: 0, lapses: 0, lastResult: null, lastReviewedAt: null, attempts: 0`.
- [ ] `mergeMistakeCards(existing, extracted)`: build map by id. For each extracted: if existing, preserve `createdAt, dueAt, intervalIndex, streak, lapses, lastResult, lastReviewedAt, attempts` and set updated move fields + `active: true`; new cards as-is. For existing not in extracted: keep with `active: false` (do not touch SRS). Return array.
- [ ] `scheduleReview(card, result, at)`:
  - solved: next index = `Math.min(card.intervalIndex, INTERVALS_DAYS.length - 1)`, `dueAt = at + INTERVALS_DAYS[nextIndex]*DAY_MS`, `intervalIndex = Math.min(card.intervalIndex + 1, INTERVALS_DAYS.length - 1)`, `streak = card.streak + 1`, `lastResult = "solved"`, `lastReviewedAt = at`, `attempts = card.attempts + 1`.
  - missed: `dueAt = at + DAY_MS`, `intervalIndex = 0`, `streak = 0`, `lapses = card.lapses + 1`, `lastResult = "missed"`, `lastReviewedAt = at`, `attempts = card.attempts + 1`.
  - Return new object; never mutate input.
- [ ] `selectTodayDeck(cards, newUsedToday, now)`: active only. `reviews`: `dueAt <= now` and (`attempts > 0` OR `intervalIndex > 0` OR `lastReviewedAt != null`) sorted `dueAt asc, id asc` (these are previously-seen cards, even if never reviewed? A new card has attempts 0 and lastReviewedAt null → fresh). `fresh`: `attempts === 0 && lastReviewedAt == null`, sorted `createdAt asc, id asc`, slice to `max(0, NEW_CARDS_PER_DAY - newUsedToday)`. Return `remainingNew`.
  - Note: a missed new card has attempts 1 and dueAt tomorrow, so it's not due today; correct.
- [ ] `selectAllActive(cards)`: active only, sorted `dueAt asc, createdAt asc`.
- [ ] `nextDue(cards)`: min `dueAt` among active with `attempts > 0 || lastReviewedAt != null` that are in future, else null.
- [ ] Tests: schedule sequence solved five times → intervals 1,3,7,16,35 then stays 35; missed resets due +1d and index 0; merge preserves SRS & deactivates/reactivates; extract filters; Today picks due reviews before fresh, caps fresh at remaining, Practice all returns active.
- [ ] Checkpoint: `npm test -- srs`, `npm run build`.

### Task 4: Archive + openings services

**Files:**
- Create: `src/services/archive.js`, `src/services/openings.js`
- Test: `src/services/archive.test.js`, `src/services/openings.test.js`

**Interfaces (archive.js):**
```js
export function normalisePgn(pgn: string): string   // trim, CRLF→LF, collapse 3+ newlines, ensure single trailing newline
export function hashString(str: string): string     // FNV-1a 32-bit hex, deterministic
export function gameIdForPgn(pgn: string): string   // "g-" + hash(normalisePgn(pgn))
export function parsePgnDate(dateStr): number|null  // "YYYY.MM.DD" → UTC? local? use new Date(y, m-1, d).getTime() local noon to avoid TZ issues; null if invalid
export function buildArchiveRecord({ pgn, meta, analysis, mode, lastRun, opening, now = Date.now(), existing = null })
export function sortArchive(records): GameRecord[]  // playedAt desc, createdAt desc, id asc
```
- [ ] `buildArchiveRecord`: meta includes `{white, black, result, date, time, you}` (keep any extra fields); `playedAt = parsePgnDate(meta.date) ?? existing?.playedAt ?? now`; `createdAt = existing?.createdAt ?? now`; `updatedAt = now`; `id = existing?.id ?? gameIdForPgn(pgn)`; `opening` passed in or `detectOpening(sans)` if omitted.
- [ ] parsePgnDate uses regex `^(\d{4})\.(\d{2})\.(\d{2})` and `new Date(y, m-1, d, 12).getTime()`, invalid (month/day out of range, year < 1000) → null.
- [ ] `openings.js`:
  ```js
  export const OPENING_BOOK = [ { name, line: "SAN SAN ...".split(" ") }, ... ] // 18 named lines from analyzer's OPENING_LINES, labelled per spec
  export function detectOpening(sans): string
  export function summariseOpenings(games, focusSide = "w"): Array<{name,count,avgAccuracy,mistakes,latestPlayedAt,games,firstMiss:{gameId, ply}|null}>
  ```
- [ ] Move `OPENING_LINES` ownership out of analyzer (export from `openings.js`; analyzer imports for `isBookMove` to keep Book logic identical). Detection: line name if first `min(6, line.length)` plies match; pick longest matching prefix; else fallback on first SAN: e4→"King's Pawn Opening", d4→"Queen's Pawn Opening", c4→"English Opening", Nf3→"Réti Opening", g3→"King's Indian Attack", b3→"Nimzo-Larsen Attack", f4→"Bird Opening", Nc3→"Dunst Opening", else "Uncommon Opening"; empty → "Unknown Opening".
- [ ] `summariseOpenings`: uses `games` sorted, filters focusSide games? Each game contributes to its opening; `avgAccuracy` from `metrics.computeGameMetrics(game).bySide[focusSide].accuracy` (null-safe mean of non-null); `mistakes` count classification Mistake/Miss/Blunder for that side; `latestPlayedAt`; `firstMiss` = first bad ply for focus side (`analysis.findIndex` color matches and classification bad) or null. Sort by count desc, name asc. Games with `focusSide` having 0 moves still listed with null accuracy? Exclude games with 0 moves by that side from avg, keep counts.
- [ ] Tests: normalize/hash stable across CRLF, date parse valid/invalid, build record preserves createdAt and updates updatedAt; opening named prefix at 6 plies, fallback, summary grouping + first miss + avg accuracy; ordering by playedAt fallback createdAt.
- [ ] Checkpoint: tests + build.

### Task 5: Metrics service

**Files:**
- Create: `src/services/metrics.js`
- Test: `src/services/metrics.test.js`

**Interfaces:**
```js
export function clamp(x, min, max): number
export function roundTo10(x): number
export function moveAccuracy(loss): number    // clamp result 0..100: clamp(103.1668 * exp(-0.04354 * loss) - 3.1669, 0, 100)
export function estimateRating(accuracy, acpl): number|null
export function materialPoints(fen): number   // non-king non-pawn material for both sides; p=1,n=3,b=3,r=5,q=9
export function classifyPhase(analysis, plyIndex): "opening"|"middlegame"|"endgame"
export function computeGameMetrics(analysis): { bySide: { w: SideMetrics, b: SideMetrics } }
```
SideMetrics: `{ moves, accuracy, acpl, phases: { opening, middlegame, endgame } /* each { moves, accuracy, acpl } */, estRating }`.
- [ ] Evaluation handling: `evalBefore/evalAfter` are White-perspective cp with mate clamped ±100000 (existing analyzer). For loss computation, clamp eval to ±1000 cp; mover eval = `side === "w" ? eval : -eval`; loss = `max(0, moverBeforeCp - moverAfterCp)`.
- [ ] accuracy per move uses `winRateLoss` when present (`move.winRateLoss`) — wait, spec formula uses accuracy from win-rate loss. Existing analyzer stores `winRateLoss` for every move. Use `moveAccuracy(move.winRateLoss)` for each move, side average. Fallback if `winRateLoss` missing: compute from cpToWinRate(clamped eval) difference. Keep `cpToWinRate` imported from analyzer? Avoid circular import (analyzer may import metrics). Put `cpToWinRate`/`classifyMove` in metrics? Better: create no cycle: `metrics.js` defines `cpToWinRate` and `classifyMove`; `analyzer.js` imports/re-exports them to keep existing exports. Then tests for existing imports still pass. Document in plan.
- [ ] ACPL: mean of per-move positive cp loss capped at 1000cp before subtraction; mate evals clamped ±1000.
- [ ] Phases: `opening` = plies 0..19 (move indices 0-19, i.e. first 20 plies); `endgame` = from first ply index `i` where `materialPoints(analysis[i].fenBefore) <= 13` AND `i >= 20`? Spec says material-based phase set, opening plies 1–20, endgame from first position where total non-king non-pawn material ≤ 13, middlegame = remaining. If material drops ≤13 within opening, opening still takes precedence? Define: phase for ply index i: if i < 20 → opening; else if materialPoints(fenBefore) <= 13 → endgame; else middlegame. Document this precedence in code. `classifyPhase` exported for tests and motifs? Only metrics uses.
- [ ] `estimateRating(accuracy, acpl)`: null if accuracy==null or acpl==null; `roundTo10(clamp(400 + 18*accuracy - 7*acpl, 300, 2800))`. Side-specific estimate requires `moves >= 6`; else null.
- [ ] Round display values to 1 decimal in UI, keep full numbers in service.
- [ ] Tests: accuracy at loss 0 = 100 (clamped), known loss ~ e.g. loss 10; ACPL ignores negative/improving moves, caps 1000, clamps mate; phases with crafted FENs/material and opening precedence; est rating formula + null under 6 moves.
- [ ] Checkpoint: tests + build.

### Task 6: Motifs service

**Files:**
- Create: `src/services/motifs.js`
- Test: `src/services/motifs.test.js`

**Interfaces:**
```js
export function detectMoveMotifs(fenBefore, uciMove, { fenAfter, classification, mateInOne, onlyMoveGap, legalCount } = {}): string[]
export function describeMoveMotifs({ entry, index, analysis }): { chips: string[], sentence: string }
```
Motif keys: `checkmate`, `fork`, `pin`, `hangingPiece`, `wonMaterial`, `promotion`, `onlyMove`, `missedMate`.
- [ ] `detectMoveMotifs` applies UCI move to `fenBefore` with chess.js, computes `fenAfter`, then:
  - `checkmate` if resulting position `isCheckmate()`.
  - `promotion` if move.promotion.
  - `fork` if moved piece's attacks (from `to`) include ≥2 enemy pieces of value ≥3, OR attacks enemy king + another piece of value ≥3. Exclude pawns value 1. Use `chess.attackers(to, enemyColor)`? Simpler: build list of enemy squares attacked by the moved piece: iterate enemy pieces, test whether moved piece attacks their square using chess.js `chess.attackers(square, movedColor)` includes `to` (works for sliders/knights/pawns/king; verify pawn direction). Require ≥2 qualifying pieces or (check && ≥1 qualifying).
  - `pin` if moved piece creates line pin: for each enemy piece of value ≥3 except king, remove it temporarily? Heuristic: enemy piece is pinned if it lies between moved piece (slider bishop/rook/queen) and its own king/queen along a line and moving it would expose king/queen. Implement with chess.js: clone position, remove enemy piece, check if enemy king is in check from `to` along slider ray (or find king/queen behind). Keep inside try/catch; test with a crafted position.
  - `hangingPiece` if after move, opponent has a capture of the moved piece (or any own piece value≥3) where attacker value < victim value OR no defender of victim (attackers exist, defenders absent); focus on moved piece per spec.
  - `wonMaterial`: if move.captured and (value(captured) - value(move.piece)) >= 0? Spec: capture with positive net material gain or punishes an undefended piece. Define: capture with captured value > attacker value (winning exchange) OR target undefended (attackers exist with no defenders for opponent's piece and captured value >= attacker value); use `PIECE_VALUE` p1 n3 b3 r5 q9 k0. Avoid marking every equal pawn trade as wonMaterial: require captured value > moved piece value, or captured square undefended and captured value ≥ 3. Document heuristic.
  - `onlyMove` if `onlyMoveGap >= 8` or (`legalCount === 1` and classification === "Forced")? Spec says based on existing onlyMoveGap/legal count. Use `onlyMoveGap >= 8`.
  - `missedMate` handled in `describeMoveMotifs`: if entry.mateInOne and entry.san !== entry.mateInOne and classification is Mistake/Blunder/Miss → `missedMate`; chips include `missedMate`, and skip `onlyMove` duplicates maybe.
- [ ] `describeMoveMotifs`: if bad (`classification` in Mistake/Miss/Blunder/Inaccuracy?) and `bestMove` differs from played: evaluate best move's motifs and produce sentence:
  - missedMate: `Best was ${mateSan ?? bestSan}: mate in one.`
  - checkmate: `Best was ${bestSan}: checkmate.`
  - fork: `Best was ${bestSan}: forks ${forkTargets}.` (targets = "queen and rook" from best move detection; helper returns target piece names)
  - promotion: `Best was ${bestSan}: promotes.`
  - else `Best was ${bestSan}.`
  - chips ≤2 from best move motifs + missedMate.
  - If played is good/best: evaluate played move; sentence e.g. `${playedSan}: forks queen and rook.` or `Quiet improvement.` when no motif chips. (For best with checkmate: `${san}: checkmate.`)
  - If bad entry lacks bestMove: chips [] sentence "The engine preferred another move." Or `Quiet improvement.`? Keep one short sentence: `A better move was available.`
- [ ] Tests with crafted FENs: mate in one missed (`Qxf7#`), fork knight, promotion, checkmate played, hanging piece after blunder, pin, onlyMove flag, chips max 2.
- [ ] Checkpoint: tests + build.

### Task 7: Blunder drills service

**Files:**
- Create: `src/services/blunderDrills.js`
- Test: `src/services/blunderDrills.test.js`

**Interfaces:**
```js
export const BLUNDER_CLASSES = ["Mistake", "Miss", "Blunder"];
export const SAFE_CLASSES = ["Best", "Excellent", "Good", "Great", "Brilliant", "Book"];
export function buildBlunderDrills(games, { limit = 20, seed = "chesslab" } = {}): DrillItem[]
export function evaluateBlunderAnswer(item, answer): { correct: boolean, text: string }
export function getPunishTarget(item, nextEntry): { bestMove: string, bestSan: string } | null
```
DrillItem: `{ id: `${gameId}:${ply}`, kind: "safe"|"blunder", gameId, ply, fen, playedSan, playedFrom, playedTo, color, classification, fenAfter, bestMove, bestSan, nextEntry }` (nextEntry = analysis[ply+1] when its `fenBefore === fenAfter`).
- [ ] Exclude classification `Inaccuracy`, `Forced`. Include analyzed entries from all games sorted by game order, dedupe by `id`, deterministic shuffle using seeded PRNG (mulberry32 over hashString(seed)), up to `limit` items; ensure mixed queue (shuffle naturally mixes; if all one kind, still return them).
- [ ] `evaluateBlunderAnswer(item, answer)` where answer is `"safe"` | `"blunder"`: correct if `(answer === "safe") === (item.kind === "safe")`. Text:
  - correct & safe: `Correct. ${classification} — this move held up.`
  - correct & blunder: `Blunder. ${bestSan ?? "Another move"} was the move.`
  - wrong & safe (called safe move blunder): `It was safe — ${classification}. Calling a good move a blunder counts as a mistake too.`
  - wrong & blunder (called blunder safe): `It was a ${classification}. ${bestSan ? `${bestSan} was the move.` : "There was a better move."}`
- [ ] `getPunishTarget(item, nextEntry)`: valid only when `item.kind === "blunder"`, `nextEntry?.bestMove` valid (not `(none)`), and `nextEntry.fenBefore === item.fenAfter`; return `{ bestMove, bestSan }` computed via chess.js from `fenAfter`; else null. Caller falls back to engine search when null.
- [ ] Tests: filters Inaccuracy/Forced; safe vs blunder classification; deterministic same seed & limit; dedupe; answer text/correctness; punish target valid/mismatch/null.
- [ ] Checkpoint: tests + build.

### Task 8: Weakness report service

**Files:**
- Create: `src/services/weakness.js`
- Test: `src/services/weakness.test.js`

**Interfaces:**
```js
export function computeWeaknessReport(games, focusSide = "w"): {
  games: number,
  side: "w"|"b",
  axes: { tactics: number|null, opening: number|null, endgame: number|null,
          advantageConversion: number|null, resourcefulness: number|null },
  findings: Array<{ label, count, games, avgLoss, advice }>,
  blunderStat: { attempted: number, correct: number } | null
}
```
- [ ] Window: sort by `playedAt desc, createdAt desc`, take first 30, filter to games where focusSide has ≥1 move. `games` = resulting count. `blunderStat` passed optionally? Keep signature third arg `training` or compute separately; define `computeWeaknessReport(games, focusSide, training = null)` and include `blunderStat` from `training?.blunderDrills ?? null` when attempted > 0.
- [ ] `tactics`: over window moves by side: `100 * (1 - clamp((0.3*inaccuracies + 1*mistakes + 1.5*misses + 2*blunders) / max(1, moves), 0, 1))`; null if no moves.
- [ ] `opening`: mean opening-phase accuracy across games (null phases skipped); `endgame`: mean endgame-phase accuracy; both null if none.
- [ ] `advantageConversion`: among window games where side reached win rate ≥65 at any point (`cpToWinRate` on White-perspective evalBefore/evalAfter from side's perspective, using unclamped mate values: win rate clamps naturally to ~100/0), percent where side won (result "1-0" white, "0-1" black, "*" not win); null if no such games.
- [ ] `resourcefulness`: average move accuracy for moves where mover's win rate before the move < 40. Compute mover win rate via `cpToWinRate(evalBefore)` from mover perspective; accuracy = `moveAccuracy(winRateLoss)`; null if no moves.
- [ ] Round axis numbers to nearest whole for UI (service can return 1 decimal; pick whole numbers via `Math.round` for axes; tests assert).
- [ ] Findings: group bad moves (Mistake/Miss/Blunder) by dominant motif from `detectMoveMotifs` on `fenBefore`+bestMove (or played? use best-move idea for bad moves; missedMate first). Labels: `Missed mate`, `Allowed a fork`, `Hanging piece`, `Pin`, `Promotion`, `Only move`, `Other mistakes`. Weight count; `avgLoss` mean winRateLoss; `games` unique game ids; sort count desc then avgLoss desc, take top 3. Add repeated-position finding if any `fenBefore` (ignore move counters) appears as bad move in ≥2 distinct games: label `Repeated position`, count = occurrences, games = distinct count, avgLoss mean, advice `You have missed this position before — drill it until it is automatic.` Insert into findings and keep top 3 by count (or list as extra? Spec: findings include repeated-position findings; cap top 3 overall after including it).
- [ ] Advice templates one line each (original copy).
- [ ] Tests: tactics formula hand-calculated, opening/endgame null, conversion with win/loss games, resourcefulness only sub-40 win rate moves, 30-game cap with 31 games, repeated position across 2 games, blunderStat.
- [ ] Checkpoint: tests + build.

### Task 9: Lab FEN service

**Files:**
- Create: `src/services/lab.js`
- Test: `src/services/lab.test.js`

**Interfaces:**
```js
export function isValidFen(fen): boolean
export function parseEditorFen(fen): { board: Record<square, {type,color}>, turn: "w"|"b", castling: string, ep: string } | null
export function setPieceOnFen(fen, square, piece): string | null    // piece {type,color} or null → empty; returns valid FEN or null
export function setSideToMove(fen, turn): string | null
export function applyEditorDrop(fen, from, to): string | null       // move or copy? drag piece: move piece from→to (replace occupant); returns valid FEN or null
export function clearBoardFen(turn = "w"): string
export function startFen(): string
export function parseShareHash(hash): { fen: string|null, mode: "analyse"|"edit"|null }
export function buildShareUrl(baseUrl, fen): string
```
- [ ] FEN validation: `new Chess(fen)` succeeds AND exactly one white king + one black king? chess.js `new Chess(fen)` accepts kingless boards? Enforce via `chess.isValid()`? Use try/catch `new Chess(fen)` plus custom checks: 8 ranks, each rank 8 squares, kings present when mode calls for legal play. Spec: editor cannot create king-less FEN; validate before committing: require both kings present for `setPieceOnFen` removals — removing a king returns null (keep last valid). `applyEditorDrop` arbitrary placement (e.g. move a rook onto a piece) — rebuild board array directly, not chess.js move legality; return null if removing a king? Only enforce both kings exist and 8x8 valid, turn w/b, castling string valid subset `KQkq` or `-`, ep `-` or square. Clear castling/ep on piece edits (`-`), keep side to move.
- [ ] `clearBoardFen(turn)`: only two kings placed at e1/e8, `"4k3/8/8/8/8/8/8/4K3 w - - 0 1"` (turn adjusted).
- [ ] `parseShareHash`: accepts `#fen=<encoded>` → decodeURIComponent, validate, mode `"analyse"`; ignore rest; invalid → nulls.
- [ ] `buildShareUrl(baseUrl, fen)`: strip existing hash/query? Keep path, `#fen=${encodeURIComponent(fen)}`.
- [ ] Board parse helper shared internally; use chess.js for `isValidFen` checks where possible.
- [ ] Tests: start/clear FEN, placing/removing piece preserves turn and clears castling, removing king rejected, drop moves piece, invalid FEN rejected, custom rank parsing, hash round-trip and invalid hash.
- [ ] Checkpoint: tests + build.

### Task 10: Engine client and analyzer services

**Files:**
- Modify: `src/engine/stockfish.js`
- Modify: `src/services/analyzer.js`
- Test: `src/services/analyzer.test.js` (mock engine client)

**Interfaces (engine client):**
```js
export function createEngineClient(workerFactory = () => new Worker("/stockfish/stockfish-19-lite-single.js")): {
  run(job: { commands: string[], onMessage?: (msg: string) => void }, opts?: { signal?: AbortSignal }): Promise<{ aborted: boolean }>,
  terminate(): void
}
export function createEngine() // existing raw-worker helper kept until all callers migrate (then remove if unused)
```
- [ ] Client owns one worker; serial queue. Each job: posts `commands` in order; optionally job has `until: "bestmove"` default; resolves when `bestmove` received, then next job starts. `onMessage` receives every string message.
- [ ] Abort: if `signal.aborted` before job starts → resolve `{ aborted: true }` without posting commands. If aborted during run: post `"stop"`, wait for `bestmove`, resolve `{ aborted: true }` and continue queue. Ignore non-string events. `worker.onerror` rejects current job with friendly error and continues/terminates safely.
- [ ] Analyzer refactor: functions accept either an engine client (`run`) or legacy raw worker? Simpler: all analyzer functions take `client` and use `client.run`. Update GameReview/PlayEngine callers in later tasks. Keep exports `cpToWinRate`, `classifyMove` re-exported from metrics.
- [ ] `searchPosition(client, fen, { depth, nodes, multipv = 2, signal } = {})` → `{ bestMove, score, second, lines, mate }` where `mate` = signed mate distance for top line (positive/negative from White perspective; null if none). Commands: `uci`, setoption UCI_LimitStrength false, MultiPV, `position fen`, then `go depth N` or `go nodes N`. Wrap with `client.run`, inspect messages for `info ... multipv N score cp|mate ... pv X`; parse both cp and mate (White perspective sign). If aborted, throw `AbortError` (name `"AbortError"`).
- [ ] `evaluatePosition(client, fen, { depth, nodes, signal })` → `{ score, mate }` (White perspective; mate score uses ±100000 for cp compatibility plus signed mate field).
- [ ] `analyzeGame(client, pgn, options, onProgress)` where options `{ kind: "quick"|"deep"|"verified", depth, firstPassNodes, verifyNodes, signal }`; legacy `(engine, pgn, depth, onProgress)` signature removed and callers updated. Progress callback shape `{ stage: "scan"|"verify", done, total }` during scan, and during verify with total = 1 + candidates.length (evalAfter for each candidate position?) Spec readout `Verifying X / Y`: define verify steps per candidate: 1 search at fenBefore + 1 eval at fenAfter = 2 steps per candidate; total = candidates.length * 2; done increments each completed engine call. Tests expect stage `verify`, increasing done, total.
- [ ] Analysis entry adds fields: `mateBefore`, `mateAfter`, `mateInOne`, `legalCount`, `onlyMoveGap`, plus existing fields. `searchPosition` first pass provides evalBefore & mateBefore; `evaluatePosition` after move provides evalAfter & mateAfter. For remembered duplicate positions, cache search/eval by `(fen, kind, depth/nodes, signal-independent)` within a run? Optional optimization; keep simple no cache unless tests demand.
- [ ] `go` selection: quick/deep use `go depth {depth}`; verified uses `go nodes {firstPassNodes}` (100000).
- [ ] Verified second pass:
  - `selectVerificationCandidates(analysis)` exported: ordinary candidates where classification in Brilliant/Great/Miss/Mistake/Blunder (prioritize severity order Blunder > Miss > Mistake > Brilliant > Great, then winRateLoss desc), cap 20; mandatory = entries where `mateBefore !== mateAfter` or `mateInOne != null`; union mandatory + top ordinary up to cap, mandatory never dropped (return array with `mandatory` flag or just entries; tests check membership/count).
  - For each candidate: second pass search at `fenBefore` with `nodes: verifyNodes`, second eval at `fenAfter` with `nodes: verifyNodes`; recompute win-loss, mate fields, `playedBest`, onlyMoveGap, book (need sans array), classification using same `classify` helper. Reclassified entry keeps original `san`, positions, bestMove updated to second-pass best. Brilliant/Great only if recomputed playedBest/sacrifice still qualifies; otherwise `classifyMove` base fallback (the classifier naturally downgrades when playedBest false or conditions fail).
  - `reclassifyAfterVerification(entry, { searchBefore, evalAfter, ... })` exported pure helper for tests: given original context + new searchBefore/evalAfter recomputes entry fields + classification.
- [ ] Progress: scan `{stage:"scan", done:i+1, total}`; verify `{stage:"verify", done, total}`.
- [ ] Abort checks: before each move and candidate; throw AbortError; `client.run` abort already stops engine.
- [ ] Analyzer tests with fake client: quick uses `go depth 12`; verified uses `go nodes 100000` first pass and `go nodes 600000` verify; candidate cap 20; mandatory mate change/in-one beyond cap included; progress stage sequence; reclassify downgrades Brilliant to base when second pass says not best; abort throws AbortError; parse mate sign for black to move.
- [ ] Checkpoint: tests + build (callers may break until Task 14/16; update PlayEngine + GameReview minimal call sites in those tasks; build gate at end of task may fail if old callers exist — so in this task also adapt `GameReview.jsx`/`PlayEngine.jsx` calls to client API? Better: add backwards-compatible adapter temporarily? Plan: modify callers in Task 11 (wire + PlayEngine) before build gate. Change Task 10 checkpoint to `npm test -- analyzer` only; `npm run build` runs after Task 11.)

### Task 11: Wire App engine client + PlayEngine + archive/deck auto-save

**Files:**
- Modify: `src/App.jsx` (engine client state, tab state shared for `drillTarget` and `goToPuzzles`)
- Modify: `src/components/PlayEngine.jsx` (use client, pass `you` in meta)
- Test: build only + existing Play flows later E2E

- [ ] App creates `engineClient = createEngineClient()` in effect, stores in state, terminates on unmount; passes to Review, Puzzles, Play, Lab.
- [ ] PlayEngine: replace raw worker usage with `engineClient.run` jobs (`position fen`, `go depth {strengthDepth}` / existing skill logic), set MultiPV 1, track `runId`/AbortController; abort on unmount/new game. Keep UI/behavior identical. On finalize/end callback meta includes `you: side` (`"w"`/`"b"`).
- [ ] PlayEngine's engine replies parse `bestmove` from job result; ensure UCI options preserved per game (`UCI_LimitStrength`, `UCI_Elo` or existing logic — read current PlayEngine to map exact commands).
- [ ] Checkpoint: `npm test`, `npm run build`.

---

## Phase 1B — Analyzer Callers Before UI (if not covered above)
*(Merged into Task 11; no separate task.)*

---

## Phase 2 — Scorebook Shell and Review Integration

### Task 12: Scorebook visual foundation + App rail/dock

**Files:**
- Modify: `src/index.css`, `src/App.css`, `index.html`
- Create: `src/components/RailIcons.jsx`
- Modify: `src/App.jsx`
- Assets: `public/fonts/` (Fraunces woff2 + OFL license), optionally remove Grenze Gotisch preload from `index.html`

- [ ] Fetch self-hosted open-source Fraunces (OFL) woff2 subsets (latin) and license file; place in `public/fonts/`. Add `@font-face` `Fraunces` with `font-weight: 100 900` (or static display weight) in `index.css`. Keep Geologica/Martian Mono. Drop Grenze Gotisch usage from active CSS; remove preload from `index.html`.
- [ ] Tokens in `:root`: `--paper:#f4ead8; --paper-raised:#fbf5e9; --ink:#1d1a16; --ink-dim:#3f3931; --ink-muted:#6b6257; --ink-faint:#958a7b; --sun:#d94a2b; --jade:#137c72; --lapis:#2f55d4; --amber:#c4861a; --jasper:#c73248; --book:#8a5a32; --sq-light:#ecdfc9; --sq-dark:#74573f;` plus derived `--vein`, `--vein-soft`, `--vein-strong`, `--tint`, `--ink-surface:#1b1713`, `--on-accent` contrast text (#fff or #1d1a16 per accent; choose white on sun/jade/lapis/amber/jasper after checking contrast; amber likely ink text). Update verdict colors (`--brilliant`, `--great`, `--best`, `--excellent`, `--good`, `--book`, `--inaccuracy`, `--mistake`, `--miss`, `--blunder`, `--forced`) to light-paper-safe values with accessible contrast; update `--sq-*` and board arrow/highlight vars.
- [ ] Audit `App.css`/`index.css` for hard-coded `#000`, `rgba(0,0,0,…)`, white-ish ink tints that assume dark paper; replace with color-mix tokens. Keep board plate dark ink frame + paper ticks as intentional dark surface with cream text. Ensure glyphs contrast on badges.
- [ ] `RailIcons.jsx`: original 24px line SVG components `IconReview`, `IconPuzzles`, `IconPlay`, `IconLab` with `aria-hidden`. Draw own simple paths (e.g. review: board grid + check; puzzles: puzzle piece; play: chess knight-ish abstract or play triangle; lab: flask/beaker). Add brand mark original (reuse simple original shape or new monogram, not Ryoku's logo).
- [ ] `App.jsx`: shell with `.rail` fixed left ≥1024px: brand, four numbered buttons (`01 Review`… `04 Lab`) with icon + index, engine-ready dot bottom; content wrapper offset. <1024px: compact top brand header + fixed bottom `.dock` with four equal buttons (icon + 9px uppercase short label), active accent top bar. Keep `main id="top"` and hero slimmer (display font Fraunces, tighter padding), Specimen card. Tabs array adds Lab entry (`idx "04"`, accent `var(--amber)`, specs Engine "Stockfish 19 Lite", Mode "Analyse · Edit", Position "FEN · board", Export "FEN · PGN"), update footer copy (Storage: local IndexedDB, Analysis: depth 12/16 or verified node budget). Update hero copy tone to warm scorebook voice, original wording. Render `Lab` component for `activeTab === "lab"` (stub until Task 17; component file may be created there). Add `aria-current="page"` on active rail buttons. Respect `prefers-reduced-motion`.
- [ ] CSS responsive breakpoints: rail shown ≥1024px; top header + dock below; body bottom padding ≥76px below 1024px; no horizontal overflow at 390/768/1024/1440.
- [ ] Checkpoint: `npm run build`; visual CDP screenshots at 1440/1024/390; no console errors.

### Task 13: Review integration (archive, settings, metrics, opening, motifs, verified label)

**Files:**
- Modify: `src/components/GameReview.jsx`
- Create: `src/components/ReviewSettings.jsx` (can be same task or Task 14; keep here)
- Reuse components: `MoveBadge.jsx` (light-theme glyph contrast tweaks if needed)

**Required behavior:**
- [ ] On mount: load settings (`loadSettings("review")`), archive (`loadArchive()`); handle storage failure with gentle notice.
- [ ] Replace direct analyzer calls with new `analyzeGame(client, pgn, { kind, depth, ... }, onProgress)`; mode selector options `Quick d12`, `Deep d16`, `Verified` (`kind: "verified"` uses firstPassNodes 100000 / verifyNodes 600000). AbortController per run; abort on unmount/new analysis; ignore AbortError. Progress text `Analysing X / Y` (scan) or `Verifying X / Y` (verify).
- [ ] On analysis complete: compute opening via `detectOpening(sans)` from moves (or archive helper), build archive record with `mode`, `lastRun`, `pgn`, meta, existing (by id from loaded archive to preserve createdAt/playedAt), save via `saveArchivedGame`; extract mistake cards from record, merge with `loadAllMistakes()` via `mergeMistakeCards`, save via `upsertMistakes`; store last archive id/update state; `setAnalysis`, meta, pgn as before; preserve auto-review flow.
- [ ] Archive panel in load section: list saved games (players, result, opening, mode label, date); click loads record into Review state (analysis, meta, pgn, lastRun, mode) at ply 0 with no engine run; delete button (accessible label, stops propagation) removes record via `deleteArchivedGame`, updates list, gentle notice; storage-unavailable notice.
- [ ] Settings: gear button opens `ReviewSettings` drawer/sheet; settings apply immediately: `showBestArrow` hides best-move arrow, `showClassOnBoard` toggles verdict chip on board corner, `keySide` filters keyboard key/next mistake jumps to selected side (both = all), `autoplayDelayMs` controls autoplay interval, `flipDefault` initial board orientation when loading/starting review (only initial), `showMotifNotes` hides motif notes in move card. Persist via `saveSettings("review", patch)` (optimistic state + error notice).
- [ ] Move card additions: opening name at ply 0 (`opening` label); accuracy + ACPL + `Est. rating` (labeled rough) in summary per player from `computeGameMetrics`; compact phase strip `O / M / E` with phase accuracies; motif chips (max 2) + sentence from `describeMoveMotifs` controlled by `showMotifNotes`; `Est.` shows `—` when null.
- [ ] Mode label/meta: show `Stockfish 19 · quick d12|deep d16|verified 100k/600k` + duration/plies; show "Re-analyse" when selected mode differs from current game's saved mode (or always allow). Keep existing navigation, retry, arrows, graph, autoplay, shortcuts.
- [ ] Checkpoint: `npm run build`, `npm test`; manual CDP smoke later.

### Task 14: Review Settings + Progress drawers (weakness dashboard + openings)

**Files:**
- Create: `src/components/ProgressDrawer.jsx`
- Modify: `src/components/GameReview.jsx` (Progress button, `drillTarget` support), `src/App.jsx` (pass `onGoPuzzles` to Review; review load request from drawer)
- Complete `ReviewSettings.jsx` if not finished in Task 13

- [ ] `ProgressDrawer`: right-side sheet; Esc/backdrop close; focus return. Loads archive from `loadArchive()` (or archive prop) + `loadTrainingStat("blunderDrills")` + saved dashboard side (`loadSettings("dashboard")`). Side toggle White/Black (`aria-pressed`), default from saved dashboard side else latest Play Engine archive `meta.you` else White; save on change.
- [ ] Calls `computeWeaknessReport(games, side, { blunderDrills })`; shows `N games` sample size, five bars/values (hide/null as `No data`), blunder-spot accuracy stat if attempted > 0, caveat "A local observation from your saved games, not a rating." and findings list with count/games/advice; `Train mistakes` button switches to Puzzles mistake mode via App callback (`setActiveTab("puzzles")` + `puzzlesMode` state passed to Puzzles, or navigation state).
- [ ] `Your openings` section: `summariseOpenings(games, side)` rows name, count, avg accuracy, mistake count, latest date; `Drill first miss` loads that archived game into Review at first miss ply and enters retry mode (reuse existing retry mechanism: set current ply to miss index and activate retry for that move; if no miss disabled). Implement via GameReview exposed handler or App `reviewRequest` state `{type:"drill", gameId, ply, nonce}` consumed in effect.
- [ ] Progress button in Review header opens drawer; archive updates refresh when reopened.
- [ ] Checkpoint: build + tests.

### Task 15: Puzzles — persistent Mistake deck + SRS + Spot the Blunder

**Files:**
- Modify: `src/components/ChessPuzzel.jsx`
- Modify: `src/App.jsx` (pass `engine`, `puzzlesMode`/setter, `onGoReview`, `onGoLab` optional)
- Reuse `MoveBadge`, `boardTheme`.

- [ ] Mode switch `Mistake deck` / `Spot the blunder` with `aria-pressed`.
- [ ] Mistake deck: load active cards via `loadAllMistakes()` + local day counter from `loadTrainingStat("newCards:" + localDayKey())`; select Today deck via `selectTodayDeck(active, count, Date.now())`; combine due reviews then fresh at cap 8/day. Track per-session queue order; when first showing a fresh card today, increment persisted counter once per card id (avoid double-count on rerender; store shown ids in local state; simplest: increment when advancing/answering fresh card first time; ensure reload doesn't double count already shown? Spec tracks first shown; storing `seenIds` in training stat optional. Keep counter increment when fresh card becomes active queue item first time in session; cannot perfectly avoid reload double counting without storing ids — store `{ count, ids: [] }` in `newCards:day` and persist ids; cap counts ids length).
- [ ] Board drag solve as existing logic using card `fen`, `bestMove`, `bestSan`, `playedSan`; promotion default queen (existing behavior). On correct first-try solve: `scheduleReview(card, "solved")`, save via `upsertMistakes` (merge SRS), show feedback, record result; on reveal or solve after wrong attempt: schedule `"missed"`; wrong attempts set `hadWrong` for that card; correct after wrong counts as missed. Record only once per card per session presentation (`answered` guard), reveal button `Show answer` schedules missed. Show next-card feedback and count due/total; when Today queue empty but cards exist: next due date + `Practice ahead` toggles all active mode (`selectAllActive`), bypassing new counter and due dates, updates SRS normally; Practice ahead should not increment daily new counter.
- [ ] `Remove card` button: confirm-free accessible button calls `deleteMistake(id)`, refreshes deck, advances to next card or empty state.
- [ ] Spot the Blunder: load archive games via `loadArchive()`; build 20-item queue via `buildBlunderDrills(games, {limit:20, seed: sessionSeed})` per mount (use `useState(() => ...)` or effect). Show position `fenAfter` with last move highlighted via `customSquareStyles` (use existing light/dark highlight vars) and played move noted; prompt `Was this move safe?`; buttons `Safe` / `Blunder`; call `evaluateBlunderAnswer`; persist `recordBlunderDrill(correct)` once per item. On blunder identified (guessed correctly as blunder or revealed after wrong guess — if guess safe on blunder, mark wrong then show truth), offer `Find the punish` if target exists: reset board to `fenAfter` with opponent to move, drag punishing move; target from `getPunishTarget(item, item.nextEntry)` else engine search `searchPosition(client, item.fenAfter, {depth:12, multipv:1})` (on demand with loading state; if fails skip). Correct punish → `Solved. That was the punish.`; wrong → `Legal, but not the punish. Try again.`; `Skip` ends stage. Safe item guessed safe proceeds next; safe item mislabeled blunder shows correction and advances. Next button advances queue.
- [ ] Empty states for no cards / no drills with link to Review.
- [ ] Keep existing deck UX visual quality; update copy to scorebook voice.
- [ ] Checkpoint: `npm test`, `npm run build`.

### Task 16: Lab tab — Analyse + Board Editor

**Files:**
- Create: `src/components/Lab.jsx`
- Modify: `src/App.jsx`
- Uses `src/services/lab.js`, engine client `searchPosition`, react-chessboard.

- [ ] Modes `Analyse` / `Edit` (`aria-pressed`). Accent amber from tab.
- [ ] Analyse: FEN state (default start); board drag/click legal moves for side to move; player move updates FEN and history; Back (undo stack), Reset, Flip. Engine search on position change (debounced or immediate, abort previous via AbortController) at `depth 14` MultiPV 3 using `searchPosition(client, fen, { depth: 14, multipv: 3, signal })`; show eval bar (White perspective clamp ±1000 or mate indicator), top 3 lines with SAN PV (convert UCI PV via chess.js; display first move SAN + variation), best-move arrow on board; click line first move plays it (if legal). Handle aborted/errors quietly.
- [ ] Copy actions: Copy FEN, Copy link, Copy PGN (move history SAN numbered). `Copy link` writes hash via `history.replaceState(null, "", "#fen=" + encodeURIComponent(fen))` and clipboard `navigator.clipboard.writeText(buildShareUrl(location.href.split("#")[0], fen))`; on clipboard failure show selectable fallback input/value and inline message. On mount parse `location.hash` via `parseShareHash`; if valid set FEN, tab already Lab via App initial state? App should read hash on init and open Lab; implement in App: if `parseShareHash(location.hash).fen` then initial tab `"lab"`. Hash load restores position; no hash writes during moves except Copy link.
- [ ] Edit: palette white/black pieces (K Q R B N P) + eraser; click palette then board square places/removes (`setPieceOnFen`, reject illegal/king removal with inline error keep last valid); drag piece from→to moves piece (`applyEditorDrop`, drop off board = remove if not king; else error). Side-to-move toggle White/Black (`setSideToMove`) saves to FEN. Castling cleared `-`, ep `-` on edits. Buttons `Start position`, `Clear board`, `Copy FEN`, `Analyse this position` (validate FEN, switch to Analyse mode with that FEN). Inline error area `role="alert"` for invalid FEN/king removal.
- [ ] Keyboard/accessibility: palette buttons labelled (`White queen` etc., `aria-pressed` selected); responsive layout stacks at tablet.
- [ ] Checkpoint: `npm test`, `npm run build`.

### Task 17: Visual polish, responsive audit, and E2E verification

**Files:**
- Modify: `src/App.css`, `src/index.css`, components as needed
- Test script: extend `/tmp/opencode/plan-a-viewports.mjs` or new CDP script (not committed)

- [ ] `npm test` all green; `npm run build` succeeds.
- [ ] Start/restart `npm run preview -- --host 127.0.0.1 --port 4173` serving latest dist (if running, restart so dist is fresh). Chromium CDP at 9222.
- [ ] CDP E2E checks:
  1. Review sample game: save archive, deck cards created, opening label at ply 0, metrics/Est., motif chip note, settings toggle persists after reload, verified mode run produces `verified 100k/600k` label (use short PGN for speed).
  2. Archive: after reload saved game listed; click restores instantly with no engine progress; delete removes row.
  3. Puzzles: Today mistake deck solves/misses and due dates update; Practice ahead works; Spot the Blunder safe/blunder + find punish flow.
  4. Progress drawer: bars/findings/openings render; Drill first miss opens Review at first miss in retry mode; Train mistakes goes to Puzzles deck mode.
  5. Lab: engine lines appear; move works; edit place piece/side toggle; Copy link hash restores on reload; invalid king removal keeps last valid; Copy FEN fallback ok.
  6. Play Engine: start game, make move, engine replies, finish flow auto-review still works; Play meta `you` recorded.
  7. Responsive: no horizontal overflow at 390/768/1024/1440; rail desktop, dock mobile; shortcuts overlay; no console errors.
- [ ] Optional reference/documentation update: README or footer spec rows; design doc status set "Approved/Implemented" if appropriate.
- [ ] Final checkpoint: report test/build/E2E evidence.

---

## Self-Review Checklist Before Execution

- [ ] Every spec feature 1–10 has at least one task and test coverage: SRS (T3), settings (T13), archive (T4/T11/T13), openings (T4/T14), metrics (T5/T13), motifs (T6/T13), blunder drills (T7/T15), verified (T10/T13), Lab (T9/T16), weakness (T8/T14).
- [ ] Scorebook visual direction (T12 + polish T17) satisfies original design constraints.
- [ ] Storage failure fallback covered in storage.js and UI notices.
- [ ] No task depends on git commits; checkpoints are tests + build.
- [ ] Known caller breakage window between Task 10 and Task 11 is explicit; keep build green at Task 11.
- [ ] Add `vitest`/`fake-indexeddb` before Phase 1 tests run.
- [ ] Sample CDP smoke remains fast: verified mode on a short PGN, not the full sample game (state node budgets could be slow; note timeouts in E2E).

