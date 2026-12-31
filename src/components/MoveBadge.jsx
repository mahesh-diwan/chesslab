import { CLASS_COLORS, CLASS_META } from "../boardTheme";

/*
 * Chess.com-style classification icon: a solid mineral disc with the move
 * verdict glyph, sized sm / md / lg. `showLabel` appends the verdict word.
 */
export default function MoveBadge({
  classification,
  label = null,
  size = "md",
  showLabel = false,
}) {
  const meta = CLASS_META[classification];
  if (!meta) return null;
  const color = CLASS_COLORS[classification] ?? "var(--ink-muted)";
  const displayLabel = label ?? meta.label;

  return (
    <span
      className={`badge badge--${size}${showLabel ? " badge--labeled" : ""}`}
      style={{ "--badge": color }}
      title={displayLabel}
    >
      <span className="badge__dot" aria-hidden="true">
        {meta.glyph}
      </span>
      {showLabel ? (
        <span className="badge__label">{displayLabel}</span>
      ) : (
        <span className="sr-only">{displayLabel}</span>
      )}
    </span>
  );
}
