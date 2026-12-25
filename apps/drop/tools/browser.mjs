// The installed Chrome, headless, drawing in software (no graphics card).
//   DROP_CHROME=/path/to/chrome names another one; no browser at all is an error, never a skipped test.
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
/** Where Chrome, or else Chromium, is after a normal installation on Windows, Linux and macOS. */
const USUAL = ["C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/opt/google/chrome/chrome", "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium"];
export function findChrome(named = process.env.DROP_CHROME, there = existsSync) {
  if (named && !there(named)) throw new Error(`DROP_CHROME names a browser that is not there: ${named}`);
  const found = named || USUAL.find((path) => there(path));
  if (!found) throw new Error(`No browser found, so nothing was tested. Install Google Chrome, or set DROP_CHROME to the full path of a Chrome or Chromium. Looked for:\n  ${USUAL.join("\n  ")}`);
  return found;
}
// playwright-core adds --no-sandbox by itself, on every system; Chrome needs that where root starts it on Linux.
export const launch = async (more = []) => chromium.launch({ executablePath: findChrome(), headless: true,
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-compositing", "--mute-audio", "--no-first-run", ...more] });
