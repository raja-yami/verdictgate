export const skip =
  /\b(?:it|test)\s*\.\s*(?:concurrent\s*\.\s*skip\b|skipIf\s*\(\s*true\s*\)|fails\b)|\b(?:(?:it|test|describe|suite)\.(?:skip|only|todo|fixme)|(?:xit|xtest|xdescribe)(?=\s*\()|pytest\.(?:mark\.)?(?:skip(?:if)?|xfail)|unittest\.(?:skip(?:If|Unless)?|expectedFailure)|self\.skipTest|t\.skip)\b|\b(?:it|test)\s*\(\s*""\s*,\s*\{[^}]*\bskip\s*:\s*true\b/;
export const assertion =
  /\b(?:expect\s*\(|assert(?:\s*\(|\.\w+\s*\(|\s+(?![=:]))|should\.\w+|self\.assert\w+\s*\(|with\s+pytest\.raises\s*\()/;
