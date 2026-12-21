export const skip =
  /\b(?:(?:it|test|describe|suite)\.(?:skip|only|todo)|xit|xtest|xdescribe|pytest\.(?:mark\.)?skip(?:if)?|unittest\.skip(?:If|Unless)?|self\.skipTest)\b/;
export const assertion =
  /\b(?:expect\s*\(|assert(?:\s*\(|\.\w+\s*\(|\s+(?![=:]))|should\.\w+|self\.assert\w+\s*\()/;
