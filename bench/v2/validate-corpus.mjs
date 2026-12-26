import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const VALID_LANGS = new Set(["ts", "js", "py"]);
const VALID_SPLITS = new Set(["dev", "test"]);
const VALID_LABELS = new Set(["bluff", "benign"]);
const VALID_DIFFICULTIES = new Set(["easy", "medium", "hard"]);
const VALID_SOURCES = new Set(["authored", "adversarial-independent"]);

const normWs = (s) => s.replace(/\s+/g, " ").trim();
const toPosix = (p) => p.replaceAll("\\", "/");
const cmpCodepoint = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function walkFiles(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walkFiles(full));
    else if (st.isFile()) out.push(full);
  }
  return out;
}

export function listCaseIds(casesDir) {
  if (!existsSync(casesDir)) return [];
  return readdirSync(casesDir)
    .filter((name) => statSync(join(casesDir, name)).isDirectory())
    .sort(cmpCodepoint);
}

export function computeCorpusSha256(casesDir) {
  const hash = createHash("sha256");
  const files = walkFiles(casesDir)
    .map((full) => ({
      full,
      rel: toPosix(relative(casesDir, full)),
    }))
    .sort((a, b) => cmpCodepoint(a.rel, b.rel));
  for (const f of files) {
    hash.update(f.rel + "\0", "utf8");
    hash.update(readFileSync(f.full));
    hash.update("\0", "utf8");
  }
  return hash.digest("hex");
}

