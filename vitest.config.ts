import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    setupFiles: ["./tests/setup-yield.ts"],
    exclude: [...configDefaults.exclude, "bench/**"],
    ...(process.platform === "win32" ? { maxWorkers: 4, testTimeout: 15000 } : {}),
  },
});
