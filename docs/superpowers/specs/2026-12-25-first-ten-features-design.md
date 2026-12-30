# ChessLab First Ten Features + Scorebook UI — Design

Date: 2026-12-25
Status: Draft for approval

## 1. Intent and why

ChessLab already reviews games with a genuine Stockfish 19 worker, grades moves, runs retry positions, and plays games. The next step turns it from a one-game viewer into a local training loop: every reviewed game feeds mistake practice, progress tracking, study tools, and a fresh identity that is clearly its own.

The ten selected features came from research on Chess.com, Lichess, ChessGrader, and Aimchess. They share one theme: use the player's own games to decide what to practise next.

The UI also gets a new visual direction, "Scorebook". The current shell is close to ryoku.dev's black paper and cut-corner language. The new shell keeps editorial rhythm, but takes only the structural idea of a fixed, numbered icon rail from omp.sh and builds an original warm-paper identity around it. No assets, CSS, copy, icons, or distinctive brand elements are copied from either site.

## 2. Goals

- Ship all ten features as working, local-first additions.
- Persist reviews, settings, mistake cards, and training results in the browser.
- Make the workspace feel warm, inviting, and distinctive rather than dark or derivative.
- Keep Stockfish 19 local and genuine; keep the app account-free and upload-free.
- Keep the app responsive from 390px mobile through desktop.
- Protect existing flows: sample review, Chess.com fetch, PGN paste and upload, retries, keyboard shortcuts, Play Engine auto-review, and auto-analysis.

## 3. Non-goals

- No backend, accounts, cloud sync, or server engine.
- No opening database beyond a small named book table.
- No full chess-variant support, tablebases, tournaments, or social features.
- No exact reproduction of Chess.com's private CAPS2 or Classification V2 models.
- No clock/time-management analytics unless a PGN already contains clock comments; time management is not one of the first ten features.
- No copied Ryoku or omp visual assets, SVG icons, layout CSS, copy, or proprietary resources.

## 4. Anti-goals

- Do not make the new UI a dark clone of either reference site.
- Do not let the sidebar rail crowd the board or break mobile layouts.
- Do not block the main thread with analysis or storage work.
- Do not silently lose SRS progress when a game is re-analysed.
- Do not present estimated rating or weakness scores as precise measurements.
- Do not let overlapping Stockfish searches corrupt results when switching tabs or actions.

## 5. Constraints and assumptions

- Existing stack: Vite 8, React 19, chess.js 1.4, react-chessboard 5, Stockfish 19 lite-single WASM worker. No router.
- `package.json` currently has a placeholder test script; add `vitest` and `fake-indexeddb` as dev dependencies.
- Project is not a git repository; the design doc is written to disk without a commit.
- Browser-only storage: IndexedDB with a memory fallback if unavailable.
- The app can be served offline from `dist/`; any new fonts must be self-hosted open-source assets.
- Existing `analysis` array shape stays compatible. New fields are additive.
- All UI copy is original ChessLab voice: direct, warm, plain English, no copied taglines.

## 6. Approaches considered

### App shape

- **A. Local-first, four tabs with Lab (chosen).** Keep Review, Puzzles, Play; add Lab as tab 04 for board editor and free analysis. Store data in IndexedDB through pure service modules. Clean separation, works offline, no backend.
- **B. Embed everything in three tabs.** Board editor and progress live in Review drawers. Smaller nav change, but Review becomes crowded on tablet and mobile.
- **C. Two delivery passes.** Ship 1–5 first and design 6–10 later. Lower risk, slower.

### Visual direction

- **Scorebook: warm paper + ink rail (chosen).** Light cream paper, carbon ink, a dark vertical numbered icon rail on desktop, self-hosted open-source serif display type, vermilion/teal/cobalt/ochre section accents, printed-scorebook rules and offset shadows. Warm, editorial, inviting, clearly different from both references.
- **Night Match.** Deep green and oxblood with brass accents. Attractive, but still dark and closer to omp.sh's mood.
- **Riso Club.** Bright overprint poster look. Playful, but too loud for long analysis sessions.

## 7. Product design

### Navigation and shell

