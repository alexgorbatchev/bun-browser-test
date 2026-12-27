# @alexgorbatchev/bun-browser-test

Bun-native Playwright browser test runner. Bundles browser tests with `Bun.build`, compiles optional Tailwind CSS via `@tailwindcss/postcss`, runs tests in parallel Chromium contexts with a familiar assertion/locator/React-render API, supports custom Playwright commands, and collects pre-transpile Istanbul coverage without Vite or Vitest.

## Installation

```sh
bun add -d "@alexgorbatchev/bun-browser-test@github:alexgorbatchev/bun-browser-test#<sha>" playwright@1.66.1
bun run playwright install chromium
```

## Quick Start

Create `browser-test.config.ts`:

```ts
import { defineConfig } from "@alexgorbatchev/bun-browser-test";

export default defineConfig({
  suites: {
    default: {
      include: ["src/**/*.browser.test.{ts,tsx}"],
      css: "src/index.css",
    },
  },
});
```

Write a browser test:

```tsx
import {
  describe,
  expect,
  test,
} from "@alexgorbatchev/bun-browser-test/runtime";
import { page, userEvent } from "@alexgorbatchev/bun-browser-test/browser";
import { render } from "@alexgorbatchev/bun-browser-test/react";
import { Counter } from "./Counter";

describe("Counter", () => {
  test("increments on click", async () => {
    await render(<Counter />);
    await userEvent.click(page.getByRole("button", { name: "Increment" }));
    await expect.element(page.getByText("Count: 1")).toBeVisible();
  });
});
```

Run it:

```sh
bun run bun-browser-test
bun run bun-browser-test --suite default --coverage
```

## Custom Playwright Commands

Register commands in `browser-test.config.ts` under `suite.commands` and augment `@alexgorbatchev/bun-browser-test/commands`:

```ts
declare module "@alexgorbatchev/bun-browser-test/commands" {
  interface IBrowserCommands {
    emulateColorScheme: (scheme: "light" | "dark" | null) => Promise<void>;
  }
}
```
