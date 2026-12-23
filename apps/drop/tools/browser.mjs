// The installed Chrome, headless, drawing in software (no graphics card).
import { chromium } from "playwright-core";
export const launch = () => chromium.launch({ executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true,
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-compositing", "--mute-audio", "--no-first-run"] });
