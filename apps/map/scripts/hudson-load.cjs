#!/usr/bin/env node
// Node 24. Exercise the fetch/decoder boundary without a network or GPU.
'use strict';
const assert = require('node:assert/strict');
require('node:module').registerHooks({
  resolve(spec, context, next) {
    const local = /^\.\/[a-z-]+$/.test(spec) && context.parentURL?.endsWith('.ts');
    const result = next(local ? spec + '.ts' : spec, context);
    if (result.url.endsWith('.ts')) result.format = 'module-typescript';
    return result;
  },
});
const { hudsonAssets } = require('../lib/globe/hudson.ts');
async function simulate(mode, expectedRequests) {
  const outer = new AbortController();
  let count = 0, closed = 0;
  const timers = new Set();
  const save = { fetch, setTimeout, clearTimeout, createImageBitmap: global.createImageBitmap };
  global.setTimeout = (fn, delay) => {
    const handle = { fn, delay };
    timers.add(handle);
    return handle;
  };
  global.clearTimeout = handle => timers.delete(handle);
  const expire = () => { for (const t of timers) if (t.delay === 15000) t.fn(); };
  global.fetch = async (url, options) => {
    if (url.endsWith('.png')) return new Response(null, {status: 404});
    if (url.endsWith('.json')) return Response.json({ buildings: [{ heightM: 12 }] });
    count++;
    if (count > 1) assert.equal(options.cache, 'reload');
    if (mode === 'abort') outer.abort();
    if (mode === 'timeout' && count === 1) expire();
    options.signal.throwIfAborted();
    return new Response('stub');
  };
  global.createImageBitmap = async () => {
    if (mode === 'slow') {
      expire();
      assert(![...timers].some(t => t.delay === 15000), 'decode has a network deadline');
    }
    if (mode === 'bad' || (mode === 'decode' && count === 1)) throw Error('bad image');
    if (mode === 'exit') outer.abort();
    return {width: 3584, height: 2560, close: () => { closed++; }};
  };
  try {
    if (['abort', 'exit', 'bad'].includes(mode)) {
      await assert.rejects(hudsonAssets(outer.signal));
    } else {
      const assets = await hudsonAssets(outer.signal);
      assert.equal(assets.relief, null);
      assets.image.close();
    }
    assert.equal(count, expectedRequests, mode);
    assert.equal(closed, ['bad', 'abort'].includes(mode) ? 0 : 1, mode);
    assert.equal(timers.size, 0, mode);
  } finally { Object.assign(global, save); }
}
async function main() {
  for (const mode of ['normal', 'slow', 'abort', 'exit']) await simulate(mode, 1);
  for (const mode of ['timeout', 'decode', 'bad']) await simulate(mode, 2);
  console.log('7 Hudson load checks passed');
}
main().catch(e => { console.error(e); process.exitCode = 1; });
