import { stripVTControlCharacters } from "node:util";
// Preserve the two streams' unfinished lines separately. Never parse a
// duplicated head/tail overlap as a second test summary.
export function capture() {
  let head = "",
    tail = "",
    evidence = "",
    overflow = false;
  const buffers = ["", ""];
  function line(raw: string) {
    const s = stripVTControlCharacters(raw).trim();
    if (
      !/^(?:[#ℹ] (?:tests|pass|fail|cancelled|skipped|todo|Subtest:) |TAP version |1\.\.\d+|---\s*$|\.\.\.\s*$|Bail out!|location:|error:|failureType:|Ran |OK(?:$| \()|FAILED\b|NO TESTS|Tests[: ]|=*\s*\d+ |no tests?|collected 0|FAIL:|ERROR:|ERROR collecting|AssertionError|ERR_MODULE_NOT_FOUND|ImportError|ModuleNotFoundError|SyntaxError|not ok|ok \d+ |✖|×|● |FAIL |test at )/i.test(
        s,
      ) &&
      !/^(?:ok \d+ - |✔ ).+\.[cm]?[jt]sx?(?: \([\d.]+ms\))?$/.test(s)
    )
      return;
    if (evidence.length + s.length > 131072) overflow = true;
    else evidence += s + "\n";
  }
  let totalChars = 0;
  type Stream = "stdout" | "stderr";
  let lastStream: Stream | undefined;
  let ended = true;
  function record(chunk: string, stream?: Stream): void;
  function record(stream: number, chunk: string): void;
  function record(input: string | number, channel?: string) {
    const stream =
      typeof input === "number"
        ? input === 0
          ? "stdout"
          : "stderr"
        : (channel as Stream | undefined);
    let chunk = typeof input === "string" ? input : channel!;
    if (!chunk) return;
    const index = stream === "stderr" ? 1 : 0;
    if (lastStream && stream && stream !== lastStream && !ended) {
      const previous = 1 - index;
      line(buffers[previous]);
      buffers[previous] = "";
      if (!chunk.startsWith("\n")) chunk = "\n" + chunk;
    }
    ended = chunk.endsWith("\n");
    lastStream = stream;
    totalChars += chunk.length;
    const take = 24576 - head.length;
    head += chunk.slice(0, take);
    tail = (tail + chunk.slice(take)).slice(-49152);
    const lines = (buffers[index] + chunk).split("\n");
    buffers[index] = lines.pop()!.slice(0, 8192);
    for (const s of lines) line(s.slice(0, 8192));
  }
  return {
    record,
    finish() {
      buffers.forEach(line);
      const truncated = totalChars > 73728;
      return {
        truncated,
        log: head + (truncated ? "\n" : "") + tail,
        evidence,
        overflow,
      };
    },
  };
}
