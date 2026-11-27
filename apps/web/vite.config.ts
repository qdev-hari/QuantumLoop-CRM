import { fileURLToPath, URL } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  plugins: [
    tanstackRouter({
      target: "react",
      autoCodeSplitting: true,
      routesDirectory: "src/routes",
      // Keep feature code out of the first download: loaders (and the query modules they import)
      // and every route component load with the route (PLAN 8.1).
      codeSplittingOptions: {
        defaultBehavior: [
          ["loader"],
          ["component", "pendingComponent", "errorComponent", "notFoundComponent"],
        ],
      },
    }),
    react(),
    tailwindcss(),
    VitePWA({
      registerType: "autoUpdate",
      injectRegister: "auto",
      includeAssets: ["favicon.svg", "favicon.ico", "apple-touch-icon.png", "logo.svg", "logo-light.svg"],
      manifest: {
        name: "QuantumLoop CRM",
        short_name: "QuantumLoop",
        description: "Leads, field sales, projects and tasks for QuantumLoop.",
        start_url: "/",
        display: "standalone",
        background_color: "#131416",
        theme_color: "#293358",
        icons: [
          { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
          { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      },
      workbox: {
        // Cache the app shell only. API calls always go to the network (no offline writes in v2.0).
        navigateFallback: "/index.html",
        navigateFallbackDenylist: [/^\/api\//],
        globPatterns: ["**/*.{js,css,html,svg,png,ico,woff2}"],
        runtimeCaching: [],
      },
    }),
  ],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": { target: `http://localhost:${process.env.API_PORT ?? 3100}`, changeOrigin: false, ws: true },
    },
  },
  build: {
    target: "es2022",
    sourcemap: false,
    chunkSizeWarningLimit: 600,
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
  },
} as never);
