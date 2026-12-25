import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vite-plus/test";

import { deployPreparedPush } from "./push";

it("does not finish a push whose schema the saved data does not fit", async () => {
  const steps: string[] = [];
  const statuses = [
    { type: "inProgress", components: {} },
    { type: "failed", error: "missing field `name`", tableName: "charts" },
  ];
  const server = createServer((request, response) => {
    const step = request.url!.split("/").at(-1)!;
    steps.push(step);
    const isPoll = step === "wait_for_schema";
    response.end(JSON.stringify(isPoll ? statuses.shift() : {}));
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as AddressInfo;
  try {
    await expect(
      deployPreparedPush(`http://127.0.0.1:${port}`, "key", {}),
    ).rejects.toThrow("(charts): missing field `name`");
    expect(steps).toEqual(["start_push", "wait_for_schema", "wait_for_schema"]);
  } finally {
    server.close();
  }
});
