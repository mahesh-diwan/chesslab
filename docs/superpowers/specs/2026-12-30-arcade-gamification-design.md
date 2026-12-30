# Arcade Gamification Design

## Intent
Make ChessLab feel like an arcade/RPG training loop while keeping analysis quality and board readability. User chose full gamification (A).

## Goals
- Apply Arcade/RPG visual theme across Review/Puzzles/Play/Lab.
- Add real local gamification: XP, level, streak, daily quest, boss-mistake framing, small HP/retry flavor.
- Reward training actions: analyze/review, solve puzzle, retry mistake, complete play game.
- Keep mobile-compact Direction A layout.

## Non-goals
- No backend/accounts/leaderboards.
- No noisy animations that block board interaction.
- No Lab fake XP for passive edits.

## Constraints
- Local-first, existing storage patterns (`src/services/storage.js`).
- Dark readable board; neon/glow as accents only.
- Preserve existing handlers/logic/tests.

## Approach
- Add `src/services/gamification.js` (pure state transitions) + storage key.
- Add shell HUD in `App.jsx` (LVL/XP/streak/quest).
- Theme via CSS variables/classes in `App.css`; minimal component markup changes.
- Puzzles: boss card + XP/streak/quest updates on correct/retry; due count shown.
- Review: mission card (blunders/mistakes to fix) + Retry/Next CTA gives XP event hooks.
- Play: result/arena card, XP on game completion and review handoff.
- Lab: same skin only.

## Calls
- XP rules: +10 correct puzzle, +20 fix reviewed mistake retry success, +15 game analyzed, +10 game completed vs engine. Level every 200 XP.
- Daily quest: “Fix 3 mistakes” (puzzle correct or review retry success), resets local day.
- Streak: increments on day with any training action; no retroactive calc.
