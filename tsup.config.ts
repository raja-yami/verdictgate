import { chmodSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { version } from "./package.json";
import { defineConfig } from "tsup";

const SHEBANG = "#!/usr/bin/env node\n";

export default defineConfig({
  define: { __VERSION__: JSON.stringify(version) },
  entry: {
    cli: "src/cli.ts",
    semantic: "src/semantic/index.ts",
  },
  clean: true,
  format: ["esm"],
  splitting: true,
  target: "node20",
  minify: true,
  async onSuccess() {
    const dir = "dist";
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".js")) continue;
      const filePath = join(dir, name);
      let text = readFileSync(filePath, "utf8").replaceAll("\r\n", "\n");
      if (name === "cli.js") {
        if (!text.startsWith(SHEBANG)) throw Error("Invalid CLI shebang");
        writeFileSync(filePath, text);
        chmodSync(filePath, 0o755);
      } else {
        if (text.startsWith(SHEBANG)) text = text.slice(SHEBANG.length);
        writeFileSync(filePath, text);
      }
    }
  },
  banner: { js: "#!/usr/bin/env node" },
});
