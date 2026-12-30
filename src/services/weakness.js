// Recurring weakness report over the last 30 archived games for one side.
import { sortArchive } from "./archive.js";
import {
  clamp,
  cpToWinRate,
  moveAccuracy,
  computeGameMetrics,
} from "./metrics.js";
import { detectMoveMotifs } from "./motifs.js";

const WINDOW_SIZE = 30;
const BAD_CLASSES = new Set(["Mistake", "Miss", "Blunder"]);
const ADVANTAGE_WIN_RATE = 65;
const LOW_WIN_RATE = 40;

const ADVICE = {
  "Missed mate": "When a mate is there, check every forcing move before you play.",
  "Allowed a fork": "Before you move, look for the reply that forks two of your pieces.",
  "Hanging piece": "Scan for loose pieces after every move — yours and your opponent's.",
  Pin: "Check the pin lines before moving a pinned piece or blocking the ray.",
  Promotion: "Push passed pawns with purpose; a promotion ends games.",
  "Only move": "In sharp positions, pause and find the one move that holds.",
  "Other mistakes": "Review these positions and ask what the engine saw that you missed.",
};

const REPEATED_ADVICE =
  "You have missed this position before — drill it until it is automatic.";

const MOTIF_LABELS = [
  ["checkmate", "Missed mate"],
  ["fork", "Allowed a fork"],
  ["hangingPiece", "Hanging piece"],
  ["pin", "Pin"],
  ["promotion", "Promotion"],
  ["onlyMove", "Only move"],
];

function sideWinRate(evalCp, side) {
  const white = cpToWinRate(evalCp);
  return side === "w" ? white : 100 - white;
}

function moveWinRateLoss(entry) {
  if (Number.isFinite(entry.winRateLoss)) {
    return Math.max(0, entry.winRateLoss);
  }
  const side = entry.color === "b" ? "b" : "w";
  const before = Number.isFinite(entry.evalBefore) ? entry.evalBefore : 0;
  const after = Number.isFinite(entry.evalAfter) ? entry.evalAfter : 0;
  return Math.max(0, sideWinRate(before, side) - sideWinRate(after, side));
}

function classifyBadMove(entry) {
  if (
    typeof entry.mateInOne === "string" &&
    entry.mateInOne &&
    entry.san !== entry.mateInOne
  ) {
    return "Missed mate";
  }
  if (typeof entry.fenBefore !== "string") return "Other mistakes";
  if (typeof entry.bestMove !== "string" || !entry.bestMove.trim()) {
    return "Other mistakes";
  }
  let motifs = [];
  try {
    motifs = detectMoveMotifs(entry.fenBefore, entry.bestMove, {
      onlyMoveGap: entry.onlyMoveGap,
    });
  } catch {
    motifs = [];
  }
  for (const [key, label] of MOTIF_LABELS) {
    if (motifs.includes(key)) return label;
  }
  return "Other mistakes";
}

function positionKey(fen) {
  if (typeof fen !== "string") return null;
  const parts = fen.trim().split(/\s+/);
  if (parts.length < 4) return null;
  return parts.slice(0, 4).join(" ");
}

function addFinding(map, label, gameKey, loss) {
  let item = map.get(label);
  if (!item) {
    item = { label, count: 0, games: new Set(), lossSum: 0 };
    map.set(label, item);
  }
  item.count += 1;
  item.games.add(gameKey);
  item.lossSum += loss;
}

function addPosition(map, key, gameKey, loss) {
  let item = map.get(key);
  if (!item) {
    item = { count: 0, games: new Set(), lossSum: 0 };
    map.set(key, item);
  }
  item.count += 1;
  item.games.add(gameKey);
  item.lossSum += loss;
}

