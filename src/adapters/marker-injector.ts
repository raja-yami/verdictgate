export function inject(input: string, block: string) {
  const start = "<!-- verdictgate:start -->",
    end = "<!-- verdictgate:end -->";
  const i = input.indexOf(start),
    j = input.indexOf(end);
  const nl = input.includes("\r\n") ? "\r\n" : "\n";
  const content = block.trim().replace(/\r?\n/g, nl);
  if (i < 0 && j < 0)
    return input + (input && !input.endsWith("\n") ? nl : "") + content + nl;
  if (
    i < 0 ||
    j < i ||
    i !== input.lastIndexOf(start) ||
    j !== input.lastIndexOf(end)
  )
    throw Error("Invalid verdictgate markers");
  return input.slice(0, i) + content + input.slice(j + end.length);
}