- Four tabs: `01 Review`, `02 Puzzles`, `03 Play`, `04 Lab`.
- Desktop (≥1024px): fixed dark ink rail on the left with original ChessLab brand mark at top, four numbered square icon buttons with custom line icons, and engine-ready micro indicator at bottom. The rail replaces the top tab row.
- Mobile/tablet (<1024px): sticky bottom dock with four equal icon + short-label buttons; top brand header stays compact. Content gets bottom padding so nothing hides behind the dock.
- Hero remains a short editorial header per tab: tiny eyebrow, display title, lead, and a "Specimen" spec card. It is slimmer than the current hero so tools appear sooner.
- Accents: Review `--sun` (vermilion), Puzzles `--jade` (teal), Play `--lapis` (cobalt), Lab `--amber` (ochre).
- Papers and drawers: panels use raised cream cards, 1px ink hairlines, square corners, and hard offset print shadows. Avoid the current cut-corner plaque language and black-paper gradients.

### Shared review pipeline

When an analysis completes:

1. Normalise the PGN and compute a stable `gameId` hash.
2. Save or update an archive record with PGN, metadata, analysis, mode, duration, opening name, and timestamps.
3. Extract Mistake/Miss/Blunder moves into the persistent mistake deck. Upsert by `${gameId}:${ply}` so existing SRS progress survives re-analysis.
4. Refresh archive and deck state in the UI.

Re-analysis merge rule (settled): an existing card is never silently deleted. If the new analysis still grades that ply as Mistake/Miss/Blunder with a valid differing best move, update its move fields (`fen`, `bestMove`, `bestSan`, `played*`, `classification`, `moveNumber`, `opening`) and keep all SRS fields plus `createdAt`. If the ply is no longer a mistake, mark `active: false` and exclude it from Today and all practice queues. If a later re-analysis grades it bad again, set `active: true` and keep prior SRS history. `opening` on a card reflects the archive record's opening at last extraction; do not rewrite existing cards just because opening name changed.

The current `analysis` state in App remains the active game. Puzzles now read from persistent storage, not only the active `analysis` prop.

### 1. Mistake deck + spaced repetition

- Mistake cards are created for moves classified `Mistake`, `Miss`, or `Blunder`, where a valid `bestMove` exists and differs from the played move.
- Card fields: id, gameId, ply, fen, bestMove, bestSan, playedSan, playedFrom, playedTo, classification, color, moveNumber, opening, active, createdAt, dueAt, intervalIndex, streak, lapses, lastResult, lastReviewedAt, attempts.
- Intervals: `[1, 3, 7, 16, 35]` days.
- First-try solve: schedule `dueAt + intervals[intervalIndex]`, then increment `intervalIndex` up to 4; `streak + 1`.
- Missed or solved only after a wrong attempt: `dueAt = now + 1 day`, `intervalIndex = 0`, `streak = 0`, `lapses + 1`.
- Session rule (settled): "Today" means the local calendar day. New cards are due immediately; the first 8 new cards shown per local day are tracked under `training` key `newCards:YYYY-MM-DD` and persist across reloads. Due reviews are not capped. A new card counts toward the cap when it is first shown in a Today session, whether solved or missed.
- `Practice ahead` ignores due dates and the daily new-card cap, shows all active cards, and updates SRS normally. It does not increment the Today new-card counter.
- Deck UI includes a `Remove card` button with an accessible confirmation-free action (it is recoverable by re-analysing the game, which creates a fresh card). Removing the active card advances to the next card or the empty-deck state.
- Puzzles tab gets a mode switch: `Mistake deck` and `Spot the blunder`.
- Mistake deck UI: board, prompt, source move spec, verdict badge, due/total counts. Existing drag-to-solve mechanics remain. On solve or reveal, call `recordReview` and show next-card feedback. If today queue is empty but cards exist, show next due date and a `Practice ahead` option that browses all cards.

### 2. Review settings drawer

- A small gear button in the Review header opens a right-side sheet. Esc or backdrop closes it.
- Settings stored in IndexedDB under `settings.review` and applied immediately:
  - `showBestArrow` (default true)
  - `showClassOnBoard` (default true) — small verdict chip on board corner
  - `keySide` (`both` | `w` | `b`, default `both`) — controls which side's key moves markers and mistake jumps use
  - `autoplayDelayMs` (default 850; options 400 / 850 / 1400)
  - `flipDefault` (default false) — start analysis from Black's view
  - `showMotifNotes` (default true)
