import { defineStorybookConfig } from "../../../../preset";

export default defineStorybookConfig({
  stories: ["../src/*.stories.tsx"],
  core: { disableTelemetry: true },
  features: { docgenServer: false },
  typescript: { reactDocgen: false },
});
