import type { Metadata, Viewport } from "next";
import "../globals.css";
import EyeAnalytics from "@/components/analytics/EyeAnalytics";
import { BASE_METADATA } from "@/lib/seo/base";
import { fontVariables } from "@/lib/fonts";

// A third root layout, beside the globe's and the documents': the city fills the window, ships no
// Cesium and shares only the site's own style. Going between it and the map is a full page load, so
// one graphics engine is always gone before the next one starts.

export const metadata: Metadata = { ...BASE_METADATA, title: "Drop in - Embedding Atlas", robots: { index: false } };

export const viewport: Viewport = {
  colorScheme: "light dark",
  width: "device-width",
  initialScale: 1,
  // The interface pads itself round the notch and the home indicator.
  viewportFit: "cover",
};

/** The theme picked on the map, before the first paint. */
const THEME_INIT = `(function(){try{var t=localStorage.getItem("eye-chrome-theme");if(t==="dark"){document.documentElement.classList.add("dark");document.documentElement.style.colorScheme="dark"}}catch(e){}})();`;

export default function DropLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${fontVariables} h-full antialiased`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT }} />
      </head>
      <body className="h-full overflow-hidden overscroll-none bg-background text-foreground">
        {children}
        <EyeAnalytics />
      </body>
    </html>
  );
}