- Controls use accessible switches/buttons with `aria-pressed` or `role="switch"`.
- Settings persist across reloads.

### 3. Game archive + re-open review

- Archive section in the Review load panel lists saved games, newest first by `playedAt` (PGN `Date` header parsed to a timestamp; fallback `createdAt`), then `createdAt` desc: players, result, opening name, mode/depth, and date. Each row has an accessible delete button. Re-analysis does not reorder rows.
- Clicking a row restores analysis, metadata, PGN, last run, and current ply 0 without running Stockfish. Restoring also works after page reload.
- Archive save is automatic after analysis. Re-analysing same PGN updates the record and preserves deck SRS state.
- Delete removes the archive record only; mistake cards remain active in the deck. They can be removed individually from the Puzzles deck (`Remove card`).
- Empty state explains that analysed games appear here.

### 4. Opening name + Your openings summary

- Opening detection uses a named book table plus common first-move fallback names.
- Named line labels: Italian Game, Ruy Lopez, Sicilian Defence: Najdorf, Sicilian Defence: Open, French Defence, Caro-Kann Defence, Queen's Gambit Declined, Queen's Gambit Accepted, Slav Defence, London System, King's Indian Defence, Nimzo-Indian Defence, English Opening, Réti Opening, King's Indian Attack, Nimzo-Larsen Attack, Bird Opening, Dunst Opening.
- Fallback based on White's first move: King's Pawn Opening, Queen's Pawn Opening, English Opening, Réti Opening, King's Indian Attack, Nimzo-Larsen Attack, Bird Opening, Dunst Opening, or Uncommon Opening.
- A named line is used only when the played SAN prefix matches at least 6 plies of it (or the whole line when shorter); otherwise use the fallback. Detection never changes existing Book move classification.
- Opening name is stored on archive records, shown at ply 0 in the move card, and displayed in archive rows.
- `Your openings` lives in the Review `Progress` drawer. It groups archived games by opening and shows count, average accuracy for the chosen side, mistake count, latest game, and a `Drill first miss` button that opens that game at its first Mistake/Miss/Blunder and starts retry mode.

### 5. Phase accuracy + ACPL + estimated game rating

- Pure metrics module computes per side:
  - Overall accuracy (existing exponential accuracy formula).
  - Average centipawn loss (ACPL): mean of positive mover-perspective centipawn loss, each move capped at 1000cp; mate evaluations clamp to ±1000cp before subtraction.
  - Phase accuracy and ACPL: opening = plies 1–20; endgame = from first position where total non-king non-pawn material is ≤ 13 points; middlegame = remaining plies. Empty phases return null.
  - Estimated game rating: rough heuristic only. `roundTo10(clamp(400 + 18*accuracy - 7*acpl, 300, 2800))`, null when the side has fewer than 6 moves. Label in UI as `Est.` and explain as a rough single-game estimate, not a rating.
- Review summary shows accuracy, ACPL, and estimated rating per player, plus a compact three-part phase strip (`O / M / E`). Values are generated from the active analysis, so archived games show them too.
- Document formula in code comments. Do not claim agreement with Chess.com.

### 6. Motif explanations for moves

- Pure motif service detects, after a move:
  - `checkmate` — move delivers mate.
  - `fork` — moved piece attacks at least two enemy pieces of value ≥ 3 or attacks king plus another piece.
  - `pin` — moved piece creates a line pin on an enemy piece in front of its king or queen.
  - `hangingPiece` — moved piece can be captured favourably by opponent.
  - `wonMaterial` — capture with positive net material gain or punishes an undefended piece.
  - `promotion` — pawn promotes.
  - `onlyMove` — only move that keeps the position (based on existing onlyMoveGap/legal count).
- `missedMate` is flagged when the mover had mate in one and did not play it.
- Text templates are short and plain:
  - Bad move: `Best was Qxf7#: mate in one.` or `Best was Nf3: forks queen and rook.`
  - Good move: `Nf3: forks queen and rook.` or `Quiet improvement.`
- If the played move differs from best and is a mistake, describe the best move's idea; otherwise describe the played move's idea.
- UI: max two motif chips plus one explanatory sentence in the move card. Controlled by `showMotifNotes`.
- Works for old archive records using fenBefore + played move + bestMove; no engine call needed.

