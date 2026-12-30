// Opening book names, detection, and per-opening archive summaries.
import { computeGameMetrics } from "./metrics.js";

export const OPENING_BOOK = [
  {
    name: "Italian Game",
    line: "e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6 d4 exd4 cxd4 Bb4+ Nc3 Nxe4 O-O".split(" "),
  },
  {
    name: "Ruy Lopez",
    line: "e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6 c3 O-O".split(" "),
  },
  {
    name: "Sicilian Defence: Najdorf",
    line: "e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Be3 e5 Nb3 Be6 f3 Be7".split(" "),
  },
  {
    name: "Sicilian Defence: Open",
    line: "e4 c5 Nf3 Nc6 d4 cxd4 Nxd4 Nf6 Nc3 e5 Ndb5 d6 Bg5 a6 Na3 b5".split(" "),
  },
  {
    name: "French Defence",
    line: "e4 e6 d4 d5 Nc3 Nf6 e5 Nfd7 f4 c5 Nf3 Nc6 Be3 Qb6".split(" "),
  },
  {
    name: "Caro-Kann Defence",
    line: "e4 c6 d4 d5 Nc3 dxe4 Nxe4 Bf5 Ng3 Bg6 h4 h6 Nf3 Nd7 h5 Bh7 Bd3 Bxd3 Qxd3 e6".split(" "),
  },
  {
    name: "Queen's Gambit Declined",
    line: "d4 d5 c4 e6 Nc3 Nf6 Bg5 Be7 e3 O-O Nf3 h6 Bh4 b6".split(" "),
  },
  {
    name: "Queen's Gambit Accepted",
    line: "d4 d5 c4 dxc4 Nf3 Nf6 e3 e6 Bxc4 c5 O-O a6".split(" "),
  },
  {
    name: "Slav Defence",
    line: "d4 d5 c4 c6 Nf3 Nf6 Nc3 dxc4 a4 Bf5 e3 e6 Bxc4 Bb4 O-O Nbd7".split(" "),
  },
  {
    name: "London System",
    line: "d4 d5 Bf4 Nf6 e3 c5 c3 Nc6 Nd2 e6 Ngf3 Bd6 Bg3 O-O".split(" "),
  },
  {
    name: "King's Indian Defence",
    line: "d4 Nf6 c4 g6 Nc3 Bg7 e4 d6 Nf3 O-O Be2 e5 O-O Nc6 d5 Ne7".split(" "),
  },
  {
    name: "Nimzo-Indian Defence",
    line: "d4 Nf6 c4 e6 Nc3 Bb4 e3 O-O Bd3 d5 Nf3 c5 O-O Nc6".split(" "),
  },
  {
    name: "English Opening",
    line: "c4 e5 Nc3 Nf6 g3 d5 cxd5 Nxd5 Bg2 Nb6 Nf3 Nc6 O-O Be7".split(" "),
  },
  {
    name: "Réti Opening",
    line: "Nf3 d5 c4 e6 g3 Nf6 Bg2 Be7 O-O O-O b3 c5".split(" "),
  },
  {
    name: "King's Indian Attack",
    line: "g3 d5 Bg2 e5 d3 Nf6 Nf3 Nc6 O-O Be7".split(" "),
  },
  {
    name: "Nimzo-Larsen Attack",
    line: "b3 d5 Bb2 Nf6 e3 e6 Bb5+ Bd7 Bxd7+ Qxd7 Nf3 Nc6 O-O Bd6".split(" "),
  },
  {
    name: "Bird Opening",
    line: "f4 d5 Nf3 g6 e3 Bg7 Be2 Nf6 O-O O-O".split(" "),
  },
  {
    name: "Dunst Opening",
    line: "Nc3 d5 d4 Nf6 Bg5 e6 e4 Be7 e5 Nfd7".split(" "),
  },
];

/* Raw SAN line arrays, kept for analyzer's Book-move detection. */
export const OPENING_LINES = OPENING_BOOK.map((entry) => entry.line);

const MIN_MATCH_PLIES = 6;

const FIRST_MOVE_FALLBACK = {
  e4: "King's Pawn Opening",
  d4: "Queen's Pawn Opening",
  c4: "English Opening",
  Nf3: "Réti Opening",
  g3: "King's Indian Attack",
  b3: "Nimzo-Larsen Attack",
  f4: "Bird Opening",
  Nc3: "Dunst Opening",
};

