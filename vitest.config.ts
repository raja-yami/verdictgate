import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    setupFiles: ["./tests/setup-yield.ts"],
    ...(process.platform === "win32" ? { maxWorkers: 4 } : {}),
  },
});
