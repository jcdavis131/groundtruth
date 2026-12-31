// @ts-check
import { defineConfig } from "astro/config";
// Documents only: static output, zero JS by default, no integrations.
export default defineConfig({ output: "static", site: "https://www.arxiviq.com" });
