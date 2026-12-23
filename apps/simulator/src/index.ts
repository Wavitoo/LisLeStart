import { preview } from "./preview.js";

for (const line of preview(8, Number(process.env.SIMULATOR_SEED ?? 42))) console.info(line);