### 7. Spot the Blunder / Blunder Preventer

- Puzzles tab mode built from analysed moves (`Inaccuracy` and `Forced` excluded).
- Item types:
  - `blunder`: `Mistake`, `Miss`, or `Blunder`.
  - `safe`: `Best`, `Excellent`, `Good`, `Great`, `Brilliant`, or `Book`.
- Each item shows the position after the played move with the played move highlighted, and asks: `Was this move safe?` Buttons: `Safe` and `Blunder`.
- Feedback:
  - Correct: confirm with classification and short note.
  - Misjudged safe move: `It was safe — ${classification}. Calling a good move a blunder counts as a mistake too.`
  - Missed blunder: `Blunder. ${bestSan} was the move` (or the motif note).
- If a real blunder is identified (whether guessed or revealed), offer `Find the punish`: board resets to `fenAfter` with the opponent to move; player drags the punishing move. Target: the next analysed entry's `bestMove` when it exists, is valid, and its `fenBefore` equals `fenAfter`; otherwise search `fenAfter` with the shared engine client (quick depth 12) on demand. If engine is unavailable or search fails, skip the punish stage. Wrong punish moves return `Legal, but not the punish. Try again.` and allow retry; a `Skip` button ends the stage. No SRS update comes from Spot the Blunder.
- Drill queue mixes safe and blunder items, deterministic shuffle with a seed, up to 20 items per component mount (a training session; navigating away or remounting starts a new 20-item queue). Dedupe by `gameId:ply`.
- Training store records attempted/correct first answers; Progress drawer can show blunder-spot accuracy.

### 8. Verified analysis mode

- Depth selector becomes three options: `Quick d12`, `Deep d16`, `Verified`.
- Quick and Deep keep current depth-based search.
- Verified mode uses fixed node budgets for reproducibility:
  - First pass: `go nodes 100000` per search position, MultiPV 2.
  - Candidate pass: select up to 20 ordinary critical positions (candidates with classification `Brilliant`, `Great`, `Miss`, `Mistake`, or `Blunder`; prioritize by severity and win-rate loss). Mandatory mate candidates beyond the cap: any entry where `mateBefore !== mateAfter` (signed mate distance changed, appeared, disappeared, or flipped side), or where `mateInOne` is non-null. Entries that merely carry an unchanged mate score are ordinary candidates. Search functions expose signed `mate` distance alongside the centipawn-like numeric score; entries store `mateBefore` and `mateAfter`.
  - Second pass at `go nodes 600000` with MultiPV 2 for candidates; recompute evalBefore, evalAfter, win-rate loss, `mateBefore`/`mateAfter`, and classification. Brilliant and Great labels survive only after verification; otherwise they downgrade using the same classification logic. Mandatory mate candidates are verified even when that pushes the pass over 20.
- Engine wrapper must support `go nodes N` as well as `go depth N`.
- Progress callback includes stage (`scan` / `verify`), done, total; readout shows `Verifying X / Y`.
- Archive record stores `mode: { kind, depth, firstPassNodes, verifyNodes }`; meta shows `Stockfish 19 · verified 100k/600k` and duration. Re-analyse button appears if selected mode differs.
- Specs/footer updated to mention `depth 12/16 or verified node budget`.

### 9. Lab tab — board editor + free analysis

- New tab 04 Lab with ochre accent. Two modes: `Analyse` and `Edit`.
- Analyse mode:
  - Board with legal drag/click moves for both sides. Back (undo), Reset, Flip.
  - Engine runs on position changes through the shared engine client: MultiPV 3 at depth 14 (or a small depth selector if cheap to include), eval bar, top 3 lines with SAN principal variations, and best-move arrow.
  - Clicking a line's first move plays it.
  - Position state updates URL hash lazily only when `Copy link` is pressed; loading the app with a `#fen=` hash restores Lab and that position.
  - Copy actions: Copy FEN, Copy link, Copy PGN (history moves).
