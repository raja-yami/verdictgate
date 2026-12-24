export type ParseConfidence = "structural" | "heuristic";

export type ExtractedAssertion = {
  line: number;
  endLine: number;
  callee: string;
  strength: "strong" | "shallow" | "neutral";
  trivial: boolean;
  target?: string;
  rhs?: string;
  raw: string;
};

export type ExtractedTestDecl = {
  line: number;
  endLine: number;
  name: string;
  skippedOrOnly: boolean;
  emptyBody: boolean;
};

export type ParsedFile = {
  language: "js" | "py";
  confidence: ParseConfidence;
  assertions: ExtractedAssertion[];
  tests: ExtractedTestDecl[];
  importLines: Set<number>;
  aliases: Map<string, string>;
};
