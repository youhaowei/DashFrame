import { describe, expect, it } from "vite-plus/test";

import {
  formatRelativeTime,
  formatRecentTime,
  formatRelativeTimeWithVerb,
} from "./format-relative-time";

describe("formatRelativeTime", () => {
  const now = 1_800_000_000_000;

  it("reads a timestamp just ahead of the minute clock as just now", () => {
    expect(formatRelativeTime(now, now + 30_000)).toBe("just now");
  });

  it("does not call a timestamp two hours ahead fresh", () => {
    expect(formatRelativeTime(now, now + 2 * 3_600_000)).toBe("—");
  });

  it("shows a placeholder before the client clock starts", () => {
    expect(formatRelativeTime(0, now)).toBe("—");
  });

  it("uses the largest whole unit", () => {
    expect(formatRelativeTime(now, now - 5 * 60_000)).toBe("5m ago");
    expect(formatRelativeTime(now, now - 3 * 3_600_000)).toBe("3h ago");
    expect(formatRelativeTime(now, now - 2 * 86_400_000)).toBe("2d ago");
  });

  it("keeps an unknown time bare instead of prefixing a verb", () => {
    expect(formatRelativeTimeWithVerb("updated", now, now - 60_000)).toBe(
      "updated 1m ago",
    );
    expect(
      formatRelativeTimeWithVerb("refreshed", now, now + 2 * 3_600_000),
    ).toBe("—");
  });
});

describe("formatRecentTime", () => {
  // Local wall-clock times, so calendar days do not depend on the runner's zone.
  const now = new Date(2026, 11, 16, 9, 0).getTime();

  it("stays relative within a day, then names the calendar day", () => {
    expect(formatRecentTime(now, now - 5 * 60_000)).toBe("5m ago");
    // 20 hours back crosses midnight but is still under a day.
    expect(formatRecentTime(now, now - 20 * 3_600_000)).toBe("20h ago");
    expect(formatRecentTime(now, new Date(2026, 11, 15, 1, 0).getTime())).toBe(
      "Yesterday",
    );
    expect(formatRecentTime(now, new Date(2026, 10, 28, 9, 0).getTime())).toBe(
      "Nov 28",
    );
    expect(formatRecentTime(now, new Date(2025, 10, 28, 9, 0).getTime())).toBe(
      "Nov 28, 2025",
    );
  });
});