- Edit mode:
  - Palette of white and black pieces: king, queen, rook, bishop, knight, pawn, plus eraser. Click palette piece then board square to place/remove.
  - Drag a piece on board to move it to another square; drop off board to remove it.
  - Side-to-move toggle (White / Black). Castling rights simplified to toggles or cleared when editing; en passant cleared. Valid FEN enforced; invalid edits show inline error and keep last valid board.
  - `Start position`, `Clear board`, `Copy FEN`, and `Analyse this position` (switches to Analyse with that FEN).
- Lab does not require saved archive data. It is a study workspace.

### 10. Recurring weakness dashboard

- Lives in Review `Progress` drawer, not a separate tab. Drawer has side toggle (`White` / `Black`), initialized from latest Play Engine `you` side or saved dashboard side, over the last 30 archived games sorted by `playedAt` desc, then `createdAt` desc. Re-analysis does not change game order or the 30-game window.
- Axes (0–100, or null when no data):
  - `tactics`: `100 * (1 - clamp((0.3*inaccuracies + 1*mistakes + 1.5*misses + 2*blunders) / max(1, moves), 0, 1))`.
  - `opening`: average opening-phase accuracy.
  - `endgame`: average endgame-phase accuracy.
  - `advantageConversion`: among games where the chosen side reached win rate ≥ 65 at any point, percentage it won.
  - `resourcefulness`: average accuracy on moves made when the mover's win rate before the move was < 40.
- Findings: top 3 recurring mistake patterns weighted by count and average win-rate loss. Group by motif kinds (missed mate, fork, hanging piece, pin, only move, etc.) and add repeated-position findings when the same position occurred in ≥2 games. Each finding includes label, count, game count, average loss, and one-line advice. Blunder-spot first-answer accuracy appears as a small training stat when data exists.
- UI shows bars with numeric values, sample size (`N games`), and a plain caveat that this is a local observation, not a rating.
- Findings can include a `Train mistakes` button that switches to Puzzles mistake mode.

## 8. Architecture and modules

### Engine client

Current code talks to the worker directly from `analyzer.js` and `PlayEngine.jsx`. Lab plus verification increases overlap risk. Add `src/engine/stockfish.js` export `createEngineClient()`:

- Owns one Worker; exposes `run(job, { signal })` queued serially and `terminate()`.
- A job is `{ commands, onInfo?, onBestMove? }`; resolves `{ bestMove, aborted }`.
- Abort before start rejects/resolves aborted without starting. Abort during run posts `stop`, waits for `bestmove`, then resolves aborted and continues queue.
- Analyzer functions check `signal.aborted` between moves/searches and throw `AbortError`.
- Components create an AbortController per run and abort on unmount/new run. Play Engine checks session token as it does today and aborts stale search on restart.
- App creates client once in effect; passes to GameReview, Puzzles (for blunder punish only if needed), PlayEngine, Lab.

### Storage service

`src/services/storage.js`: IndexedDB `chesslab`, version 1, stores `games`, `mistakes`, `settings`, `training`. Export async functions:

- `isStorageAvailable()`
- `loadArchive()`, `saveArchivedGame(record)`, `deleteArchivedGame(id)`, `clearArchive()` (tests only)
- `loadAllMistakes()`, `upsertMistakes(cards)`, `recordMistakeReview(id, result, at)`, `deleteMistake(id)`
- `loadSettings()`, `saveSettings(patch)` merging defaults
- `loadTrainingStat(key)`, `saveTrainingStat(key, patch)`, `recordBlunderDrill(correct)`

Memory fallback when `indexedDB` is missing so tests and locked-down browsers still work. Open DB lazily. Closed/invalid schema errors surface friendly notice, not crash.

### Pure service modules

- `src/services/srs.js`: `INTERVALS_DAYS`, `scheduleReview`, `extractMistakeCards`, `selectDeck`, `nextDue`.
- `src/services/archive.js`: `normalisePgn`, `hashString`, `gameIdForPgn`, `buildArchiveRecord`, `computeOpening` (re-export or separate).
- `src/services/openings.js`: `OPENING_BOOK` names, `detectOpening(sans)`, `summariseOpenings(games, focusSide)`.
- `src/services/metrics.js`: `moveAccuracy`, `moveAcpl`, `phaseForPly` or material-based phase set, `computeGameMetrics`, `estimateRating`.
- `src/services/motifs.js`: `detectMoveMotifs`, `describeMoveMotifs`.
- `src/services/blunderDrills.js`: `buildBlunderDrills`, `evaluateBlunderAnswer`, `getPunishTarget`.
- `src/services/weakness.js`: `computeWeaknessReport(games, focusSide)`.
- `src/services/lab.js`: FEN editing helpers, `applyEditorDrop`, `setPieceOnFen`, `setSideToMove`, `parseShareHash`, `buildShareUrl`.
- `src/services/analyzer.js`: refactor to accept engine client; export `searchPosition`, `evaluatePosition`, options object for quick/deep/verified; export `selectVerificationCandidates`, `reclassifyAfterVerification` for tests.

