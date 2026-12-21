export function filter(text: string, py: boolean) {
  let comment = "";
  const code = text.replace(
    /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\x60[^\x60]*\x60|\/\/.*|#.*|\/\*.*?(?:\*\/|$)/g,
    (s) => {
      if ((s.startsWith("/") && !py) || (s.startsWith("#") && py)) {
        comment += s;
        return " ";
      }
      return s.startsWith("/") || s.startsWith("#") ? s : '""';
    },
  );
  return { code, comment };
}
