// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { reactRouter } from "@react-router/dev/vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

const API_TARGET = process.env.API_PROXY_TARGET ?? "http://127.0.0.1:8888";

export default defineConfig({
  plugins: [tailwindcss(), reactRouter()],
  resolve: {
    tsconfigPaths: true,
  },
  server: {
    port: 5787,
    // Fail loudly instead of silently sliding to another port: the whole
    // same-origin story depends on the browser reaching /api here, and Clerk's
    // allowed origins are pinned to this one.
    strictPort: true,
    proxy: {
      "/api": {
        target: API_TARGET,
        changeOrigin: true,
      },
    },
  },
});
