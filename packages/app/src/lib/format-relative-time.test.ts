import { describe, expect, it } from "vite-plus/test";

import { formatRelativeTime } from "./format-relative-time";

describe("formatRelativeTime", () => {
  const now = 1_800_000_000_000;

  it("reads a timestamp just ahead of the minute clock as just now", () => {
    expect(formatRelativeTime(now, now + 30_000)).toBe("just now");
  });

  it("does not call a timestamp two hours ahead fresh", () => {
    expect(formatRelativeTime(now, now + 2 * 3_600_000)).toBe("—");
  });
});
