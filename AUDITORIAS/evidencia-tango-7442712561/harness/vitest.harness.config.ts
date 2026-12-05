import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    environment: "jsdom",
    include: ["*.test.jsx"],
    root: __dirname,
  },
  esbuild: { jsx: "automatic" },
});
