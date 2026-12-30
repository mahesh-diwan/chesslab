# Arcade Gamification Implementation Plan

> **For agentic workers:** REQUIRED: Use superpowers:subagent-driven-development.

**Goal:** Add Arcade/RPG theme + real local gamification across ChessLab.

**Architecture:** Pure gamification service + storage key + small UI hooks in tabs. CSS-driven arcade skin.

**Tech Stack:** React, Vite, Vitest, localStorage.

---

## Chunk 1: State/service

### Task 1: Gamification service + tests
**Files:**
- Create: `src/services/gamification.js`
- Create: `src/services/gamification.test.js`
- Modify: `src/services/storage.js`

- Define default state: `{ xp, level, streakDays, lastActiveDay, quest: { day, id, label, target, progress, rewardXp, claimed }, stats }`
- Implement pure helpers: `defaultGamificationState`, `applyGamificationEvent(state, event, now)`, `levelForXp`, `questProgress`.
- Events: `puzzle_correct`, `puzzle_wrong`, `mistake_retry_correct`, `game_analyzed`, `game_completed`.
- Daily reset by local day key; streak update on first active day.
- Storage load/save.
- Tests for XP/level, quest progress/reset, streak.

### Task 2: Shell HUD
**Files:**
- Modify: `src/App.jsx`
- Modify: `src/App.css`

- Load/save gamification state.
- Pass `gamification` + `onGameEvent`/dispatch prop to tabs.
- Add HUD row/cards: LVL, XP, streak, daily quest bar.

## Chunk 2: Tabs

### Task 3: Puzzles gamification
**Files:**
- Modify: `src/components/ChessPuzzel.jsx`

- Boss/quest framing card.
- On correct answer / solved blunder emit events; on wrong emit `puzzle_wrong` (HP flavor only, no XP loss).
- Show reward text (+XP).

### Task 4: Review gamification
**Files:**
- Modify: `src/components/GameReview.jsx`

- Mission card (blunders/mistakes count).
- Emit `game_analyzed` after analysis success (once per analysis run).
- Emit `mistake_retry_correct` when retry solved.

### Task 5: Play gamification
**Files:**
- Modify: `src/components/PlayEngine.jsx`

- Arena/result card. Emit `game_completed` on game over once.

## Chunk 3: Arcade skin

### Task 6: CSS theme
**Files:**
- Modify: `src/App.css`

- Arcade tokens (neon green/magenta/purple), glow borders, HUD bars, quest/boss cards, CTA button style.
- Keep board colors readable.
- Mobile compact preserved.

### Task 7: Verify
- Run: `npm test`
- Run: `npm run build`