/*
 * A named line wins when at least 6 plies (or the whole shorter line) match.
 * Among those, the longest matching prefix wins. Otherwise fall back on
 * White's first move.
 */
export function detectOpening(sans) {
  if (!Array.isArray(sans) || sans.length === 0) return "Unknown Opening";

  let bestName = null;
  let bestPrefix = -1;
  for (const entry of OPENING_BOOK) {
    const required = Math.min(MIN_MATCH_PLIES, entry.line.length);
    if (sans.length < required) continue;
    let prefix = 0;
    while (
      prefix < sans.length &&
      prefix < entry.line.length &&
      sans[prefix] === entry.line[prefix]
    ) {
      prefix += 1;
    }
    if (prefix >= required && prefix > bestPrefix) {
      bestPrefix = prefix;
      bestName = entry.name;
    }
  }
  if (bestName) return bestName;

  return FIRST_MOVE_FALLBACK[sans[0]] ?? "Uncommon Opening";
}

const BAD_CLASSIFICATIONS = new Set(["Mistake", "Miss", "Blunder"]);

function compareGames(a, b) {
  const playedA = a?.playedAt ?? a?.createdAt ?? 0;
  const playedB = b?.playedAt ?? b?.createdAt ?? 0;
  if (playedB !== playedA) return playedB - playedA;
  const createdA = a?.createdAt ?? 0;
  const createdB = b?.createdAt ?? 0;
  if (createdB !== createdA) return createdB - createdA;
  const idA = String(a?.id ?? "");
  const idB = String(b?.id ?? "");
  if (idA < idB) return -1;
  if (idA > idB) return 1;
  return 0;
}

/*
 * Group sorted archive games by opening name for one side. Games where the
 * focus side made no moves still count toward the group, but are excluded
 * from the accuracy average. firstMiss is the earliest bad ply in the newest
 * game that has one.
 */
export function summariseOpenings(games, focusSide = "w") {
  const side = focusSide === "b" ? "b" : "w";
  const sorted = [...(Array.isArray(games) ? games : [])].sort(compareGames);
  const groups = new Map();

  for (const game of sorted) {
    if (!game) continue;
    const analysis = Array.isArray(game.analysis) ? game.analysis : [];
    const sans = analysis
      .map((entry) => entry?.san)
      .filter((san) => typeof san === "string");
    const name =
      game.opening ||
      detectOpening(sans) ||
      "Unknown Opening";

    let group = groups.get(name);
    if (!group) {
      group = {
        name,
        count: 0,
        games: [],
        mistakes: 0,
        accuracySum: 0,
        accuracyCount: 0,
        latestPlayedAt: null,
        firstMiss: null,
      };
      groups.set(name, group);
    }

    group.count += 1;
    group.games.push(game.id);

    const playedAt = game.playedAt ?? game.createdAt ?? null;
    if (
      typeof playedAt === "number" &&
      (group.latestPlayedAt === null || playedAt > group.latestPlayedAt)
    ) {
      group.latestPlayedAt = playedAt;
    }

    const sideMetrics = computeGameMetrics(analysis).bySide[side];
    if (sideMetrics.accuracy != null) {
      group.accuracySum += sideMetrics.accuracy;
      group.accuracyCount += 1;
    }

    analysis.forEach((entry, ply) => {
      if (
        entry &&
        entry.color === side &&
        BAD_CLASSIFICATIONS.has(entry.classification)
      ) {
        group.mistakes += 1;
        if (!group.firstMiss) {
          group.firstMiss = { gameId: game.id, ply };
        }
      }
    });
  }

  return [...groups.values()]
    .map((group) => ({
      name: group.name,
      count: group.count,
      avgAccuracy:
        group.accuracyCount > 0
          ? group.accuracySum / group.accuracyCount
          : null,
      mistakes: group.mistakes,
      latestPlayedAt: group.latestPlayedAt,
      games: group.games,
      firstMiss: group.firstMiss,
    }))
    .sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      if (a.name < b.name) return -1;
      if (a.name > b.name) return 1;
      return 0;
    });
}
