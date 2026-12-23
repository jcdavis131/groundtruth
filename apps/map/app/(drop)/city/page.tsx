import { notFound } from "next/navigation";
import DropCity from "@/components/drop/DropCity";
import NoPlace from "@/components/drop/NoPlace";
import { dropInOn } from "@/lib/dropin/setting";
import { ENGINE_BASE, ENGINE_URL } from "@/lib/drop/engine";
import { readEntry } from "@/lib/drop/entry";

// /city?lat&lon&h&hd&p&...&from : the city, in the page. Nothing here unless the build has DROP_IN.
export default async function DropPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!dropInOn()) notFound();
  const entry = readEntry(await searchParams);
  return (
    <>
      {/* Named in the HTML, also without a place: the map reads this page on the way down to fetch its files early (lib/dropin/cityWarm.ts). */}
      <link rel="modulepreload" href={ENGINE_URL} />
      {["core", "scout", "director"].map((f) => <link key={f} rel="preload" as="fetch" crossOrigin="anonymous" href={`${ENGINE_BASE}${f}.wasm`} />)}
      {/* The key: another address is another visit, with everything of the last one gone. */}
      {entry ? <DropCity key={JSON.stringify(entry)} entry={entry} /> : <NoPlace />}
    </>
  );
}
