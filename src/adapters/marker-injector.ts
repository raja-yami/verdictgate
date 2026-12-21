export const start = "<!-- verdictgate:start -->",
  end = "<!-- verdictgate:end -->";
export function markers(input: string) {
  let fence = "",
    offset = 0,
    open = -1,
    close = -1;
  for (const line of input.split("\n")) {
    const m = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (fence) {
      if (
        m &&
        m[1][0] === fence[0] &&
        m[1].length >= fence.length &&
        !m[2].trim()
      )
        fence = "";
    } else if (m) fence = m[1];
    else
      for (const match of line.matchAll(
        /<!-- verdictgate:(?:start|end) -->/g,
      )) {
        if (match[0] === start && open < 0) open = offset + match.index!;
        else if (match[0] === end && open >= 0 && close < 0)
          close = offset + match.index! + end.length;
        else throw Error("Invalid or duplicate VerdictGate markers");
      }
    offset += line.length + 1;
  }
  if (open >= 0 && close < 0) throw Error("Missing VerdictGate end marker");
  return {
    open,
    close,
    fence,
    block: open < 0 ? "" : input.slice(open, close),
  };
}
export function inject(input: string, block: string) {
  const { open, close, fence } = markers(input);
  const nl = input.includes("\r\n") ? "\r\n" : "\n";
  const content = block.trim().replace(/\r?\n/g, nl);
  if (open >= 0) return input.slice(0, open) + content + input.slice(close);
  if (fence) throw Error("Unclosed Markdown fence");
  return input + (input && !input.endsWith("\n") ? nl : "") + content + nl;
}
