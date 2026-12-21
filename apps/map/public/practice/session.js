// Collector for one local session. Exports are explicit and have separate schemas.
const Playtest = (() => {
  'use strict';
  const build = 'atlas-world-2026.12.20.3';

  function timing() {
    return { elapsed: 0, frames: 0, stalls: 0, longest: 0 };
  }

  function measure(stats, seconds) {
    if (!Number.isFinite(seconds) || seconds <= 0) return 0;
    stats.longest = Math.max(stats.longest, seconds);
    // A suspended tab or a large stall must never play through the next turn.
    if (seconds > 1) return -1;
    stats.frames++;
    if (seconds > 0.1) stats.stalls++;
    stats.elapsed += seconds;
    return seconds;
  }

  function report(run, path, source, label, note, width, height) {
    const event = run.events.at(-1);
    const turn = path.turns[run.next];
    const t = run.timing;
    const lines = [
      'arXivIQ · ' + build + ' · ' + label,
      (path.boat ? 'Boat' : 'Car') + ' · ' + source + ' · ' + Math.round(run.s) +
        ' of ' + Math.round(path.length) + ' m · ' + run.phase,
      'Tick ' + run.ticks + ' · ' + (run.ticks / 60).toFixed(2) +
        ' s · +' + run.penalty + ' s · ' + Math.ceil(3.6 * run.v) + ' km/h',
      run.good + '/' + run.next + ' clean · ' +
        (turn ? 'next ' + turn.side + ' in ' + Math.ceil(turn.s-run.s) + ' m · queued ' + (run.queued || 'none') : 'no turns left'),
      'View ' + width + '×' + height + ' · ' + t.stalls + ' frames over 100 ms · longest gap ' +
        Math.round(t.longest * 1000) + ' ms'
    ];
    if (event) lines.push('Last turn ' + event.expected + ' · chose ' + (event.choice || 'none') +
      ' at ' + event.kph + ' km/h · +' + event.penalty + ' s');
    if (note.trim()) lines.push(note.trim().slice(0,360));
    return lines.join('\n');
  }

  function receipt(dataset) {
    const s = dataset?.source;
    const text = value => typeof value === 'string' && value.length <= 250 ? value : null;
    const date = value => {
      if (value == null || (!Number.isFinite(value) && !text(value))) return null;
      const stamp = new Date(value);
      return Number.isFinite(stamp.getTime()) ? stamp.toISOString() : null;
    };
    return {name: text(s?.name), publisher: text(s?.publisher),
      url: /^https:\/\//i.test(text(s?.url) || '') ? s.url : null,
      license: text(s?.license), observedAt: date(s?.observedAt), retrievedAt: date(dataset?.fetchedAt)};
  }

  function geojson(scene, path) {
    const terrain = path.up == null ? null : receipt(scene.terrain);
    return {
      type:'Feature',
      properties:{
        distanceM:path.length, turns:path.turns.length, estimatedAscentM:path.up,
        estimatedDescentM:path.down, simulationOnly:true,
        source:receipt(scene), terrain, verticalDatum:terrain?'NAVD88':null,
        attribution:'© OpenStreetMap contributors · ODbL · https://www.openstreetmap.org/copyright',
        fields:['roads.nodeIds','roads.coordinates','roads.oneway',...(terrain?['terrain.grid.elevationsM']:[])],
        exportedAt:new Date().toISOString()
      },
      geometry:{type:'LineString', coordinates:path.points.map(p=>[p.lon,p.lat])}
    };
  }
  return {build,timing,measure,report,receipt,geojson};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=Playtest;
