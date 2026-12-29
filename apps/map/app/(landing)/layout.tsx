import type { Metadata, Viewport } from "next";
import "../globals.css";
import EyeAnalytics from "@/components/analytics/EyeAnalytics";
import { BASE_METADATA, BASE_DESCRIPTION } from "@/lib/seo/base";
import { fontVariables } from "@/lib/fonts";

// A third root layout, beside the globe's and the documents'. The welcome
// page is a full-bleed landing surface: it scrolls like a document, keeps
// the paper / night-board chrome theme like the globe, and ships no Cesium
// and no QueryClientProvider — the only island is Web Analytics, as on the
// documents. The globe at / is untouched by this route.

export const metadata: Metadata = {
  ...BASE_METADATA,
  title: { template: "%s - Embedding Atlas", default: "Embedding Atlas" },
  description: BASE_DESCRIPTION,
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#c9c3b4" },
    { media: "(prefers-color-scheme: dark)", color: "#161719" },
  ],
  colorScheme: "light dark",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

// Same pre-paint theme pick as the globe root, so a stored night-board
// preference carries over and there is no flash. `?theme=dark|light`
// overrides the stored preference for the session.
const THEME_INIT = `(function(){try{var q=new URLSearchParams(location.search).get("theme");var t=q==="dark"||q==="light"?q:localStorage.getItem("eye-chrome-theme");var d=document.documentElement;if(t==="dark"){d.classList.add("dark");d.style.colorScheme="dark"}else{d.classList.remove("dark");d.style.colorScheme="light"}}catch(e){}})();`;

export default function LandingLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${fontVariables} antialiased`} style={{ height: "auto" }}>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT }} />
      </head>
      <body
        className="min-h-dvh bg-background text-foreground"
        style={{ height: "auto" }}
      >
        {children}
        <EyeAnalytics />
      </body>
    </html>
  );
}
