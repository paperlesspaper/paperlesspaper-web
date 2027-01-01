import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Let Vite resolve extensionless imports in the shared API during HTTP tests.
    server: { deps: { inline: ["@internetderdinge/api"] } },
  },
});
