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
      !/^(?:[#ℹ] (?:tests|pass|fail|cancelled|skipped|todo) |Ran |OK(?:$| \()|FAILED\b|NO TESTS|Tests[: ]|=*\s*\d+ |no tests?|collected 0|FAIL:|ERROR:|AssertionError|not ok|✖|×|FAIL )/i.test(
        s,
      ) &&
      !/^(?:ok \d+ - |✔ ).+\.[cm]?[jt]sx?(?: \([\d.]+ms\))?$/.test(s)
    )
      return;
    if (evidence.length + s.length > 131072) overflow = true;
    else evidence += s + "\n";
  }
  function record(stream: number, chunk: string) {
    const take = 24576 - head.length;
    head += chunk.slice(0, take);
    tail = (tail + chunk.slice(take)).slice(-49152);
    const lines = (buffers[stream] + chunk).split("\n");
    buffers[stream] = lines.pop()!.slice(0, 8192);
    for (const s of lines) line(s.slice(0, 8192));
  }
  return {
    record,
    finish() {
      buffers.forEach(line);
      return { log: head + "\n" + tail, evidence, overflow };
    },
  };
}
