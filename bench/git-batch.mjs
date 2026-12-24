import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.ceil((p / 100) * sorted.length) - 1,
  );
  return sorted[idx];
}

function perFileRead(cwd, specs) {
  let bytes = 0;
  for (const spec of specs) {
    const size = Number(
      execFileSync("git", ["-c", "core.quotePath=false", "cat-file", "-s", spec], {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim(),
    );
    if (size <= 1024 * 1024) {
      const buf = execFileSync(
        "git",
        ["-c", "core.quotePath=false", "cat-file", "blob", spec],
        { cwd, maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] },
      );
      bytes += buf.length;
    }
  }
  return bytes;
}

function batchRead(cwd, specs) {
  const input = Buffer.from(specs.join("\n") + "\n", "utf8");
  const checkRes = spawnSync(
    "git",
    ["-c", "core.quotePath=false", "cat-file", "--batch-check"],
    { cwd, input, maxBuffer: 64 * 1024 * 1024, stdio: ["pipe", "pipe", "ignore"] },
  );
  if (checkRes.status !== 0) throw Error("batch-check failed");
  const toFetch = [];
  const lines = checkRes.stdout.toString("utf8").split("\n").filter(Boolean);
  for (let i = 0; i < specs.length && i < lines.length; i++) {
    const parts = lines[i].split(" ");
    if (parts[1] === "blob" && Number(parts[2]) <= 1024 * 1024) {
      toFetch.push(specs[i]);
    }
  }
  const batchRes = spawnSync(
    "git",
    ["-c", "core.quotePath=false", "cat-file", "--batch"],
    {
      cwd,
      input: Buffer.from(toFetch.join("\n") + "\n", "utf8"),
      maxBuffer: 128 * 1024 * 1024,
      stdio: ["pipe", "pipe", "ignore"],
    },
  );
  if (batchRes.status !== 0) throw Error("batch failed");
  const buf = batchRes.stdout;
  let offset = 0;
  let bytes = 0;
  for (let i = 0; i < toFetch.length; i++) {
    const nl = buf.indexOf(0x0a, offset);
    if (nl < 0) break;
    const size = Number(buf.toString("utf8", offset, nl).split(" ")[2]);
    offset = nl + 1;
    bytes += size;
    offset += size;
    if (buf[offset] === 0x0a) offset++;
  }
  return bytes;
}

const sizes = [100, 500, 1000];
for (const count of sizes) {
  const cwd = mkdtempSync(join(tmpdir(), `vg-bench-${count}-`));
  try {
    execFileSync("git", ["init", "-q"], { cwd, stdio: "ignore" });
    execFileSync("git", ["config", "core.autocrlf", "false"], { cwd, stdio: "ignore" });
    mkdirSync(join(cwd, "src"), { recursive: true });
    const specs = [];
    for (let i = 0; i < count; i++) {
      const rel = `src/mod_${i}.ts`;
      writeFileSync(
        join(cwd, rel),
        `export const v${i} = ${i};\nexport function f${i}(x: number) { return x + ${i}; }\n`,
      );
      specs.push(`HEAD:${rel}`);
    }
    execFileSync("git", ["add", "."], { cwd, stdio: "ignore" });
    execFileSync(
      "git",
      ["-c", "user.name=Bench", "-c", "user.email=bench@local", "commit", "-qm", "init"],
      { cwd, stdio: "ignore" },
    );

    const perFileTimes = [];
    const batchTimes = [];
    let peakRssPerFile = 0;
    let peakRssBatch = 0;

    // 1 per-file pass for 500/1000 on Windows to keep runtime bounded; 3 passes for 100.
    // 5 batch passes for all sizes to measure p50/p95 cleanly.
    const pfIters = count === 100 ? 3 : 1;
    const batchIters = 5;

    for (let r = 0; r < pfIters; r++) {
      const t0 = performance.now();
      perFileRead(cwd, specs);
      perFileTimes.push(performance.now() - t0);
      peakRssPerFile = Math.max(peakRssPerFile, process.memoryUsage.rss());
    }
    for (let r = 0; r < batchIters; r++) {
      const t0 = performance.now();
      batchRead(cwd, specs);
      batchTimes.push(performance.now() - t0);
      peakRssBatch = Math.max(peakRssBatch, process.memoryUsage.rss());
    }

    perFileTimes.sort((a, b) => a - b);
    batchTimes.sort((a, b) => a - b);
    const pfP50 = percentile(perFileTimes, 50);
    const pfP95 = percentile(perFileTimes, 95);
    const bP50 = percentile(batchTimes, 50);
    const bP95 = percentile(batchTimes, 95);
    console.log(
      `${count} files: per-file p50=${pfP50.toFixed(1)}ms p95=${pfP95.toFixed(1)}ms rss=${(peakRssPerFile / 1048576).toFixed(1)}MB | batch p50=${bP50.toFixed(1)}ms p95=${bP95.toFixed(1)}ms rss=${(peakRssBatch / 1048576).toFixed(1)}MB | speedup=${(pfP50 / Math.max(0.1, bP50)).toFixed(1)}x`,
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5 });
  }
}