export function computeWeaknessReport(games, focusSide = "w", training = null) {
  const side = focusSide === "b" ? "b" : "w";
  const windowGames = sortArchive(Array.isArray(games) ? games : [])
    .slice(0, WINDOW_SIZE)
    .filter(
      (game) =>
        Array.isArray(game?.analysis) &&
        game.analysis.some((entry) => entry && entry.color === side),
    );

  let moves = 0;
  let inaccuracies = 0;
  let mistakes = 0;
  let misses = 0;
  let blunders = 0;
  let openingSum = 0;
  let openingCount = 0;
  let endgameSum = 0;
  let endgameCount = 0;
  let resourceSum = 0;
  let resourceCount = 0;
  let advantageGames = 0;
  let advantageWins = 0;
  const findingMap = new Map();
  const positionMap = new Map();

  windowGames.forEach((game, index) => {
    const gameKey = game.id ?? `__game-${index}`;
    const analysis = game.analysis;
    const metrics = computeGameMetrics(analysis).bySide[side];

    const openingAccuracy = metrics.phases.opening.accuracy;
    if (openingAccuracy != null) {
      openingSum += openingAccuracy;
      openingCount += 1;
    }
    const endgameAccuracy = metrics.phases.endgame.accuracy;
    if (endgameAccuracy != null) {
      endgameSum += endgameAccuracy;
      endgameCount += 1;
    }

    let reachedAdvantage = false;
    for (const entry of analysis) {
      if (!entry) continue;
      for (const evalCp of [entry.evalBefore, entry.evalAfter]) {
        if (!Number.isFinite(evalCp)) continue;
        if (sideWinRate(evalCp, side) >= ADVANTAGE_WIN_RATE) {
          reachedAdvantage = true;
          break;
        }
      }
      if (reachedAdvantage) break;
    }
    if (reachedAdvantage) {
      advantageGames += 1;
      const result = game.meta?.result;
      const won =
        (side === "w" && result === "1-0") ||
        (side === "b" && result === "0-1");
      if (won) advantageWins += 1;
    }

    for (const entry of analysis) {
      if (!entry || entry.color !== side) continue;
      moves += 1;
      switch (entry.classification) {
        case "Inaccuracy":
          inaccuracies += 1;
          break;
        case "Mistake":
          mistakes += 1;
          break;
        case "Miss":
          misses += 1;
          break;
        case "Blunder":
          blunders += 1;
          break;
        default:
          break;
      }

      const evalBefore = Number.isFinite(entry.evalBefore)
        ? entry.evalBefore
        : 0;
      if (sideWinRate(evalBefore, side) < LOW_WIN_RATE) {
        resourceSum += moveAccuracy(moveWinRateLoss(entry));
        resourceCount += 1;
      }

      if (!BAD_CLASSES.has(entry.classification)) continue;
      const loss = moveWinRateLoss(entry);
      const label = classifyBadMove(entry);
      addFinding(findingMap, label, gameKey, loss);
      const key = positionKey(entry.fenBefore);
      if (key) addPosition(positionMap, key, gameKey, loss);
    }
  });

  const findings = [];
  for (const item of findingMap.values()) {
    findings.push({
      label: item.label,
      count: item.count,
      games: item.games.size,
      avgLoss: item.lossSum / item.count,
      advice: ADVICE[item.label] ?? ADVICE["Other mistakes"],
    });
  }
  for (const item of positionMap.values()) {
    if (item.games.size < 2) continue;
    findings.push({
      label: "Repeated position",
      count: item.count,
      games: item.games.size,
      avgLoss: item.lossSum / item.count,
      advice: REPEATED_ADVICE,
    });
  }
  findings.sort((a, b) => b.count - a.count || b.avgLoss - a.avgLoss);

  const weighted =
    0.3 * inaccuracies + mistakes + 1.5 * misses + 2 * blunders;
  const tactics =
    moves > 0
      ? Math.round(100 * (1 - clamp(weighted / Math.max(1, moves), 0, 1)))
      : null;
  const opening =
    openingCount > 0 ? Math.round(openingSum / openingCount) : null;
  const endgame =
    endgameCount > 0 ? Math.round(endgameSum / endgameCount) : null;
  const advantageConversion =
    advantageGames > 0
      ? Math.round((100 * advantageWins) / advantageGames)
      : null;
  const resourcefulness =
    resourceCount > 0 ? Math.round(resourceSum / resourceCount) : null;

  const rawStat =
    training && typeof training === "object" ? training.blunderDrills : null;
  const attempted = Number(rawStat?.attempted) || 0;
  const correct = Number(rawStat?.correct) || 0;
  const blunderStat = attempted > 0 ? { attempted, correct } : null;

  return {
    games: windowGames.length,
    side,
    axes: {
      tactics,
      opening,
      endgame,
      advantageConversion,
      resourcefulness,
    },
    findings: findings.slice(0, 3),
    blunderStat,
  };
}
