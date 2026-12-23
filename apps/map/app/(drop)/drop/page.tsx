import { notFound } from "next/navigation";
import { preload, preloadModule } from "react-dom";
import DropCity from "@/components/drop/DropCity";
import NoPlace from "@/components/drop/NoPlace";
import { dropInOn } from "@/lib/dropin/setting";
import { ENGINE_BASE, ENGINE_URL } from "@/lib/drop/engine";
import { readEntry } from "@/lib/drop/entry";

// /drop?lat&lon&h&hd&p&...&from : the city, in the page. Nothing here unless the build has DROP_IN.
export default async function DropPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!dropInOn()) notFound();
  const entry = readEntry(await searchParams);
  // Named in the HTML also without a place: the map reads this page on the way down to fetch its files early.
  preloadModule(ENGINE_URL, { as: "script" });
  for (const f of ["core", "scout", "director"]) preload(`${ENGINE_BASE}${f}.wasm`, { as: "fetch", crossOrigin: "anonymous" });
  // The key: another address is another visit, with everything of the last one gone.
  return entry ? <DropCity key={JSON.stringify(entry)} entry={entry} /> : <NoPlace />;
}
