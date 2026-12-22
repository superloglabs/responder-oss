import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { setupMarkdown } from "../server/management/setup-markdown.js";

// Writes public/setup.md from the telemetry setup guide.
// Usage: pnpm setup-md:generate
const target = fileURLToPath(new URL("../public/setup.md", import.meta.url));
writeFileSync(target, setupMarkdown());
console.log(`Wrote ${target}`);
