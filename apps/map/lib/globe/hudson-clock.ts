// The compositor can miss frames while JS and controls are still available.
// One shared monotonic cursor prevents the timer and RAF from counting the
// same time twice. Drop backlog on hide and cap true stalls at six steps.
export function hudsonClock(simulate:(now:number,steps:number)=>void) {
  let previous=performance.now(), fraction=0, closed=false;
  function reset(){
    previous=performance.now();
    fraction=0;
  }
  function advance(){
    if(closed || document.hidden)return;
    const now=performance.now();
    if(now<=previous)return;
    const elapsed=Math.min(100,now-previous);
    previous=now;
    // Keep the remainder in thousandths of a tick.
    fraction+=elapsed*60;
    const steps=Math.floor(fraction/1000);
    fraction-=steps*1000;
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