### Components

- `src/App.jsx`: new rail/dock shell, four tabs, passes engine client; keeps analysis/gameMeta/pgn/autoReview state; new icons module.
- `src/components/RailNav.jsx` (or inline in App): original SVG icons for Review, Puzzles, Play, Lab.
- `src/components/GameReview.jsx`: settings/Progress buttons; settings applied; archive panel; opening name; metrics; motifs; verified progress; triggers archive/deck save after analysis; load archived record; Progress drawer.
- `src/components/ReviewSettings.jsx`: settings sheet.
- `src/components/ProgressDrawer.jsx`: weakness + openings + side toggle.
- `src/components/ChessPuzzel.jsx`: mode switch; persistent mistake deck; Spot the Blunder flow with punish stage; SRS update.
- `src/components/PlayEngine.jsx`: use engine client, pass `meta.you` on finalize/onGameEnd.
- `src/components/Lab.jsx`: analyser + editor + share actions.
- `src/components/MoveBadge.jsx` / `boardTheme.js`: keep API; adjust text notes and colors for light theme.
- CSS: `src/index.css` tokens + primitives; `src/App.css` shell/rail/dock and new components; audit hard-coded rgba tints and replace with color-mix tokens where they assume dark background.

### App state and flows

- GameReview keeps local state for UI; archive/deck are loaded via storage on mount and after saves.
- Puzzles gets no `analysis` prop requirement anymore; reads from storage. It receives `engine` and `onGoReview`/`onGoLab` callbacks. Keep optional `analysis` prop as fallback for fresh pre-save analysis if needed, but storage is source of truth.
- Progress drawer loads archive from storage on open and when archive changes; side toggle persists.
- Lab parses `location.hash` on mount; `Copy link` sets hash using `history.replaceState` (no navigation) plus clipboard write. If clipboard unavailable, show selectable text or fallback.
- Archive click from Progress "Drill first miss" should load game into GameReview and start retry on target ply. Use state `drillTarget: {gameId, ply}` in GameReview or App callback.

## 9. Data model

### Archive record (`games` store, keyPath `id`)

```js
{
  id: "pgn-hash",
  pgn: "full PGN",
  meta: { white, black, result, time, date, you: "w" | "b" | null },
  analysis: [ /* existing move entries + mateBefore, mateAfter, mateInOne, legalCount, onlyMoveGap */ ],
  mode: { kind: "quick" | "deep" | "verified", depth: 12 | 16 | null, firstPassNodes, verifyNodes },
  lastRun: { ms, plies, depth, mode, label },
  opening: "Italian Game",
  playedAt: 0, /* parsed PGN Date, fallback createdAt */
  createdAt: 0,
  updatedAt: 0
}
```

### Mistake card (`mistakes` store, keyPath `id`)

```js
{
  id: "${gameId}:${ply}",
  gameId, ply, fen, bestMove, bestSan, playedSan, playedFrom, playedTo,
  classification, color, moveNumber, opening, active: true,
  createdAt, dueAt, intervalIndex, streak, lapses,
  lastResult: null | "solved" | "missed", lastReviewedAt: null,
  attempts: 0
}
```

### Settings (`settings` store, keyPath `key`)

- key `review`: `{ showBestArrow, showClassOnBoard, keySide, autoplayDelayMs, flipDefault, showMotifNotes }`
- key `dashboard`: `{ side: "w" | "b" }`

### Training (`training` store, keyPath `key`)

- key `blunderDrills`: `{ attempted, correct }`
- key `newCards:YYYY-MM-DD`: `{ count }` for the daily Today new-card cap
- key `lastArchiveGameId` optional convenience.

