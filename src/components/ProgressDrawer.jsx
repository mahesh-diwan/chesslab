import { useEffect, useRef, useState } from "react";
import { loadArchive, loadSettings, loadTrainingStat, saveSettings } from "../services/storage";
import { computeWeaknessReport } from "../services/weakness";
import { summariseOpenings } from "../services/openings";

const AXES = [
  { key: "tactics", label: "Tactics" },
  { key: "opening", label: "Opening" },
  { key: "endgame", label: "Endgame" },
  { key: "advantageConversion", label: "Advantage conversion" },
  { key: "resourcefulness", label: "Resourcefulness" },
];

function formatDate(ts) {
  if (!ts) return "—";
  try {
    return new Date(ts).toISOString().slice(0, 10);
  } catch {
    return "—";
  }
}

function formatPct(value) {
  return typeof value === "number" ? `${Math.round(value)}%` : "No data";
}

function Bar({ value }) {
  const pct = typeof value === "number" ? Math.max(0, Math.min(100, value)) : 0;
  return (
    <div
      aria-hidden="true"
      style={{
        height: 8,
        border: "1px solid var(--vein, #ccc)",
        background: "var(--field, #f3eee7)",
        position: "relative",
      }}
    >
      {typeof value === "number" && (
        <div
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            bottom: 0,
            width: `${pct}%`,
            background: "var(--accent, #1d1a16)",
            opacity: 0.82,
          }}
        />
      )}
    </div>
  );
}

