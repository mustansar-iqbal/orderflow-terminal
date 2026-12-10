import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const backend = process.env.VITE_BACKEND ?? "http://localhost:8000";
// AI service (read-only /health + /analysis). Same-origin prefix, so the AI service needs no CORS and nothing is exposed to the browser; requests are forwarded once, never retried.
const ai = process.env.VITE_AI ?? "http://127.0.0.1:8100";
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { "/api": backend, "/ai-api": { target: ai, rewrite: (p) => p.replace(/^\/ai-api/, "") }, "/ws": { target: backend, ws: true } },
  },
  test: {
    environment: "node",
    testTransformMode: { ssr: ["**/*"] }, // one transform for node and jsdom test files, else v8 merges the same source twice and reports phantom uncovered functions
    css: { include: [/index\.css\?raw/] }, // theme.test.ts reads the raw stylesheet
    coverage: { provider: "v8", include: ["src/**/*.{ts,tsx}"], exclude: ["**/*.test.*", "src/**/*.d.ts"], reporter: ["text", "json-summary"], thresholds: { 100: true } },
  },
});
