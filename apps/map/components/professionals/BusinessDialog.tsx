"use client";

import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { Tabs } from "@base-ui/react/tabs";
import { ArrowUpRight, ChevronDown, Copy, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import FadeContent from "@/components/react-bits/FadeContent";
import { Dialog, DialogClose, DialogDescription, DialogOverlay, DialogPortal, DialogTitle } from "@/components/ui/dialog";
import { currentShare, shareUrl } from "@/lib/globe/share";
import { GUIDE_BY_ID, type ProfessionalGuide } from "@/lib/personas/guides";
import { useLens } from "@/lib/personas/store";

const PUBLIC_ORIGIN = "https://www.arxiviq.com";
const MCP_URL = `${PUBLIC_ORIGIN}/api/mcp`;
const MCP_DOCS = "https://github.com/jcdavis131/groundtruth/blob/master/apps/map/docs/MCP.md";
const focusStyle = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
const linkStyle = `inline-flex min-h-11 items-center gap-1 rounded-sm text-primary underline underline-offset-3 ${focusStyle}`;
const tabStyle = `min-h-11 min-w-0 rounded-sm border border-transparent px-1.5 text-xs font-medium text-muted-foreground hover:text-foreground data-active:border-border data-active:bg-background data-active:text-foreground sm:text-sm ${focusStyle}`;

type CopyStatus = "idle" | "copied" | "failed";

function CopyValue({ label, value, code = true }: { label: string; value: string; code?: boolean }) {
  const [status, setStatus] = useState<CopyStatus>("idle");
  const latestAttempt = useRef(0);

  useEffect(() => () => { latestAttempt.current += 1; }, []);

  async function copy() {
    const attempt = ++latestAttempt.current;
    setStatus("idle");
    try {
      await navigator.clipboard.writeText(value);
      if (latestAttempt.current === attempt) setStatus("copied");
    } catch {
      if (latestAttempt.current === attempt) setStatus("failed");
    }
  }

  return (
    <div className="min-w-0 rounded-md border border-border bg-background/60 p-2.5">
      <div className={`select-text text-[13px] leading-relaxed text-foreground [overflow-wrap:anywhere] ${code ? "font-mono" : ""}`}>
        {code ? <code>{value}</code> : <p>{value}</p>}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
        <button
          type="button"
          onClick={() => void copy()}
          className={`inline-flex min-h-11 items-center gap-2 rounded-sm border border-border px-3 text-xs font-medium text-foreground hover:bg-accent ${focusStyle}`}
        >
          <Copy aria-hidden="true" className="size-3.5" />
          {label}
        </button>
        <p role="status" className="max-w-full text-xs leading-snug text-muted-foreground">
          {status === "copied" && "Copied."}
          {status === "failed" && "Clipboard unavailable. Select and copy the text above."}
        </p>
      </div>
    </div>
  );
}

function captureMapLinks() {
  const view = currentShare();
  const link = shareUrl({ ...view, embed: false });
  const embedUrl = shareUrl({ ...view, embed: true }).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  return { link, embedCode: `<iframe src="${embedUrl}" title="Arxiviq map" height="560" style="width:100%;border:0" loading="lazy"></iframe>` };
}

function BusinessTabs({ guide }: { guide: ProfessionalGuide }) {
  const [{ link, embedCode }] = useState(captureMapLinks);
  const apiUrl = `${PUBLIC_ORIGIN}${guide.apiPath}`;

  return (
    <Tabs.Root defaultValue="share" className="min-w-0 space-y-4 px-4 pb-4 pt-3 sm:px-5 sm:pb-5">
      <Tabs.List aria-label="Ways to use ArxivIQ" className="grid grid-cols-3 gap-1 rounded-md border border-border bg-muted/40 p-1">
        <Tabs.Tab value="share" className={tabStyle}>Share a view</Tabs.Tab>
        <Tabs.Tab value="ai" className={tabStyle}>Connect AI</Tabs.Tab>
        <Tabs.Tab value="api" className={tabStyle}>Use API</Tabs.Tab>
      </Tabs.List>

      <Tabs.Panel value="share" className={`min-w-0 rounded-sm ${focusStyle}`}>
        <FadeContent key="share" className="space-y-2.5">
          <p className="text-sm leading-relaxed text-muted-foreground">
            Send someone this map position and its layers. The link keeps the time setting and loads available source data when opened.
          </p>
          <CopyValue key={link} label="Copy map link" value={link} />
          <details className="group border-t border-border pt-1">
            <summary className={`flex min-h-11 cursor-pointer list-none items-center gap-1.5 rounded-sm text-sm font-medium text-foreground marker:hidden [&::-webkit-details-marker]:hidden ${focusStyle}`}>
              <ChevronDown aria-hidden="true" className="size-4 group-open:rotate-180" />
              Embed this view
            </summary>
            <CopyValue key={embedCode} label="Copy iframe code" value={embedCode} />
          </details>
        </FadeContent>
      </Tabs.Panel>

      <Tabs.Panel value="ai" className={`min-w-0 rounded-sm ${focusStyle}`}>
        <FadeContent key="ai" className="space-y-2.5">
          <p className="text-sm leading-relaxed text-muted-foreground">
            Use an AI client that supports remote MCP over Streamable HTTP. The ArxivIQ server needs no API key.
          </p>
          <ol className="list-decimal space-y-1 pl-5 text-sm leading-snug text-foreground">
            <li>Open your AI client’s MCP server settings.</li>
            <li>Add a remote server, choose Streamable HTTP, and paste this URL.</li>
            <li>Save the server and try the prompt below.</li>
          </ol>
          <CopyValue label="Copy MCP URL" value={MCP_URL} />
          <h3 className="pt-0.5 text-sm font-medium text-foreground">Example prompt</h3>
          <CopyValue key={guide.aiPrompt} label="Copy prompt" value={guide.aiPrompt} code={false} />
          <a href={MCP_DOCS} target="_blank" rel="noreferrer" className={linkStyle}>
            MCP setup guide <ArrowUpRight aria-hidden="true" className="size-3.5" />
          </a>
        </FadeContent>
      </Tabs.Panel>

      <Tabs.Panel value="api" className={`min-w-0 rounded-sm ${focusStyle}`}>
        <FadeContent key="api" className="space-y-2.5">
          <h3 className="text-sm font-medium text-foreground">{guide.apiLabel}</h3>
          <p className="text-sm leading-relaxed text-muted-foreground">
            Use this public JSON endpoint in a script or analysis tool. Keep source, time, and missing-data fields with the values you use.
          </p>
          <CopyValue key={apiUrl} label="Copy request URL" value={apiUrl} />
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            <a href={apiUrl} target="_blank" rel="noreferrer" className={linkStyle}>
              Open JSON <ArrowUpRight aria-hidden="true" className="size-3.5" />
            </a>
            <a href="/api/openapi" target="_blank" rel="noreferrer" className={linkStyle}>
              OpenAPI <ArrowUpRight aria-hidden="true" className="size-3.5" />
            </a>
            <a href="/catalog" target="_blank" rel="noreferrer" className={linkStyle}>
              Data catalog <ArrowUpRight aria-hidden="true" className="size-3.5" />
            </a>
          </div>
        </FadeContent>
      </Tabs.Panel>
    </Tabs.Root>
  );
}

export default function BusinessDialog() {
  const open = useLens((state) => state.connectOpen);
  const setOpen = useLens((state) => state.setConnectOpen);
  const personaId = useLens((state) => state.personaId);
  const guide = GUIDE_BY_ID[personaId ?? "explorer"];
  const closeButton = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null>(null);

  useEffect(() => useLens.subscribe((state, prior) => {
    if (state.connectOpen && !prior.connectOpen) {
      const active = document.activeElement;
      opener.current = active instanceof HTMLElement && active !== document.body ? active : null;
    }
  }), []);

  function resolveFinalFocus() {
    if (opener.current?.isConnected && opener.current.getClientRects().length) return true;
    const triggers = document.querySelectorAll<HTMLElement>("#professional-lens-trigger");
    return Array.from(triggers).find((trigger) => trigger.getClientRects().length > 0) ?? true;
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogPortal>
        <DialogOverlay className="bg-black/45 data-open:animate-none data-closed:animate-none" />
        <DialogPrimitive.Popup
          initialFocus={closeButton}
          finalFocus={resolveFinalFocus}
          className="hud-panel fixed top-1/2 left-1/2 z-50 max-h-[88dvh] w-[min(600px,calc(100%-1.5rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto overscroll-contain text-foreground outline-none"
        >
          <header className="relative border-b border-border px-4 pb-3 pt-4 pr-14 sm:px-5 sm:pt-5 sm:pr-16">
            <DialogTitle className="hud-display text-xl font-semibold leading-tight sm:text-2xl">Use in your business</DialogTitle>
            <DialogDescription className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{guide.outcome}</DialogDescription>
            <DialogClose
              ref={closeButton}
              type="button"
              aria-label="Close business options"
              className={`absolute right-2 top-2 grid size-11 place-items-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground ${focusStyle}`}
            >
              <X aria-hidden="true" className="size-4" />
            </DialogClose>
          </header>
          {open && <BusinessTabs guide={guide} />}
        </DialogPrimitive.Popup>
      </DialogPortal>
    </Dialog>
  );
}