export default function ProgressDrawer({ open, onClose, onTrainMistakes, onDrillFirstMiss }) {
  const closeRef = useRef(null);
  const restoreRef = useRef(null);
  const [side, setSide] = useState("w");
  const [archive, setArchive] = useState([]);
  const [blunderDrills, setBlunderDrills] = useState(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (!open) return;
    restoreRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    let alive = true;
    (async () => {
      try {
        const [games, drills, dashboard] = await Promise.all([
          loadArchive(),
          loadTrainingStat("blunderDrills"),
          loadSettings("dashboard"),
        ]);
        if (!alive) return;
        setArchive(Array.isArray(games) ? games : []);
        setBlunderDrills(drills && typeof drills === "object" ? drills : null);

        const savedSide = dashboard?.side === "b" || dashboard?.side === "w" ? dashboard.side : null;
        let nextSide = savedSide;
        if (!nextSide) {
          const latestPlay = (Array.isArray(games) ? games : []).find((g) => g?.source === "play-engine" && (g?.meta?.you === "w" || g?.meta?.you === "b"));
          nextSide = latestPlay?.meta?.you === "b" ? "b" : "w";
        }
        setSide(nextSide);
        setLoaded(true);
      } catch {
        if (!alive) return;
        setArchive([]);
        setBlunderDrills(null);
        setLoaded(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const id = window.requestAnimationFrame(() => {
      closeRef.current?.focus?.();
    });
    return () => window.cancelAnimationFrame(id);
  }, [open, loaded]);

  useEffect(() => {
    if (open) return;
    const target = restoreRef.current;
    if (target && typeof target.focus === "function") {
      target.focus();
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose?.();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const report = computeWeaknessReport(archive, side, { blunderDrills });
  const openings = summariseOpenings(archive, side);
  const blunderStat = report.blunderStat;
  const blunderPct = blunderStat && blunderStat.attempted > 0
    ? Math.round((100 * blunderStat.correct) / blunderStat.attempted)
    : null;

  async function chooseSide(nextSide) {
    const normalized = nextSide === "b" ? "b" : "w";
    setSide(normalized);
    try {
      await saveSettings("dashboard", { side: normalized });
    } catch {
      // keep UI usable even if persistence fails
    }
  }

  return (
    <div
      className="shortcut-overlay shortcut-overlay--drawer"
      role="dialog"
      aria-modal="true"
      aria-label="Progress"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <aside className="shortcut-sheet shortcut-sheet--drawer">
        <div className="panel-head">
          <span className="micro">Progress</span>
          <button
            ref={closeRef}
            type="button"
            className="shortcut-close"
            onClick={onClose}
            aria-label="Close progress"
          >
            Close
          </button>
        </div>

        <div style={{ display: "grid", gap: "1rem" }}>
          <div>
            <div className="micro" style={{ marginBottom: "0.35rem" }}>Side</div>
            <div className="segmented segmented--sm" role="group" aria-label="Dashboard side">
              {[
                { id: "w", label: "White" },
                { id: "b", label: "Black" },
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={side === opt.id ? "is-active" : ""}
                  aria-pressed={side === opt.id}
                  onClick={() => chooseSide(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <section aria-label="Weakness report">
            <div className="panel-head" style={{ marginBottom: "0.5rem" }}>
              <span className="micro">Weakness report</span>
              <span className="panel-head__meta">{report.games} games</span>
            </div>

            {report.games === 0 ? (
              <p className="note">No saved games yet. Analyse a game to build your progress report.</p>
            ) : (
              <div style={{ display: "grid", gap: "0.65rem" }}>
                {AXES.map((axis) => {
                  const value = report.axes?.[axis.key] ?? null;
                  return (
                    <div key={axis.key} style={{ display: "grid", gap: "0.2rem" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", gap: "0.75rem", fontSize: "0.85rem" }}>
                        <span>{axis.label}</span>
                        <span style={{ color: "var(--ink-muted, #555)" }}>
                          {typeof value === "number" ? `${value}` : "No data"}
                        </span>
                      </div>
                      <Bar value={value} />
                    </div>
                  );
                })}

                {blunderStat && (
                  <p className="note" style={{ margin: 0 }}>
                    Blunder spot accuracy: {blunderStat.correct}/{blunderStat.attempted} correct ({blunderPct}%).
                  </p>
                )}

                <p className="note" style={{ margin: 0 }}>
                  A local observation from your saved games, not a rating.
                </p>

                <div>
                  <div className="micro" style={{ marginBottom: "0.35rem" }}>Findings</div>
                  {report.findings.length === 0 ? (
                    <p className="note" style={{ margin: 0 }}>No repeated mistake pattern yet.</p>
                  ) : (
                    <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "grid", gap: "0.65rem" }}>
                      {report.findings.map((finding) => (
                        <li
                          key={`${finding.label}-${finding.count}-${finding.games}`}
                          style={{ padding: "0.65rem 0", borderTop: "1px solid var(--vein-soft, #ddd)" }}
                        >
                          <div style={{ display: "flex", justifyContent: "space-between", gap: "0.75rem", alignItems: "baseline" }}>
                            <strong style={{ fontSize: "0.92rem" }}>{finding.label}</strong>
                            <span style={{ fontSize: "0.78rem", color: "var(--ink-muted, #555)" }}>
                              {finding.count} {finding.count === 1 ? "time" : "times"} · {finding.games} {finding.games === 1 ? "game" : "games"} · avg loss {Number(finding.avgLoss).toFixed(1)}
                            </span>
                          </div>
                          <p className="note" style={{ margin: "0.25rem 0 0" }}>{finding.advice}</p>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div>
                  <button
                    type="button"
                    className="plaque plaque--line plaque--sm"
                    onClick={() => {
                      onTrainMistakes?.();
                      onClose?.();
                    }}
                  >
                    Train mistakes
                  </button>
                </div>
              </div>
            )}
          </section>

          <section aria-label="Your openings">
            <div className="panel-head" style={{ marginBottom: "0.5rem" }}>
              <span className="micro">Your openings</span>
              <span className="panel-head__meta">{openings.length}</span>
            </div>

            {openings.length === 0 ? (
              <p className="note">No opening data yet. Saved reviewed games will appear here.</p>
            ) : (
              <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "grid", gap: "0.6rem" }}>
                {openings.map((opening) => (
                  <li
                    key={opening.name}
                    style={{ padding: "0.65rem 0", borderTop: "1px solid var(--vein-soft, #ddd)", display: "grid", gap: "0.35rem" }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", gap: "0.75rem", alignItems: "baseline" }}>
                      <strong style={{ fontSize: "0.92rem" }}>{opening.name}</strong>
                      <span style={{ fontSize: "0.78rem", color: "var(--ink-muted, #555)" }}>
                        {opening.count} {opening.count === 1 ? "game" : "games"}
                      </span>
                    </div>
                    <div style={{ display: "flex", gap: "0.8rem", flexWrap: "wrap", fontSize: "0.78rem", color: "var(--ink-muted, #555)" }}>
                      <span>Avg accuracy {formatPct(opening.avgAccuracy)}</span>
                      <span>Mistakes {opening.mistakes}</span>
                      <span>Latest {formatDate(opening.latestPlayedAt)}</span>
                    </div>
                    <div>
                      <button
                        type="button"
                        className="plaque plaque--line plaque--sm"
                        disabled={!opening.firstMiss?.gameId}
                        onClick={() => {
                          if (!opening.firstMiss?.gameId) return;
                          onDrillFirstMiss?.(opening.firstMiss.gameId, opening.firstMiss.ply);
                        }}
                      >
                        Drill first miss
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </aside>
    </div>
  );
}
