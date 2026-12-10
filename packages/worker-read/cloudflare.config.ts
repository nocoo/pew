import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
  worker: {
    name: "pew",
    compatibilityDate: "2026-03-01",
    entrypoint: "src/index.ts",
    workersDev: false,
    previewUrls: false,
    domains: ["pew.worker.hexly.ai"],
    triggers: [
      triggers.scheduled({
        schedule: "0 3 * * *",
      }),
    ],
    env: {
      DB: bindings.d1({
        name: "pew-db",
        id: "5c00ebbf-a0ed-49d9-a64f-5712c272e96f",
      }),
      CACHE: bindings.kv({
        id: "5df59e90f9e34c5da40fd312eb83e4ee",
      }),
    },
  },
});
