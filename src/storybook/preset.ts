import type { Builder, StorybookConfig } from "storybook/internal/types";

type DevRouter = Parameters<Builder<Bun.BuildConfig>["start"]>[0]["router"];

export interface BunStorybookDevOptions {
  isolateAssetsByPort?: boolean;
  reloadOnRebuild?: boolean;
}

export type BunStorybookConfig = Omit<StorybookConfig, "framework"> & {
  bunFinal?: (
    config: Bun.BuildConfig,
  ) => Bun.BuildConfig | Promise<Bun.BuildConfig>;
  bunAssets?: (
    assets: Record<string, Blob>,
  ) => Record<string, Blob> | Promise<Record<string, Blob>>;
  bunDev?: BunStorybookDevOptions;
  bunDevMiddleware?: (router: DevRouter) => void | Promise<void>;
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
