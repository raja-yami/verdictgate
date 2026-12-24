import { spawnSync } from "node:child_process";

export type BatchObject = {
  exists: boolean;
  type?: string;
  size: number;
  data?: Buffer;
};

export function batchReadObjects(
  specs: string[],
  maxBytes: number,
  cwd?: string,
): Map<string, BatchObject> {
  const result = new Map<string, BatchObject>();
  const unique = [...new Set(specs.filter(Boolean))];
  if (unique.length === 0) return result;

  // Stage 1: --batch-check (metadata only: type + byte size)
  const checkInput = Buffer.from(unique.join("\n") + "\n", "utf8");
  const checkRes = spawnSync(
    "git",
    ["-c", "core.quotePath=false", "cat-file", "--batch-check"],
    {
      cwd,
      input: checkInput,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  if (checkRes.error || checkRes.status !== 0) {
    return result;
  }
  const checkLines = checkRes.stdout
    .toString("utf8")
    .split("\n")
    .filter((l) => l.length > 0);
  const toFetch: string[] = [];
  for (let i = 0; i < unique.length && i < checkLines.length; i++) {
    const spec = unique[i];
    const line = checkLines[i];
    if (line.endsWith(" missing")) {
      result.set(spec, { exists: false, size: 0 });
      continue;
    }
    const parts = line.split(" ");
    const type = parts[1];
    const size = Number(parts[2] ?? 0);
    result.set(spec, { exists: true, type, size });
    if (type === "blob" && Number.isFinite(size) && size <= maxBytes) {
      toFetch.push(spec);
    }
  }

  if (toFetch.length === 0) return result;

  // Stage 2: --batch (binary-safe buffer parsing by exact byte length)
  const batchInput = Buffer.from(toFetch.join("\n") + "\n", "utf8");
  const batchRes = spawnSync(
    "git",
    ["-c", "core.quotePath=false", "cat-file", "--batch"],
    {
      cwd,
      input: batchInput,
      maxBuffer: 128 * 1024 * 1024,
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  if (batchRes.error || batchRes.status !== 0 || !batchRes.stdout) {
    return result;
  }
  const buf = batchRes.stdout;
  let offset = 0;
  for (const spec of toFetch) {
    const nl = buf.indexOf(0x0a, offset);
    if (nl < 0) break;
    const header = buf.toString("utf8", offset, nl);
    offset = nl + 1;
    if (header.endsWith(" missing")) {
      result.set(spec, { exists: false, size: 0 });
      continue;
    }
    const parts = header.split(" ");
    const type = parts[1];
    const size = Number(parts[2] ?? 0);
    if (!Number.isFinite(size) || size < 0 || offset + size > buf.length) {
      break;
    }
    const data = buf.subarray(offset, offset + size);
    offset += size;
    if (buf[offset] === 0x0a) offset++;
    result.set(spec, { exists: true, type, size, data });
  }
  return result;
}
