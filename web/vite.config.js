import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/*
 * 生产构建直接落到仓库的 public/：server.js 仍然只静态托管 public/，
 * 后端 API 与启动方式完全不变；开发时用 vite 代理到 node server.js。
 */
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:7900",
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: "../public",
    emptyOutDir: true,
  },
});
