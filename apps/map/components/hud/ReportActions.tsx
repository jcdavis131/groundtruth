"use client";

import { Ellipsis } from "lucide-react";
import { createContext, useContext, useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import FadeContent from "@/components/react-bits/FadeContent";
import { useGlobe } from "@/lib/store/globe";

type CopyRequest = { text: string; success: string };
type CopyAction = (request: CopyRequest) => void;
type CopyResult = { attempt: number; message: string; fallback?: string };
const CopyContext = createContext<CopyAction | null>(null);

export function ReportCopyButton({ request, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { request: () => CopyRequest | null }) {
  const copy = useContext(CopyContext);
  return <button type="button" {...props} onClick={() => {
    const payload = request();
    if (payload) copy?.(payload);
  }} />;
}

/** Keep exports and source tools together, leaving the report title room to breathe. */
export default function ReportActions({ children }: { children: ReactNode }) {
  const [result, setResult] = useState<CopyResult | null>(null);
  const latest = useRef(0);

  useEffect(() => () => { latest.current += 1; }, []);

  function reset() {
    latest.current += 1;
    setResult(null);
  }

  const copy: CopyAction = async ({ text, success }) => {
    const attempt = ++latest.current;
    setResult(null);
    try {
      await navigator.clipboard.writeText(text);
      useGlobe.getState().pushLog({ level: "info", text: success });
      if (latest.current === attempt) setResult({ attempt, message: success });
    } catch {
      useGlobe.getState().pushLog({ level: "warn", text: "Clipboard unavailable." });
      if (latest.current === attempt) {
        setResult({ attempt, message: "Clipboard unavailable. Copy the text manually below.", fallback: text });
      }
    }
  };

  return (
    <Popover onOpenChange={(open) => { if (!open) reset(); }}>
      <PopoverTrigger type="button" className="hud-btn size-9" aria-label="Report actions" title="Report actions">
        <Ellipsis className="size-4" />
      </PopoverTrigger>
      <PopoverContent aria-label="Report actions" align="end" className="max-h-[min(75dvh,var(--available-height))] w-60 overflow-y-auto overscroll-contain p-1 motion-reduce:animate-none">
        <FadeContent className="report-actions-menu">
          <p role="status" aria-atomic="true" className={result ? "px-2.5 py-1.5 text-xs leading-snug text-foreground" : undefined}>
            {result && <span key={result.attempt}>{result.message}</span>}
          </p>
          {result?.fallback !== undefined && (
            <textarea
              aria-label="Text to copy manually"
              readOnly
              rows={3}
              value={result.fallback}
              className="mb-1 block w-full resize-none select-text rounded-md border border-border bg-background p-2 text-base text-foreground sm:text-xs"
            />
          )}
          <CopyContext.Provider value={copy}>{children}</CopyContext.Provider>
        </FadeContent>
      </PopoverContent>
    </Popover>
  );
}
