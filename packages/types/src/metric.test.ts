import { describe, expect, it } from "vite-plus/test";

import { isMeasureContract } from "./metric";

describe("measure contract", () => {
  it.each([
    [{ kind: "additive" }, true],
    [{ kind: "additive", additiveOver: ["time", "session"] }, true],
    [{ kind: "ratio" }, true],
    [{ kind: "additive", additiveOver: ["account"] }, false],
    [{ kind: "additive", additiveOver: "time" }, false],
    [{ kind: "ratio", additiveOver: ["time"] }, false],
    [{ kind: "unknown" }, false],
    [null, false],
  ] as const)("validates %j as %s", (contract, valid) => {
    expect(isMeasureContract(contract)).toBe(valid);
  });
});
