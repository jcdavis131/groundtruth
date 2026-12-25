"use client";
// The front door: a real search form and a plain link to the catalogue, in the
// server HTML so a phone and a crawler get them before any JavaScript runs.
// Without JavaScript the form lands on /catalog; once the page is live a tap
// opens the search palette, and Enter carries what was typed into it.

import { useId } from "react";
import { Search } from "lucide-react";
import { useGlobe } from "@/lib/store/globe";

export function SiteSearch({ className = "" }: { className?: string }) {
  const setSearchOpen = useGlobe((s) => s.setSearchOpen);
  const id = useId();
  return (
    <form
      role="search"
      action="/catalog"
      method="get"
      className={`relative flex min-w-0 items-center ${className}`}
      onSubmit={(e) => {
        e.preventDefault();
        const input = e.currentTarget.elements.namedItem("q") as HTMLInputElement | null;
        setSearchOpen(true, input?.value.trim() ?? "", true);
        if (input) input.value = "";
      }}
    >
      <label htmlFor={id} className="sr-only">
        Search places, records and layers
      </label>
      <Search className="pointer-events-none absolute left-3 size-4 text-muted-foreground max-[399px]:left-2.5" aria-hidden />
      <input
        id={id}
        type="search"
        name="q"
        autoComplete="off"
        enterKeyHint="search"
        placeholder="Search a place or record"
        // A tap or click opens the palette straight away (no focus, so a phone
        // does not zoom into this field first); the keyboard types here and
        // Enter hands the text over. The browser's own clear button could never be
        // clicked here, and it takes room from the placeholder on a phone. On the smallest
        // phones the text and its edges are a little tighter, or its end would be cut off.
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          setSearchOpen(true, e.currentTarget.value.trim());
        }}
        className="h-11 w-full min-w-0 rounded-md border border-border bg-background/80 pl-9 pr-3 text-[15px] text-foreground placeholder:text-muted-foreground max-[399px]:pr-2 max-[399px]:pl-8 max-[399px]:placeholder:text-sm focus:border-primary focus:outline-none [&::-webkit-search-cancel-button]:hidden"
      />
    </form>
  );
}

/** A plain link: the catalogue is the other root layout, so this is a full navigation anyway. */
export function CatalogLink({ className = "" }: { className?: string }) {
  return (
    <a
      href="/catalog"
      className={`flex h-11 shrink-0 items-center px-2 text-[13px] text-foreground underline underline-offset-4 hover:text-primary ${className}`}
    >
      Catalogue
    </a>
  );
}

/** Real places to start from, so first value is one tap instead of a blank field. */
export const EXAMPLE_QUERIES = ["Austin, Texas", "Travis County, Texas"] as const;

export function ExampleChips({ className = "" }: { className?: string }) {
  const setSearchOpen = useGlobe((s) => s.setSearchOpen);
  return (
    <div className={`flex min-w-0 items-center gap-1.5 ${className}`} aria-label="Example searches">
      <span className="hud-label shrink-0 text-[9px]">Try</span>
      {EXAMPLE_QUERIES.map((q) => (
        <button
          key={q}
          type="button"
          onClick={() => setSearchOpen(true, q, true)}
          // Without the "!" the class does nothing: .hud-btn in globals.css sets its padding outside the layers.
          className="hud-btn min-h-9 shrink-0 px-2.5 text-[12px] max-[399px]:px-2! focus-visible:outline-2 focus-visible:outline-primary"
        >
          {q}
        </button>
      ))}
    </div>
  );
}
