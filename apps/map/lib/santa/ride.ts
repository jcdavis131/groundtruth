// Whether the camera rides along with Santa: it flies to him first and rides from the landing on,
// until a finger or the mouse takes the globe. A flight that lands after that changes nothing, or
// a child who touches the globe too early could not turn it any more.

export function createRide(fly: (landed: () => void) => void) {
  let turn = 0;
  let riding = false;
  return {
    riding: () => riding,
    start() {
      const mine = ++turn;
      riding = false;
      fly(() => { if (mine === turn) riding = true; });
    },
    stop() {
      turn++;
      riding = false;
    },
  };
}
