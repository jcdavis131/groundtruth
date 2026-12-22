// The compositor can miss frames while JS and controls are still available.
// One shared monotonic cursor prevents the timer and RAF from counting the
// same time twice. Drop backlog on hide and cap true stalls at six steps.
export function hudsonClock(simulate:(now:number,steps:number)=>void) {
  // Quantize absolute timestamps once, then subtract. Rounding individual
  // frame deltas can lose a tick at an exact boundary on high-refresh displays.
  const unitsPerTick=1_000_000;
  const cursor=(ms:number)=>Math.round(ms*(60*unitsPerTick/1000));
  let previous=cursor(performance.now()), fraction=0, closed=false;
  function reset(){
    previous=cursor(performance.now());
    fraction=0;
  }
  function advance(){
    if(closed || document.hidden)return;
    const now=performance.now(), current=cursor(now);
    if(current<=previous)return;
    fraction+=Math.min(6*unitsPerTick,current-previous);
    previous=current;
    const steps=Math.floor(fraction/unitsPerTick);
    fraction-=steps*unitsPerTick;
    if(steps)simulate(now,steps);
  }
  document.addEventListener("visibilitychange",reset);
  const timer=window.setInterval(advance,32);
  return {
    advance,
    dispose(){
      closed=true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange",reset);
    }
  };
}
