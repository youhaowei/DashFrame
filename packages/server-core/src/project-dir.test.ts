import { describe, expect, test } from "vite-plus/test";

import { PROJECT_DIR_ENV, resolveProjectDir } from "./project-dir";

describe("resolveProjectDir", () => {
  test("should prefer explicit dir over env and default", () => {
    const result = resolveProjectDir({
      dir: "/opt/custom",
      env: { [PROJECT_DIR_ENV]: "/opt/env-wins" },
      homeDir: "/home/u",
    });
    expect(result).toBe("/opt/custom");
  });
});
