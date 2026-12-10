const v = (n) => `rgb(var(--${n}) / <alpha-value>)`; // colours come from CSS variables in src/index.css (light / dark)
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: { extend: { colors: {
    bg: v("c-bg"), panel: v("c-panel"), line: v("c-line"), up: v("c-up"), down: v("c-down"), accent: v("c-accent"), strong: v("c-strong"),
    slate: Object.fromEntries([100, 200, 300, 400, 500, 600, 700].map((n) => [n, v(`c-slate-${n}`)])),
  } } },
};
