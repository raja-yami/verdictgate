export const protectedPath =
  /^(?:\.antibluff\.json|\.agents\/skills\/antibluff\/SKILL\.md|\.cursor\/rules\/antibluff\.mdc)$/i;
export function weakened(file: string, text: string, added: boolean) {
  if (/(^|\/)tsconfig[^/]*\.json$/i.test(file))
    return (
      (/["']?(?:strict\w*|noImplicitAny)["']?\s*:\s*false|["']?skipLibCheck["']?\s*:\s*true/.test(
        text,
      ) &&
        added) ||
      (!added && /"strict"\s*:\s*true/.test(text))
    );
  return added && /eslint/i.test(file) && /:\s*(?:['"]off['"]|0\b)/.test(text);
}
