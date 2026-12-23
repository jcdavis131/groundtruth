import Link from "next/link";
import { DROP_PATH } from "@/lib/dropin/setting";
import { PLACES } from "@/lib/dropin/places";

/** /drop without a place in its address: a few to start with, and the map. */
export default function NoPlace() {
  const link = "inline-flex min-h-11 items-center rounded-md border border-border px-4 text-[13px] font-medium text-foreground hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
  return (
    <main className="grid h-full place-items-center overflow-auto p-6">
      <div className="hud-panel w-full max-w-md p-5">
        <h1 className="hud-display text-lg font-semibold">Drop in where?</h1>
        <p className="mt-1 text-[13px] text-muted-foreground">Pick a spot on the globe, or start in one of these places.</p>
        <ul className="mt-4 flex flex-wrap gap-2">
          {PLACES.map((p) => (
            <li key={p.city}><a href={`${DROP_PATH}?lat=${p.lat}&lon=${p.lon}&hd=${p.hd}`} title={p.at} className={link}>{p.city}</a></li>
          ))}
        </ul>
        <Link href="/" className="mt-4 inline-flex min-h-11 items-center text-[13px] text-primary underline underline-offset-4">Back to the globe</Link>
      </div>
    </main>
  );
}
