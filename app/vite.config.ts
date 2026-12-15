import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

// The homepage and its two side pages (index.html, start/, questions/: static HTML on
// the taste-skill kit) and the dashboard (app/index.html, React). All read the same tokens.
export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      input: {
        home: fileURLToPath(new URL("index.html", import.meta.url)),
        app: fileURLToPath(new URL("app/index.html", import.meta.url)),
        start: fileURLToPath(new URL("start/index.html", import.meta.url)),
        questions: fileURLToPath(new URL("questions/index.html", import.meta.url)),
      },
    },
  },
  server: { port: 5173, strictPort: true },
  test: { environment: "jsdom" },
});
