import { defineConfig, loadEnv } from "vite";
import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  return {
    plugins: [tailwindcss()],
    define: {
      "import.meta.env.VITE_CHECKOUT_ORIGIN": JSON.stringify(env.VITE_CHECKOUT_ORIGIN || "https://openpaywall.app"),
      // Your own Stripe publishable key. Empty hides the one-tap Apple Pay button.
      "import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY": JSON.stringify(env.VITE_STRIPE_PUBLISHABLE_KEY || ""),
    },
    build: {
      lib: {
        entry: resolve(import.meta.dirname, "src/index.ts"),
        name: "MonUnlock",
        formats: ["es", "umd"],
        fileName: "mon-unlock",
      },
      cssCodeSplit: false,
      emptyOutDir: false, // tsc writes dist/core first
      rollupOptions: { output: { assetFileNames: "mon-unlock[extname]" } },
    },
  };
});