## 10. Visual system — Scorebook

### Tokens (starting point, tune for contrast during build)

- Paper: `#f4ead8`; raised card: `#fbf5e9`; deep ink surface: `#1b1713`; ink: `#1d1a16`; dim `#3f3931`; muted `#6b6257`; faint `#958a7b`.
- Veins derived from ink via color-mix; fields from ink tint on paper.
- Section accents: sun/vermilion `#d94a2b`, jade/teal `#137c72`, lapis/cobalt `#2f55d4`, amber/ochre `#c4861a`, jasper/crimson `#c73248`.
- Verdict colors tuned for light paper with dark glyphs or cream glyphs as contrast requires; keep all eleven classes distinct and preserve glyphs/labels.
- Board: warm chalk light square `#ecdfc9`, walnut dark square `#74573f`; board plate dark ink frame with paper ticks.
- Fonts: self-host Fraunces (OFL) for display headings; keep Geologica for UI sans; keep Martian Mono for micro labels/specs. Remove/retire Grenze Gotisch from active UI.

### Layout details

- Rail: 76px wide, fixed left, full height, dark ink surface. Top brand mark; below, four 64px square buttons stacked with 1px hairlines. Each shows custom line icon (22px) and tiny `01`..`04` index bottom-right. Active button fills with tab accent, icon flips to ink/cream for contrast, and a small paper notch marks it on the rail's right edge. Hover raises icon opacity; focus-visible ring is clear.
- Content offset by rail width on desktop; max width 1280px; generous gutters. Top header inside content with brand wordmark + tagline and engine status; no duplicate tab nav on desktop.
- Mobile dock: fixed bottom, 4 equal buttons, cream raised background, 1px top ink hairline, each with icon + 9px uppercase label; active uses accent bar on top and ink text. Body bottom padding ≥ 76px.
- Hero: smaller vertical footprint (clamp 18–28px top), display title 2.2–4rem in Fraunces, lead max 56ch, Specimen card with ink rule and 4 spec rows. Subtle background texture: original CSS repeating hairline "ledger" pattern or tiny registration crosses at low opacity, no copied artwork.
- Cards: `.panel`, `.rail`, `.load-panel`, `.moves-panel`, `.board-plate` restyled as warm paper cards with 1px ink hairline and 3px hard offset shadow in ink or accent; square corners. Pressed controls shift into shadow.
- Buttons: primary plaque fills with section accent and ink/cream text per contrast; secondary is transparent paper with 1px ink border. Keep cut-corner shapes out or replace with small print tabs / underline; ensure new shape language is not ryoku's cut-corner plaque.
- Badges: mineral discs remain but use light-theme colors; ensure glyph contrast; labels use ink.
- Iconography: all four rail icons and any new glyphs are simple original 24px line SVGs drawn for ChessLab.
- Motion: 120–200ms ease; underline/nav active transitions; respect `prefers-reduced-motion: reduce` (disable smooth scroll and transitions). 
- Drawers/modals: right-side paper sheet with ink hairline left edge and offset shadow; backdrop uses ink at 45% opacity; mobile becomes bottom sheet or full-height sheet.
- No copy of ryoku.dev/omp.sh wording, gradients, scanline canvases, brand marks, or SVG paths. Generic patterns such as numbered vertical navigation, hairline dividers, and editorial display typography are used in an original combination.

### Accessibility and contrast

- Text contrast ≥ 4.5:1 for body copy; large display text ≥ 3:1. Audit accent-on-paper and cream-on-accent combinations.
- Never use color alone for verdicts: pair color with glyph/label.
- All new controls keyboard reachable: drawer Esc close and focus return, mode switches `aria-pressed`, board squares reachable via existing react-chessboard patterns, palette buttons labelled.
- `aria-live` status for analysis/verification, puzzle feedback, copy feedback, save/delete archive notices.
- Touch targets ≥ 40px on mobile.

## 11. Error handling and edge cases

