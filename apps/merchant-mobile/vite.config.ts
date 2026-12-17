import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  if (command === "build") {
    if (env.VITE_MOBILE_BROWSER_TEST === "true")
      throw new Error("Browser test storage is forbidden in packaged builds.");
    for (const name of ["VITE_API_URL", "VITE_SUPABASE_URL", "VITE_MERCHANT_WEB_URL"])
      if (env[name] && !env[name].startsWith("https://"))
        throw new Error(`${name} requires HTTPS.`);
    const key = env.VITE_SUPABASE_PUBLISHABLE_KEY;
    if (key && !key.startsWith("sb_publishable_")) {
      let role: string | undefined;
      try {
        role = JSON.parse(
          Buffer.from(key.split(".")[1] ?? "", "base64url").toString(),
        ).role;
      } catch {
        /* reject below */
      }
      if (role !== "anon")
        throw new Error("Only a publishable/anon key may be bundled.");
    }
  }
  return {
    plugins: [
      react(),
      {
        name: "pedehub-build-environment",
        generateBundle() {
          this.emitFile({
            type: "asset",
            fileName: "build-info.json",
            source: JSON.stringify({
              environment: env.VITE_APP_ENV || "dev",
              configured: Boolean(env.VITE_SUPABASE_PUBLISHABLE_KEY),
              browserTest: false,
            }),
          });
        },
      },
    ],
    resolve: {
      alias: {
        "@saas/contracts": resolve(
          import.meta.dirname,
          "../../packages/contracts/src/index.ts",
        ),
        "@saas/permissions": resolve(
          import.meta.dirname,
          "../../packages/permissions/src/index.ts",
        ),
        "@saas/ui": resolve(
          import.meta.dirname,
          "../../packages/ui/src/index.ts",
        ),
        "@saas/utils": resolve(import.meta.dirname, "../../packages/utils/src/index.ts"),
      },
    },
    build: { sourcemap: false, target: "chrome109" },
  };
});
