import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Les noms de sortie sont fixes : src/extension/webviewHtml.ts les référence.
export default defineConfig({
  root: "webview",
  base: "./",
  plugins: [react()],
  build: {
    outDir: "../dist/webview",
    emptyOutDir: true,
    cssCodeSplit: false,
    rolldownOptions: {
      output: {
        entryFileNames: "assets/index.js",
        chunkFileNames: "assets/[name].js",
        assetFileNames: "assets/index[extname]",
      },
    },
  },
});
