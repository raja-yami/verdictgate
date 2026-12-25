export function lexer(py: boolean) {
  let close = "",
    block = "",
    template = false;
  const interpolation: number[] = [];
  return (text: string) => {
    const literals: string[] = [];
    let code = "",
      comment = "",
      i = 0;
    while (i < text.length) {
      if (close) {
        const j = text.indexOf(close, i),
          part = text.slice(i, j < 0 ? undefined : j);
        if (close === "*/") {
          block += part;
          if (j < 0) {
            comment += part;
            block += "\n";
            break;
          }
          comment += " " + block;
          block = "";
        } else literals.push(part);
        if (j < 0) break;
        i = j + close.length;
        close = "";
        code += " ";
        continue;
      }
      if (template) {
        const start = i;
        while (i < text.length) {
          const ch = text[i++];
          if (ch === "\\") i++;
          else if (ch === "\x60") {
            template = false;
            break;
          } else if (ch === "$" && text[i] === "{") {
            i++;
            interpolation.push(0);
            template = false;
            code += " (";
            break;
          }
        }
        literals.push(text.slice(start, i));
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
      if (!py && q === "/" && /(?:^|[=(:,!;?{[\]]|\breturn)\s*$/.test(code)) {
        let cls = false,
          j = i;
        for (; j < text.length; j++) {
          if (text[j] === "\\") j++;
          else if (text[j] === "[") cls = true;
          else if (text[j] === "]") cls = false;
          else if (!cls && text[j] === "/") break;
        }
        if (j < text.length) {
          code += '""';
          literals.push(text.slice(i - 1, j + 1));
          i = j + 1;
          continue;
        }
      }
      if (!py && q === "\x60") {
        template = true;
        code += '""';
        continue;
      }
      if (interpolation.length) {
        const k = interpolation.length - 1;
        if (q === "{") interpolation[k]++;
        if (q === "}" && interpolation[k]-- === 0) {
          interpolation.pop();
          template = true;
          code += ") ";
          continue;
        }
      }
      if (q === "'" || q === '"') {
        if (py && text.startsWith(q + q, i)) {
          close = q.repeat(3);
          i += 2;
          literals.push(close);
          continue;
        }
        const start = i - 1;
        code += '""';
        while (i < text.length) {
          const ch = text[i++];
          if (ch === "\\") i++;
          else if (ch === q) break;
        }
        literals.push(text.slice(start, i));
      } else code += q;
    }
    return { code, comment, literals };
  };
}
