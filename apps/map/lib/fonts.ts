import { Hanken_Grotesk, IBM_Plex_Mono, Newsreader } from "next/font/google";

// The Almanac faces, self-hosted at build time by next/font (no third-party
// stylesheet, so the CSP's style-src 'self' holds). Three roles:
//   display  Hanken Grotesk 600 for every head
//   body     Newsreader for prose, labels and table heads
//   mono     IBM Plex Mono for figures and code only, tabular
// The mono variable keeps its old name (--font-geist-mono) so the Tailwind
// `font-mono` mapping and every readout class keep working unchanged.

export const display = Hanken_Grotesk({
  variable: "--font-display",
  subsets: ["latin"],
  weight: ["500", "600"],
  display: "swap",
});

export const body = Newsreader({
  variable: "--font-body",
  subsets: ["latin"],
  weight: ["400", "500"],
  style: ["normal", "italic"],
  display: "swap",
});

export const mono = IBM_Plex_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
  weight: ["400", "500"],
  display: "swap",
});

export const fontVariables = `${display.variable} ${body.variable} ${mono.variable}`;