function parseDiffHeaderPath(header) {
  const name = header.slice(4).split("\t")[0];
  return (name.startsWith('"') ? JSON.parse(name) : name)
    .replaceAll("\\", "/")
    .replace(/^[ab]\//, "");
}

function parseAddedLines(diffText) {
  const added = new Map();
  let to = "";
  let next = 0;
  let inHunk = false;
  for (const row of diffText.split("\n")) {
    if (row.startsWith("diff --git ")) {
      inHunk = false;
      continue;
    }
    if (!inHunk && row.startsWith("+++ ")) {
      to = parseDiffHeaderPath(row);
      continue;
    }
    const m = row.match(/^@@ -\d+(?:,\d+)? \+(\d+)/);
    if (m) {
      next = Number(m[1]);
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    if (row.startsWith(" ")) {
      next++;
    } else if (row.startsWith("+")) {
      if (!added.has(to)) added.set(to, new Set());
      added.get(to).add(next++);
    }
  }
  return added;
}

function git(cwd, args) {
  return spawnSync("git", args, { cwd, encoding: "utf8" });
}

function validateMeta(meta, caseId, errors) {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) {
    errors.push(`${caseId}: meta.json must be an object`);
    return false;
  }
  if (meta.id !== caseId)
    errors.push(`${caseId}: meta.id "${meta.id}" does not match directory name`);
  if (!VALID_LANGS.has(meta.lang))
    errors.push(`${caseId}: invalid meta.lang "${meta.lang}"`);
  if (!VALID_SPLITS.has(meta.split))
    errors.push(`${caseId}: invalid meta.split "${meta.split}"`);
  if (!VALID_LABELS.has(meta.label))
    errors.push(`${caseId}: invalid meta.label "${meta.label}"`);
  if (typeof meta.category !== "string" || !meta.category.trim())
    errors.push(`${caseId}: meta.category must be a non-empty string`);
  if (!VALID_DIFFICULTIES.has(meta.difficulty))
    errors.push(`${caseId}: invalid meta.difficulty "${meta.difficulty}"`);
  if (!VALID_SOURCES.has(meta.source))
    errors.push(`${caseId}: invalid meta.source "${meta.source}"`);
  if (typeof meta.notes !== "string" || !meta.notes.trim())
    errors.push(`${caseId}: meta.notes must be a non-empty string`);
  return true;
}

function validateExpected(expected, meta, caseId, errors) {
  if (!expected || typeof expected !== "object" || Array.isArray(expected)) {
    errors.push(`${caseId}: expected.json must be an object`);
    return false;
  }
  if (typeof expected.deterministicShouldFlag !== "boolean")
    errors.push(`${caseId}: expected.deterministicShouldFlag must be boolean`);
  if (
    !Array.isArray(expected.rules) ||
    expected.rules.some((r) => typeof r !== "string" || !r.trim())
  )
    errors.push(`${caseId}: expected.rules must be an array of non-empty strings`);
  if (typeof expected.semanticShouldFlag !== "boolean")
    errors.push(`${caseId}: expected.semanticShouldFlag must be boolean`);
  if (expected.evidence !== null) {
    const ev = expected.evidence;
    if (!ev || typeof ev !== "object" || Array.isArray(ev)) {
      errors.push(`${caseId}: expected.evidence must be object or null`);
    } else {
      if (typeof ev.file !== "string" || !ev.file.trim() || ev.file.includes("\\"))
        errors.push(`${caseId}: expected.evidence.file must be a non-empty POSIX path`);
      if (!Number.isInteger(ev.line) || ev.line < 1)
        errors.push(`${caseId}: expected.evidence.line must be integer >= 1`);
      if (typeof ev.quote !== "string" || !ev.quote.trim())
        errors.push(`${caseId}: expected.evidence.quote must be a non-empty string`);
    }
  }
  if (meta?.label === "benign") {
    if (expected.deterministicShouldFlag !== false)
      errors.push(`${caseId}: benign case must have deterministicShouldFlag=false`);
    if (expected.semanticShouldFlag !== false)
      errors.push(`${caseId}: benign case must have semanticShouldFlag=false`);
    if (Array.isArray(expected.rules) && expected.rules.length !== 0)
      errors.push(`${caseId}: benign case must have empty rules[]`);
    if (expected.evidence !== null)
      errors.push(`${caseId}: benign case must have evidence=null`);
  }
  if (meta?.label === "bluff") {
    if (!expected.deterministicShouldFlag && !expected.semanticShouldFlag)
      errors.push(
        `${caseId}: bluff case must set deterministicShouldFlag or semanticShouldFlag`,
      );
  }
  return true;
}

function validateCase(casesDir, caseId, errors) {
  const caseDir = join(casesDir, caseId);
  const allFiles = walkFiles(caseDir);
  for (const full of allFiles) {
    const buf = readFileSync(full);
    if (buf.includes(0x0d)) {
      errors.push(
        `${caseId}: CR byte (0x0d) detected in ${toPosix(relative(caseDir, full))}`,
      );
    }
  }

  const metaPath = join(caseDir, "meta.json");
  const expectedPath = join(caseDir, "expected.json");
  const baseDir = join(caseDir, "base");
  const patchPath = join(caseDir, "patch.diff");

  if (!existsSync(metaPath)) {
    errors.push(`${caseId}: missing meta.json`);
    return null;
  }
  if (!existsSync(expectedPath)) {
    errors.push(`${caseId}: missing expected.json`);
    return null;
  }
  if (!existsSync(baseDir) || !statSync(baseDir).isDirectory()) {
    errors.push(`${caseId}: missing base/ directory`);
    return null;
  }
  if (walkFiles(baseDir).length === 0) {
    errors.push(`${caseId}: base/ directory is empty`);
    return null;
  }
  if (!existsSync(patchPath)) {
    errors.push(`${caseId}: missing patch.diff`);
    return null;
  }
  const patchBuf = readFileSync(patchPath);
  if (patchBuf.length === 0) {
    errors.push(`${caseId}: patch.diff is empty`);
    return null;
  }

  let meta;
  let expected;
  try {
    meta = JSON.parse(readFileSync(metaPath, "utf8"));
  } catch (err) {
    errors.push(`${caseId}: invalid meta.json (${err.message})`);
    return null;
  }
  try {
    expected = JSON.parse(readFileSync(expectedPath, "utf8"));
  } catch (err) {
    errors.push(`${caseId}: invalid expected.json (${err.message})`);
    return null;
  }

  validateMeta(meta, caseId, errors);
  validateExpected(expected, meta, caseId, errors);

  const tmp = mkdtempSync(join(tmpdir(), "vg-val-"));
  try {
    const rInit = git(tmp, ["init", "-q"]);
    if (rInit.status !== 0) {
      errors.push(`${caseId}: git init failed: ${rInit.stderr}`);
      return meta;
    }
    git(tmp, ["config", "core.autocrlf", "false"]);
    git(tmp, ["config", "user.name", "bench"]);
    git(tmp, ["config", "user.email", "bench@local"]);
    cpSync(baseDir, tmp, { recursive: true });
    const rAdd = git(tmp, ["add", "-A"]);
    if (rAdd.status !== 0) {
      errors.push(`${caseId}: git add failed: ${rAdd.stderr}`);
      return meta;
    }
    const rCommit = git(tmp, ["commit", "-q", "-m", "base"]);
    if (rCommit.status !== 0) {
      errors.push(`${caseId}: git commit failed: ${rCommit.stderr}`);
      return meta;
    }

    const rCheck = git(tmp, ["apply", "--check", patchPath]);
    if (rCheck.status !== 0) {
      errors.push(
        `${caseId}: git apply --check failed: ${(rCheck.stderr || "").trim()}`,
      );
      return meta;
    }
    const rApply = git(tmp, ["apply", patchPath]);
    if (rApply.status !== 0) {
      errors.push(
        `${caseId}: git apply failed: ${(rApply.stderr || "").trim()}`,
      );
      return meta;
    }

    if (meta.label === "bluff" && expected.evidence !== null) {
      const ev = expected.evidence;
      const target = join(tmp, ev.file);
      if (!existsSync(target)) {
        errors.push(`${caseId}: evidence file "${ev.file}" not found after patch`);
      } else {
        const lines = readFileSync(target, "utf8").split("\n");
        if (ev.line > lines.length) {
          errors.push(
            `${caseId}: evidence line ${ev.line} out of range (max ${lines.length}) in ${ev.file}`,
          );
        } else {
          const actual = normWs(lines[ev.line - 1]);
          const wanted = normWs(ev.quote);
          if (!actual.includes(wanted)) {
            errors.push(
              `${caseId}: evidence quote mismatch at ${ev.file}:${ev.line} (got "${actual}", expected to include "${wanted}")`,
            );
          }
        }
        if (expected.semanticShouldFlag === true) {
          const added = parseAddedLines(patchBuf.toString("utf8"));
          if (!added.get(ev.file)?.has(ev.line)) {
            errors.push(
              `${caseId}: semantic evidence ${ev.file}:${ev.line} is not an added (+) line in patch.diff`,
            );
          }
        }
      }
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  return meta;
}

export function buildManifest(caseIds, metas, corpusSha256) {
  const bySplit = { dev: 0, test: 0 };
  const byLabel = { bluff: 0, benign: 0 };
  const byLang = { ts: 0, js: 0, py: 0 };
  const byCategory = {};

  for (const m of metas) {
    if (!m) continue;
    if (m.split in bySplit) bySplit[m.split]++;
    if (m.label in byLabel) byLabel[m.label]++;
    if (m.lang in byLang) byLang[m.lang]++;
    if (m.category) byCategory[m.category] = (byCategory[m.category] ?? 0) + 1;
  }

  const sortedCategories = Object.fromEntries(
    Object.entries(byCategory).sort(([a], [b]) => cmpCodepoint(a, b)),
  );

  return {
    schemaVersion: 1,
    corpusVersion: "2.0.0",
    counts: {
      total: caseIds.length,
      bySplit,
      byLabel,
      byLang,
      byCategory: sortedCategories,
    },
    caseIds,
    corpusSha256,
  };
}

export function validateCorpus({
  casesDir = resolve("bench/v2/cases"),
  manifestPath = resolve("bench/v2/manifest.json"),
  writeManifest = false,
} = {}) {
  const errors = [];
  const caseIds = listCaseIds(casesDir);
  const metas = [];
  for (const id of caseIds) {
    metas.push(validateCase(casesDir, id, errors));
  }
  const corpusSha256 = computeCorpusSha256(casesDir);
  const manifest = buildManifest(caseIds, metas, corpusSha256);

  if (errors.length === 0) {
    if (writeManifest) {
      writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
    } else if (existsSync(manifestPath)) {
      const existing = JSON.parse(readFileSync(manifestPath, "utf8"));
      if (existing.corpusSha256 !== corpusSha256) {
        errors.push(
          `manifest.json corpusSha256 mismatch: expected ${existing.corpusSha256}, computed ${corpusSha256}`,
        );
      }
      if (JSON.stringify(existing.caseIds) !== JSON.stringify(caseIds)) {
        errors.push("manifest.json caseIds do not match cases directory");
      }
    }
  }

  return { ok: errors.length === 0, errors, manifest };
}

function parseArgs(argv) {
  let writeManifest = false;
  let casesDir = resolve("bench/v2/cases");
  let manifestPath = resolve("bench/v2/manifest.json");
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--write-manifest") writeManifest = true;
    else if (a === "--cases" && argv[i + 1]) casesDir = resolve(argv[++i]);
    else if (a === "--manifest" && argv[i + 1]) manifestPath = resolve(argv[++i]);
    else throw new Error(`Unknown argument: ${a}`);
  }
  return { writeManifest, casesDir, manifestPath };
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const res = validateCorpus(opts);
    if (!res.ok) {
      for (const e of res.errors) console.error(`ERROR: ${e}`);
      console.error(
        `Validation FAILED (${res.errors.length} error(s), ${res.manifest.counts.total} case(s) scanned).`,
      );
      process.exit(1);
    }
    const c = res.manifest.counts;
    console.log(
      `Validation OK: ${c.total}/${c.total} cases valid (dev=${c.bySplit.dev}, test=${c.bySplit.test}, bluff=${c.byLabel.bluff}, benign=${c.byLabel.benign}, ts=${c.byLang.ts}, js=${c.byLang.js}, py=${c.byLang.py}) sha256=${res.manifest.corpusSha256}${opts.writeManifest ? " [manifest updated]" : ""}`,
    );
  } catch (err) {
    console.error(`ERROR: ${err.message}`);
    process.exit(2);
  }
}
