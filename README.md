# @alexgorbatchev/bun-browser-test

Bun-native Playwright browser test runner. Bundles browser tests with `Bun.build`, compiles optional Tailwind CSS via `@tailwindcss/postcss`, runs tests in parallel Chromium contexts with a familiar assertion/locator/React-render API, supports custom Playwright commands, and collects pre-transpile Istanbul coverage without Vite or Vitest.

## Installation

```sh
bun add -d "@alexgorbatchev/bun-browser-test@github:alexgorbatchev/bun-browser-test#<sha>" playwright@1.66.1
bun run playwright install chromium
```

## Storybook React previews

Install `storybook@11.1.0` and `@storybook/react@11.1.0` in the project that uses the preview. For Tailwind 4, also install `@tailwindcss/postcss`.

```ts
// .storybook/main.ts
import { defineStorybookConfig } from "@alexgorbatchev/bun-browser-test/storybook";

export default defineStorybookConfig({
  stories: ["../src/**/*.stories.tsx"],
});
```

Use `bun --bun run storybook dev` for the manager and live preview. Use `bun --bun run storybook build` to create a static site. Story browser tests can use the same preview, and `bunFinal` can customize its Bun build configuration. When TypeScript 7 prop documentation fails under Bun, set `typescript.docgenSpecifier` to a project-local TypeScript 6 alias.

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
