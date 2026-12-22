import { describe, expect, it } from "vitest";
import { PhoneProductSequence } from "../../src/domain/phoneProductSequence";

function sequence(): PhoneProductSequence {
  let n = 0;
  return new PhoneProductSequence(() => (++n).toString(16).padStart(32, "0"));
}

describe("paired phone product request sequence", () => {
  it("allows two distinct product saves and reports the right count", () => {
    const s = sequence();
    const first = s.check(s.current(), Buffer.from("first"));
    expect(first.kind).toBe("ready");
    if (first.kind !== "ready") throw new Error("not ready");
    expect(s.complete(first).savedCount).toBe(1);
    const second = s.check(s.current(), Buffer.from("second"));
    expect(second.kind).toBe("ready");
    if (second.kind !== "ready") throw new Error("not ready");
    expect(s.complete(second).savedCount).toBe(2);
  });

  it("recognizes a lost-response replay and refuses different data under the same key", () => {
    const s = sequence();
    const key = s.current();
    const ready = s.check(key, Buffer.from("first"));
    if (ready.kind !== "ready") throw new Error("not ready");
    const committed = s.complete(ready);
    expect(s.check(key, Buffer.from("first"))).toEqual({ kind: "replay", ...committed });
    expect(s.check(key, Buffer.from("different"))).toEqual({ kind: "conflict" });
    expect(() => s.complete(ready)).toThrow(/Stale/);
  });

  it("refuses unissued or malformed keys without advancing", () => {
    const s = sequence(), key = s.current();
    expect(s.check("bad", Buffer.from("a"))).toEqual({ kind: "invalid" });
    expect(s.check("f".repeat(32), Buffer.from("a"))).toEqual({ kind: "invalid" });
    expect(s.current()).toBe(key);
  });
});
