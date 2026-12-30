export const BOARD_STYLE = {
  darkSquareStyle: { backgroundColor: "var(--sq-dark)" },
  lightSquareStyle: { backgroundColor: "var(--sq-light)" },
  darkSquareNotationStyle: { color: "var(--sq-light)" },
  lightSquareNotationStyle: { color: "var(--sq-dark)" },
  boardStyle: { borderRadius: 0 },
};

export const CLASS_COLORS = {
  Brilliant: "var(--brilliant)",
  Great: "var(--great)",
  Best: "var(--best)",
  Excellent: "var(--excellent)",
  Good: "var(--good)",
  Tricky: "var(--tricky)",
  Book: "var(--book)",
  Inaccuracy: "var(--inaccuracy)",
  Mistake: "var(--mistake)",
  Miss: "var(--miss)",
  Blunder: "var(--blunder)",
  Forced: "var(--forced)",
};

export const CLASS_META = {
  Brilliant: {
    glyph: "!!",
    label: "Brilliant",
    note: "A sound sacrifice. You offered material and kept the advantage.",
  },
  Great: {
    glyph: "!",
    label: "Great",
    note: "A big moment. Mate, material, or the only good move, found.",
  },
  Best: {
    glyph: "★",
    label: "Best",
    note: "The engine's top choice. Exactly right.",
  },
  Excellent: {
    glyph: "✓",
    label: "Excellent",
    note: "Nearly perfect. Practically as strong as the best move.",
  },
  Good: {
    glyph: "✓",
    label: "Good",
    note: "A solid move. The position stays on course.",
  },
  Tricky: {
    glyph: "!?",
    label: "Tricky",
    note: "A tricky move. It sets a hard problem, even if not perfect.",
  },
  Book: {
    glyph: "▤",
    label: "Book",
    note: "A known opening move from theory. You followed the book.",
  },
  Inaccuracy: {
    glyph: "?!",
    label: "Inaccuracy",
    note: "A small slip. A sharper move was on the board.",
  },
  Mistake: {
    glyph: "?",
    label: "Mistake",
    note: "This gives ground. The opponent gets a clearer edge.",
  },
  Miss: {
    glyph: "✕",
    label: "Miss",
    note: "A winning chance went by. The killer move was there.",
  },
  Blunder: {
    glyph: "??",
    label: "Blunder",
    note: "A costly error. The evaluation swung hard the other way.",
  },
  Forced: {
    glyph: "=",
    label: "Forced",
    note: "Only one legal move. Nothing to decide here.",
  },
};
