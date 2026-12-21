import { defineConfig } from "tsup";
export default defineConfig({
  entry: ["src/cli.ts"],
  clean: true,
  format: ["esm"],
  target: "node20",
  minify: true,
  banner: { js: "#!/usr/bin/env node" },
});
