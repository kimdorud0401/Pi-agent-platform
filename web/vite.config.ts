import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  base: "/",
  plugins: [react()],
  // local dev: set the gateway PUBLIC_URL to the Vite dev origin, or cookie POSTs fail the Origin check
  server: { proxy: { "/v1": "http://127.0.0.1:8080", "/auth": "http://127.0.0.1:8080" } },
});
