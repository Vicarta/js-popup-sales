import { defineConfig } from "vite";
import path from "path";

// Build the standalone chat without clearing the popup bundles in dist/.
export default defineConfig({
  build: {
    lib: {
      entry: path.resolve(__dirname, "src/partition-recovery-chat/widget.ts"),
      name: "PartitionRecoveryChat",
      formats: ["iife"],
      fileName: () => "partition-recovery-chat.js",
    },
    outDir: "dist/partition-recovery-chat",
    emptyOutDir: true,
    copyPublicDir: false,
    minify: true,
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
        entryFileNames: "partition-recovery-chat.js",
      },
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
});
