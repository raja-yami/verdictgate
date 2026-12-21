import { readFileSync, writeFileSync, chmodSync } from "node:fs";
import { version } from "./package.json";
import { defineConfig } from "tsup";
export default defineConfig({
  define: { __VERSION__: JSON.stringify(version) },
  entry: ["src/cli.ts"],
  clean: true,
  format: ["esm"],
  target: "node20",
  minify: true,
  async onSuccess() {
    const path = "dist/cli.js";
    const text = readFileSync(path, "utf8").replaceAll("\r\n", "\n");
    if (!text.startsWith("#!/usr/bin/env node\n"))
      throw Error("Invalid CLI shebang");
    writeFileSync(path, text);
    chmodSync(path, 0o755);
  },
  banner: { js: "#!/usr/bin/env node" },
});