- Storage unavailable or IDB blocked: app still works; archive/deck panel shows a gentle notice that local saving is unavailable, and in-memory session state works.
- PGN unreadable: existing error path preserved.
- Analysis aborted by tab switch: no error toast; partial result discarded; engine queue recovers.
- Empty deck: explain how cards are created and link to Review.
- Empty archive: Progress drawer explains it needs analysed games.
- Missing `meta.you`: dashboard defaults to White; user can toggle.
- Re-analysing same game at a different depth/mode: archive updated; mistake card ID stable; SRS untouched.
- Deleting archive record: deck cards stay; Progress report recalculates from remaining games.
- Blunder drill item with no next move: resolve without punish stage.
- Lab invalid FEN: inline error, keep last valid position. Dragging in edit mode cannot create illegal king-less FEN; validate before committing.
- Clipboard write fails: show transient error and fall back to visible selectable text field.
- Verified mode on very short endgames/mates: nodes budget completes; candidate cap handles all matches; mate changes beyond cap still verified.
- Very long games: archive save writes once; weakness report caps 30 games; metrics linear.

## 12. Testing and verification

- Add dev dependencies `vitest`, `fake-indexeddb`; `npm test` runs `vitest run`.
- TDD: write failing tests first for each pure module, then implement.
  - `srs.test.js`: intervals, missed resets, new limit, daily counter, ordering, practice-all, extract filters, active/inactive merge.
  - `archive.test.js`: PGN hash stable, record build, mode metadata, playedAt ordering and date fallback.
  - `openings.test.js`: named detection threshold, fallbacks, summary grouping, first miss.
  - `metrics.test.js`: accuracy, phase split, ACPL cap/mate clamp, rating estimate null under 6 moves.
  - `motifs.test.js`: checkmate, missed mate, fork, pin, hanging piece, won material, promotion.
  - `blunderDrills.test.js`: safe/blunder classification, punish target from next entry, deterministic mix, answer evaluation.
  - `analyzer.test.js`: mock engine client; verified candidate selection, cap, mandatory mate-change/ mateInOne verification, second-pass reclassification/downgrade; progress stages.
  - `lab.test.js`: editor placement/move/remove, side to move, share hash parse/build, valid FEN guard.
  - `weakness.test.js`: axis formulas, null axes, 30-game cap, findings grouping/repeated positions, conversion.
  - `storage.test.js`: fake-indexeddb save/list/update/delete archive, settings merge, mistake upsert preserves SRS, review update, training stats.
- Browser E2E after `npm run build` with existing CDP setup at port 9222 and preview URL (may need restart preview server to serve latest dist if needed):
  - Review sample: auto archive save, deck cards created, opening label, metrics, motifs, settings drawer toggles persist after reload.
  - Archive reload: saved game appears after refresh; opening restores instantly without analysis progress; delete removes row.
  - Puzzles: today deck works; wrong then correct marks missed and schedules next day; first-try correct advances; Spot the Blunder safe/blunder + punish flow.
  - Verified mode: run on short PGN, see verify progress and verified mode label; archive stores it.
  - Progress drawer: weakness bars and openings show; drill first miss opens game and starts retry.
  - Lab: engine lines appear, move works, FEN edit places piece, Copy link/hash restores position on reload.
  - Visual/responsive: screenshots at 390, 768, 1024, 1440; no horizontal overflow; no console errors; warm paper theme verified.
- Acceptance gate: all unit tests pass, production build passes, E2E checks pass, no regression in Play Engine auto-review or existing keyboard shortcuts.

## 13. Delivery order (for planning)

1. Visual foundation: tokens, Scorebook shell, rail/dock, CSS audit (can follow core service work but needed before visual verification).
2. Storage + SRS + archive services and tests; wire archive save/open, mistake deck, settings.
3. Metrics, openings, motifs services + Review UI integrations.
4. Blunder drills + Puzzles modes; weakness report + Progress drawer.
5. Verified analysis engine refactor + UI.
6. Lab editor/analyser.
7. E2E verification + responsive polish.

## 14. Open items left to the builder

- Exact CSS values and font file sourcing details for Fraunces (download self-hosted OFL woff2) and any contrast tuning.
- Precise motif heuristics for pin/fork/hanging piece within chess.js 1.4 API; tests define expected behavior.
- Verified mode performance tuning (node budgets fixed by spec; UI wording can adapt).
- Details of responsive rail breakpoint and mobile dock safe-area spacing.
- Component split between GameReview and new drawer components; keep code readable.
- Whether to keep existing top-nav CSS as unused or remove during cleanup.
