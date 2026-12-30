import type { StoryObj } from "@storybook/react";
import { useState } from "react";
import { expect, userEvent, within } from "storybook/test";
import icon from "./icon.svg" with { type: "file" };

function Counter() {
  const [count, setCount] = useState(0);
  return (
    <button className="flex" onClick={() => setCount(count + 1)}>
      <img src={icon} alt="" />
      Count {count}
    </button>
  );
}

export default { title: "Fixture/Counter", component: Counter };

export const Count: StoryObj<typeof Counter> = {
  async play({ canvasElement }) {
    const canvas = within(canvasElement);
    const button = canvas.getByRole("button", { name: "Count 0" });
    await expect(getComputedStyle(button).display).toBe("flex");
    await userEvent.click(button);
    await expect(canvas.getByRole("button", { name: "Count 1" })).toBeVisible();
  },
};
