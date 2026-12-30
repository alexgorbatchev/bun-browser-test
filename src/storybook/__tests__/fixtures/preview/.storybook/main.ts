import { defineStorybookConfig } from "../../../../preset";

export default defineStorybookConfig({
  stories: ["../src/*.stories.tsx", "../src/*.mdx"],
  addons: ["@storybook/addon-docs"],
  core: { disableTelemetry: true },
  features: { docgenServer: false },
  bunDev: { isolateAssetsByPort: true, reloadOnRebuild: false },
  bunAssets: (assets) => ({
    ...assets,
    "fixture-worker.js": new Blob(["self.postMessage('fixture');"], {
      type: "text/javascript",
    }),
  }),
});
