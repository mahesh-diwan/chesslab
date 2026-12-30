# Testing

## Levels

- **Unit (Vitest, node):** pure services — `srs`, `storage` (fake-indexeddb), `archive`, `openings`, `metrics`, `motifs`, `blunderDrills`, `weakness`, `lab`, `analyzer`.
- **Integration/manual (CDP + Vite preview):** Review/Puzzles/Play/Lab tab flows, engine worker, board drag/drop, drawers, archive persistence.
- **E2E smoke (CDP):** critical journeys only — sample review analyze, next mistake/retry/explore, settings/progress, puzzles spot-blunder, play difficulty/move, lab edit/analyse, mobile overflow.

## Commands

- Smoke/full unit: `npm test`
- Build: `npm run build`
- Preview (for CDP): `npm run preview -- --host 127.0.0.1 --port 4173`

## Smoke checklist (manual/CDP)

- Review: load sample, analysis completes, opening/metrics/verdict visible, next mistake, retry, explore toggle, settings opens, progress opens, archive row loads.
- Puzzles: mistake deck renders, Spot the blunder shows Safe/Blunder prompt.
- Play: board renders, side/difficulty stepper works, move plays sound, game can be reviewed.
- Lab: analyse lines load, edit palette works, FEN copy/hash restore.
- Mobile: no horizontal overflow at 390px width.

## Not worth automated E2E now

- Full drag/drop chess move correctness across every browser (covered by manual smoke + chess.js rules).
- Stockfish depth/nodes determinism across hardware.
- Audio playback (browser gesture policy; code paths exercised by move handlers).
