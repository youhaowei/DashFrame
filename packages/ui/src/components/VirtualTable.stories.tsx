import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect } from "storybook/test";
import { VirtualTable } from "./VirtualTable";

const meta = { component: VirtualTable } satisfies Meta<typeof VirtualTable>;
export default meta;

export const PhoneReport: StoryObj<typeof meta> = {
  args: {
    fitRows: true,
    columns: ["Pattern", "Service", "Count"].map((name) => ({ name })),
    rows: [{ Pattern: "Timeout", Service: "Sync", Count: 28 }],
  },
  render: (args) => (
    <div style={{ width: 326 }}>
      <VirtualTable {...args} />
    </div>
  ),
  async play({ canvas }) {
    const table = canvas
      .getByRole("button", { name: /Sort by Pattern/ })
      .closest("[aria-busy]")!;
    const count = await canvas.findByText("28");
    for (const cell of [canvas.getByText("Count"), count]) {
      await expect(cell.getBoundingClientRect().right).toBeLessThanOrEqual(
        table.getBoundingClientRect().right,
      );
    }
  },
};
