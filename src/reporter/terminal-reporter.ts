import { json } from "./json-reporter";
import type { Receipt } from "../types";
export function terminal(r: Receipt) {
  const {
    status,
    note,
    findings,
    gates,
    omitted,
  }: Receipt & { omitted: number } = JSON.parse(json(r));
  return [
    status,
    note,
    ...(findings ?? []).map((f) => f.rule + " " + f.file + ":" + f.line),
    ...(gates ?? []).map(
      (g) => g.name + " exit=" + g.exit + " " + (g.error || ""),
    ),
    omitted ? "+" + omitted + " more" : "",
  ]
    .filter(Boolean)
    .join("\n")
    .replace(/[\x00-\x09\x0b-\x1f\x7f]/g, "");
}
