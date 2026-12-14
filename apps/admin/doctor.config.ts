import { defineConfig } from "react-doctor/api";

export default defineConfig({
  ignore: {
    // Vendored Siteplane UI kit (installed as source) — not our code to lint.
    files: ["src/siteplane/**"],
    overrides: [
      {
        // The snippet documents the Pusher protocol, which mandates body_md5.
        files: ["src/components/quick-start-view.tsx"],
        rules: ["react-doctor/insecure-crypto-risk"],
      },
    ],
  },
});
