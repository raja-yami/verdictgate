import { expect, test } from "vitest";
import { fixture } from "./paket3-fixture";

test.each([["--staged"], ["--base", "HEAD"]])("explains empty diff for %s", (...args) => {
  const repo = fixture();
  try {
    const result = repo.check("--fast", "--schema", "2", ...args);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      evidenceFresh: true,
      coverage: { complete: false, completeness: { incompleteReasons: ["execution_skipped"] } },
      evidence: {
        status: "not_applicable",
        reason: expect.stringContaining(
          "evidence.status=not_applicable and coverage.complete=false. See coverage.completeness.incompleteReasons",
        ),
      },
    });
    expect(JSON.parse(repo.check("--fast", ...args).stdout)).not.toHaveProperty("evidence");
  } finally {
    repo.close();
  }
});
