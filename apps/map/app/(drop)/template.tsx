import Carry from "@/components/dropin/Carry";
import { dropInOn } from "@/lib/dropin/setting";

// Round every page of the city: the map's last picture stays until the city has drawn its first.
export default function DropTemplate({ children }: { children: React.ReactNode }) {
  return (
    <>
      {dropInOn() && <Carry />}
      {children}
    </>
  );
}
