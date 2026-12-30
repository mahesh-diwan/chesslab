const base = {
  width: 24,
  height: 24,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.5,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": "true",
};

export function IconReview() {
  return (
    <svg {...base}>
      <rect x="3.5" y="3.5" width="17" height="17" />
      <path d="M8 8h2v2H8zM14 8h2v2h-2zM8 14h2v2H8zM14 14l1.5 1.5L18 13" />
      <path d="M12 3.5v17M3.5 12h17" opacity=".35" />
    </svg>
  );
}

export function IconPuzzles() {
  return (
    <svg {...base}>
      <path d="M9 4.5h2.2a1.8 1.8 0 1 1 3.6 0H17a1 1 0 0 1 1 1v2.2a1.8 1.8 0 1 1 0 3.6V14a1 1 0 0 1-1 1h-2.8" />
      <path d="M14.2 15v2a2.5 2.5 0 0 1-2.5 2.5H5.5a1 1 0 0 1-1-1v-6.2a1.8 1.8 0 1 0 0-3.6V6.5a1 1 0 0 1 1-1H9" />
      <circle cx="10" cy="13" r="1.2" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconPlay() {
  return (
    <svg {...base}>
      <path d="M7 4.5h4l1 2.5 3 .5-1.5 2.5 1 2.5-2.5 1.5V18l2 1.5H6.5L8 18v-2.5L5.5 13l1-3L5 7.5 7 7z" />
      <path d="M9 7.5h1.5" />
    </svg>
  );
}

export function IconLab() {
  return (
    <svg {...base}>
      <path d="M9 3.5h6" />
      <path d="M10 3.5v5l-4.2 7.2A2 2 0 0 0 7.5 18.5h9a2 2 0 0 0 1.7-2.8L14 8.5v-5" />
      <path d="M8.2 13h7.6" />
      <circle cx="10.5" cy="15.2" r=".7" fill="currentColor" stroke="none" />
      <circle cx="13.5" cy="14.4" r=".6" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function BrandMark() {
  return (
    <svg className="brand-mark" viewBox="0 0 32 32" aria-hidden="true">
      <rect x="2" y="2" width="28" height="28" rx="0" fill="var(--ink)" />
      <path d="M10 22.5V10h2.8v9.6h8.8v2.9z" fill="var(--paper)" />
      <path d="M20.8 9.2h1.5v1.5h-1.5zM22.3 10.7h1.5v1.5h-1.5z" fill="var(--sun)" />
    </svg>
  );
}
