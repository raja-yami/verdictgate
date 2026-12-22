export function lexer(py: boolean) {
  let close = "";
  return (text: string) => {
    const literals: string[] = [];
    let code = "",
      comment = "",
      i = 0;
    while (i < text.length) {
      if (close) {
        const j = text.indexOf(close, i);
        if (close === "*/") comment += text.slice(i, j < 0 ? undefined : j);
        if (j < 0) break;
        i = j + close.length;
        close = "";
        code += " ";
        continue;
      }
      if (py ? text[i] === "#" : text.startsWith("//", i)) {
        comment += text.slice(i);
        break;
      }
      if (!py && text.startsWith("/*", i)) {
        close = "*/";
        i += 2;
        continue;
      }
      const q = text[i++];
      if (q === "'" || q === '"' || q === "\x60") {
        if (py && text.startsWith(q + q, i)) {
          close = q.repeat(3);
          i += 2;
          continue;
        }
        const start = i - 1;
        code += '""';
        while (i < text.length) {
          const ch = text[i++];
          if (ch === "\\") i++;
          else if (ch === q) break;
        }
        literals.push(text.slice(start,i));
      } else code += q;
    }
    return { code, comment, literals };
  };
}
