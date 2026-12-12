import { describe, expect, it } from "vitest";
import { checkAnswer } from "../src/rag/citations.js";
import type { RetrievedChunk } from "../src/rag/retrieve.js";

const src = (n: number): RetrievedChunk => ({
  chunkId: `c${n}`, documentId: `d${n}`, versionId: `v${n}`, title: `Doc ${n}`, filename: `doc${n}.pdf`, versionNo: 1,
  pageStart: n, pageEnd: n, heading: null, kind: "text", content: `content ${n}`, similarity: 0.8, score: 0.1,
});
const sources = [src(1), src(2), src(3)];

describe("checkAnswer", () => {
  it("keeps valid citations and returns only the cited sources", () => {
    const r = checkAnswer("The fee is $49 [2]. Seats are 10 [2][3].", sources);
    expect(r.grounding).toBe("grounded");
    expect(r.citations.map((c) => c.n)).toEqual([2, 3]);
    expect(r.citations[0].quote).toBe("content 2");
  });

  it("strips citations to sources that don't exist", () => {
    const r = checkAnswer("Something [7]. Other thing [1, 9].", sources);
    expect(r.content).toBe("Something. Other thing [1].");
    expect(r.citations.map((c) => c.n)).toEqual([1]);
  });

  it("flags answers without any valid citation as unverified", () => {
    expect(checkAnswer("The answer is 42.", sources).grounding).toBe("unverified");
    expect(checkAnswer("The answer is 42 [12].", sources).grounding).toBe("unverified");
  });

  it("turns the NOT_FOUND marker into a not_found answer", () => {
    const r = checkAnswer("NOT_FOUND: The documents don't mention the CEO's salary.", sources);
    expect(r.grounding).toBe("not_found");
    expect(r.content).toBe("The documents don't mention the CEO's salary.");
  });
});
