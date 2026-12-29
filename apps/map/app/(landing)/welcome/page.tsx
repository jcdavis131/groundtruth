import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { PROMISE, PROOF_LINE, absoluteUrl } from "@/lib/seo/base";

// The welcome page: the papercraft observatory as a full-bleed hero, with
// the Atlas's own promise set over it on the paper veil. Every line of copy
// is the site's real copy (lib/seo/base.ts) or a plain name for a real
// route; the artwork is generated and says so on the page. No counts, no
// claims the record cannot back.

export const metadata: Metadata = {
  title: "Welcome",
  description: PROMISE,
  alternates: { canonical: absoluteUrl("/welcome") },
  openGraph: {
    title: "Welcome - Embedding Atlas",
    description: PROMISE,
    url: absoluteUrl("/welcome"),
    images: [
      {
        url: "/papercraft-observatory.webp",
        width: 1200,
        height: 1500,
        alt: "Generated papercraft artwork: a paper observatory diorama around a globe, with paper satellites, clouds and telescopes",
      },
    ],
  },
};

const DOORS = [
  {
    href: "/",
    name: "The globe",
    line: "Ask about a US place on the map itself, and read the cited, dated record that answers.",
  },
  {
    href: "/catalog",
    name: "The catalogue",
    line: "Browse and search the public records the Atlas can cite, each with its source.",
  },
  {
    href: "/place",
    name: "Place records",
    line: "Start from a place and see where its record comes from, when it was read, and what it leaves out.",
  },
] as const;

export default function WelcomePage() {
  return (
    <main>
      <section className="papercraft-hero relative isolate flex min-h-dvh flex-col overflow-hidden">
        <div className="papercraft-drift absolute inset-0 -z-10" aria-hidden>
          <Image
            src="/papercraft-observatory.webp"
            alt=""
            fill
            preload
            sizes="100vw"
            className="papercraft-art object-cover"
          />
        </div>
        <div className="papercraft-veil absolute inset-0 -z-10" aria-hidden />

        <header className="flex items-center justify-between gap-4 px-5 pt-5 sm:px-10 sm:pt-7">
          <Link
            href="/welcome"
            className="font-display text-[15px] font-semibold tracking-[0.14em] uppercase"
          >
            Embedding Atlas
          </Link>
          <nav aria-label="Atlas" className="flex items-center gap-5 text-[13px]">
            <Link href="/" className="underline-offset-4 hover:underline">
              Globe
            </Link>
            <Link href="/catalog" className="underline-offset-4 hover:underline">
              Catalogue
            </Link>
            <Link href="/place" className="hidden underline-offset-4 hover:underline sm:inline">
              Places
            </Link>
          </nav>
        </header>

        <div className="flex flex-1 flex-col justify-end px-5 pb-10 sm:justify-center sm:px-10 sm:pb-16 lg:px-16">
          <div className="papercraft-rise max-w-[34rem]">
            <p className="mb-4 font-mono text-[11px] tracking-[0.22em] uppercase opacity-80">
              A public record, cited and dated
            </p>
            <h1 className="font-display text-[clamp(2.6rem,7vw,5.2rem)] leading-[0.98] font-semibold text-balance">
              Ask about a place. Read its record.
            </h1>
            <p className="mt-5 max-w-[30rem] text-[17px] leading-relaxed text-pretty">
              {PROMISE}
            </p>

            <form
              role="search"
              action="/catalog"
              method="get"
              className="mt-8 flex max-w-[30rem] items-stretch gap-2"
            >
              <label htmlFor="welcome-search" className="sr-only">
                Search places, records and layers
              </label>
              <input
                id="welcome-search"
                type="search"
                name="q"
                autoComplete="off"
                enterKeyHint="search"
                placeholder="Search a place or record"
                className="h-12 min-w-0 flex-1 rounded-[3px] border border-[var(--rule-firm)] bg-[var(--card)] px-4 text-[15px] text-[var(--card-foreground)] placeholder:text-[var(--muted-foreground)] focus:outline-2 focus:outline-offset-2 focus:outline-[var(--ring)] [&::-webkit-search-cancel-button]:hidden"
              />
              <button
                type="submit"
                className="h-12 shrink-0 rounded-[3px] bg-[var(--primary)] px-5 font-display text-[14px] font-semibold text-[var(--primary-foreground)] transition-transform duration-200 hover:-translate-y-px focus:outline-2 focus:outline-offset-2 focus:outline-[var(--ring)] active:translate-y-0"
              >
                Search
              </button>
            </form>

            <div className="mt-5 flex flex-wrap items-center gap-x-6 gap-y-2 text-[14px]">
              <Link href="/" className="font-display font-semibold underline underline-offset-4">
                Open the globe
              </Link>
              <Link href="/catalog" className="underline underline-offset-4">
                Browse the catalogue
              </Link>
            </div>

            <p className="mt-8 max-w-[30rem] border-t border-[var(--rule-firm)] pt-4 font-mono text-[11.5px] leading-relaxed opacity-85">
              {PROOF_LINE}
            </p>
          </div>
        </div>

        <p className="absolute right-5 bottom-4 hidden max-w-[16rem] text-right font-mono text-[10.5px] leading-snug text-[#f2ead8] [text-shadow:0_1px_8px_rgba(10,20,24,0.65)] sm:block">
          Generated papercraft artwork — an observatory diorama, not data.
        </p>
      </section>

      <section aria-label="Ways in" className="px-5 py-12 sm:px-10 sm:py-16 lg:px-16">
        <h2 className="font-display text-[clamp(1.5rem,3vw,2.1rem)] font-semibold">
          Three ways in
        </h2>
        <div className="mt-8 grid gap-px overflow-hidden rounded-[3px] border border-[var(--rule-firm)] bg-[var(--rule-firm)] md:grid-cols-3">
          {DOORS.map((door) => (
            <Link
              key={door.href}
              href={door.href}
              className="group bg-[var(--card)] p-6 text-[var(--card-foreground)] transition-colors duration-200 hover:bg-[var(--background)] focus:outline-2 focus:-outline-offset-2 focus:outline-[var(--ring)] sm:p-7"
            >
              <span className="font-display text-[19px] font-semibold underline-offset-4 group-hover:underline">
                {door.name}
              </span>
              <span className="mt-3 block text-[14.5px] leading-relaxed opacity-90">
                {door.line}
              </span>
              <span aria-hidden className="mt-5 block font-mono text-[12px]">
                →
              </span>
            </Link>
          ))}
        </div>
        <p className="mt-8 font-mono text-[11px] leading-relaxed opacity-75 sm:hidden">
          Generated papercraft artwork above — an observatory diorama, not data.
        </p>
        <footer className="mt-10 flex flex-wrap gap-x-6 gap-y-2 border-t border-[var(--border)] pt-5 text-[13px]">
          <Link href="/" className="underline-offset-4 hover:underline">
            Globe
          </Link>
          <Link href="/catalog" className="underline-offset-4 hover:underline">
            Catalogue
          </Link>
          <Link href="/place" className="underline-offset-4 hover:underline">
            Places
          </Link>
          <Link href="/lineage" className="underline-offset-4 hover:underline">
            Lineage
          </Link>
        </footer>
      </section>
    </main>
  );
}
