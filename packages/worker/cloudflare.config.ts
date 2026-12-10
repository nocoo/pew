import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "pew-ingest",
    compatibilityDate: "2026-03-01",
    entrypoint: "src/index.ts",
    workersDev: false,
    previewUrls: false,
    domains: ["pew-ingest.worker.hexly.ai"],
    env: {
      DB: bindings.d1({
        name: "pew-db",
        id: "5c00ebbf-a0ed-49d9-a64f-5712c272e96f",
      }),
    },
  },
});
