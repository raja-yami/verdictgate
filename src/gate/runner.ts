import { spawn, spawnSync } from "node:child_process";
import { stripVTControlCharacters } from "node:util";
import { distill } from "../reporter/distiller";
import { zero } from "./zero-test-guard";
import type { GateResult } from "../types";
export function run(
  name: string,
  cmd: string,
  timeout: number,
  changed: boolean,
): Promise<GateResult> {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const win = process.platform === "win32";
    const child = spawn(cmd, {
      shell: true,
      detached: !win,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, CI: "true", NO_COLOR: "1" },
    });
    let log = "",
      timed = false;
    function record(chunk: string) {
      log = (log + chunk).slice(-65536);
    }
    child.stdout.setEncoding("utf8").on("data", record);
    child.stderr.setEncoding("utf8").on("data", record);
    const timer = setTimeout(() => {
      timed = true;
      if (child.pid) {
        if (win)
          spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
            timeout: 3000,
          });
        else
          try {
            process.kill(-child.pid, "SIGKILL");
          } catch {
            child.kill("SIGKILL");
          }
      }
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({
        name,
        durationMs: Date.now() - start,
        exit: null,
        error: "TIMEOUT",
      });
    }, timeout);
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (exit) => {
      clearTimeout(timer);
      if (timed) return;
      if (
        exit === 127 ||
        exit === 9009 ||
        /is not recognized as an internal or external command/i.test(log)
      ) {
        resolve({
          name,
          exit,
          durationMs: Date.now() - start,
          error: "INFRA: " + cmd + " unavailable " + distill(log),
        });
        return;
      }
      const empty =
        changed && /test/.test(name) && zero(stripVTControlCharacters(log));
      const error = empty
        ? "ZERO_TESTS"
        : exit !== 0
          ? distill(log) || "FAILED"
          : undefined;
      resolve({ name, durationMs: Date.now() - start, exit, error });
    });
  });
}
