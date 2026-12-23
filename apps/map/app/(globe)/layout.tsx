import type { Metadata, Viewport } from "next";
import "../globals.css";
import { Providers } from "../providers";
import EyeAnalytics from "@/components/analytics/EyeAnalytics";
import { BASE_METADATA, BASE_DESCRIPTION, absoluteUrl } from "@/lib/seo/base";
import { fontVariables } from "@/lib/fonts";

// A bare string, not a template: the globe is the home route and its rendered
// <title> must not move.
export const metadata: Metadata = {
  ...BASE_METADATA,
  title: "Embedding Atlas",
  description: BASE_DESCRIPTION,
  alternates: { canonical: absoluteUrl("/") },
};

export const viewport: Viewport = {
  // Browser chrome matches the shell in each scheme (paper / night-board),
  // not a fixed white. ThemeToggle keeps the meta in step after a flip.
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#c9c3b4" },
    { media: "(prefers-color-scheme: dark)", color: "#161719" },
  ],
  // Both schemes are supported; the pre-paint script below picks the stored one.
  colorScheme: "light dark",
  width: "device-width",
  initialScale: 1,
  // Let the HUD pad itself around the notch and the home indicator.
  viewportFit: "cover",
};

const THEME_INIT = `(function(){try{var q=new URLSearchParams(location.search).get("theme");var t=q==="dark"||q==="light"?q:localStorage.getItem("eye-chrome-theme");var d=document.documentElement;if(t==="dark"){d.classList.add("dark");d.style.colorScheme="dark"}else{d.classList.remove("dark");d.style.colorScheme="light"}}catch(e){}})();`;

export default function GlobeLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${fontVariables} h-full antialiased`}>
      <head>
        {/* Apply the stored chrome theme before first paint so there is no flash.
            `?theme=dark|light` overrides the stored preference for the session. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT }} />
        {/* Cesium widget CSS, served from the assets copied by scripts/copy-cesium.mjs.
            Linked rather than imported so its relative image URLs resolve against
            /cesium without bundler asset rewriting. */}
        {/* eslint-disable-next-line @next/next/no-css-tags */}
        <link rel="stylesheet" href="/cesium/Widgets/widgets.css" />
      </head>
      <body className="h-full overflow-hidden bg-background text-foreground">
        <Providers>{children}</Providers>
        <EyeAnalytics />
      </body>
    </html>
  );
}
