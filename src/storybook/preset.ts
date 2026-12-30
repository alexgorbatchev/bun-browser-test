import type { StorybookConfig } from "storybook/internal/types";

export type BunStorybookConfig = Omit<StorybookConfig, "framework"> & {
  bunFinal?: (
    config: Bun.BuildConfig,
  ) => Bun.BuildConfig | Promise<Bun.BuildConfig>;
};

export function defineStorybookConfig(
  config: BunStorybookConfig,
): StorybookConfig {
  return { ...config, framework: "@alexgorbatchev/bun-browser-test/storybook" };
}

export const core: StorybookConfig["core"] = {
  builder: `${import.meta.dir}/builder.ts`,
  renderer: "@storybook/react",
};
