import { useEffect, useRef } from "react";

const DELAYS = [
  { value: 400, label: "400 ms" },
  { value: 850, label: "850 ms" },
  { value: 1400, label: "1400 ms" },
];

export default function ReviewSettings({ settings, onChange, onClose }) {
  const closeRef = useRef(null);

  useEffect(() => {
    closeRef.current?.focus?.();
  }, []);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose?.();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const s = settings ?? {};

  return (
    <div
      className="shortcut-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Review settings"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div className="shortcut-sheet" style={{ maxWidth: 520 }}>
        <div className="panel-head">
          <span className="micro">Review settings</span>
          <button
            ref={closeRef}
            type="button"
            className="shortcut-close"
            onClick={onClose}
            aria-label="Close settings"
          >
            Close
          </button>
        </div>

        <div style={{ display: "grid", gap: "0.9rem" }}>
          <label style={{ display: "flex", justifyContent: "space-between", gap: "1rem", alignItems: "center" }}>
            <span>Show best-move arrow</span>
            <input
              type="checkbox"
              checked={Boolean(s.showBestArrow)}
              onChange={(e) => onChange?.({ showBestArrow: e.target.checked })}
            />
          </label>

          <label style={{ display: "flex", justifyContent: "space-between", gap: "1rem", alignItems: "center" }}>
            <span>Show class on board</span>
            <input
              type="checkbox"
              checked={Boolean(s.showClassOnBoard)}
              onChange={(e) => onChange?.({ showClassOnBoard: e.target.checked })}
            />
          </label>

          <label style={{ display: "flex", justifyContent: "space-between", gap: "1rem", alignItems: "center" }}>
            <span>Show motif notes</span>
            <input
              type="checkbox"
              checked={Boolean(s.showMotifNotes)}
              onChange={(e) => onChange?.({ showMotifNotes: e.target.checked })}
            />
          </label>

          <label style={{ display: "flex", justifyContent: "space-between", gap: "1rem", alignItems: "center" }}>
            <span>Flip board by default</span>
            <input
              type="checkbox"
              checked={Boolean(s.flipDefault)}
              onChange={(e) => onChange?.({ flipDefault: e.target.checked })}
            />
          </label>

          <div>
            <div className="micro" style={{ marginBottom: "0.35rem" }}>Key-move side</div>
            <div className="segmented segmented--sm" role="group" aria-label="Key move side">
              {[
                { id: "both", label: "Both" },
                { id: "w", label: "White" },
                { id: "b", label: "Black" },
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={s.keySide === opt.id ? "is-active" : ""}
                  aria-pressed={s.keySide === opt.id}
                  onClick={() => onChange?.({ keySide: opt.id })}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="micro" style={{ marginBottom: "0.35rem" }}>Autoplay delay</div>
            <div className="segmented segmented--sm" role="group" aria-label="Autoplay delay">
              {DELAYS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={Number(s.autoplayDelayMs) === opt.value ? "is-active" : ""}
                  aria-pressed={Number(s.autoplayDelayMs) === opt.value}
                  onClick={() => onChange?.({ autoplayDelayMs: opt.value })}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
