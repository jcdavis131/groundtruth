# More tests of the page

`node tools/page-test.mjs page` runs its own tests and then those of every `.mjs` file in this folder, in the order of their names.
Each piece of work brings its own file, so that two pull requests never meet in one.

```js
// tools/page/example.mjs
import assert from "node:assert/strict";
export default ({ test, visit }) => {
  test("the mini-map has its place on a desktop", async () => {
    const v = await visit();
    assert.ok(await v.page.locator("#minimap").isVisible());
    assert.deepEqual(v.trouble, []);
    await v.close();
  });
};
```

In the log this test is called `page: example: the mini-map has its place on a desktop`; `node tools/page-test.mjs page example:` runs this file alone.

The function gets these helpers. They are made in `page-test.mjs`, which must not be imported: the file would wait for itself and count as a failed test.

- `test(name, run)`: adds one test. It fails when `run` throws, or after two minutes.
- `visit(options)`: opens the page with every request answered from saved replies, and by default waits for the landing. The options are in the first line of
  the function. `answer: (url) => ...` gives other replies, or a promise of one that comes late or never, `realLook: true` takes the real renderer. Back come `page`, `ctx`, `seen` (the requests),
  `trouble` (errors of the page), `log(f)` and `close()`.
- `replies`: the saved replies `scene`, `oldScene`, `terrain`, `tiles` and `photo`. `isStreets`, `isTiles` and `isOld` tell which one an address asks for.
- `drawn(page)`: waits for three more pictures. `goBy(page, 0)`: on foot; 1 is by car, 2 is in the air. `until(ok, what, ms)`: waits until `ok()` is true.
- `steps(page)`: takes out what the controls have sent to the engine so far. `tidy(page, width, height)`: every control is big enough and none overlap.
  `shot(page, name)`: a picture in `out/page/`.
- `browser` and `origin`: the browser itself and the address of the page (`origin + "/drop/index.html"`), for a test that needs its own requests. Such a test
  answers every `/api/` address itself, or the live site is asked (not on GitHub: `DROP_SITE` leads nowhere there). It also answers the two services that the
  page asks directly, `planetarycomputer.microsoft.com` (photos) and `elevation.nationalmap.gov` (heights): the browser reaches this machine alone, so a
  request that nobody answers fails.

Two rules:

- Wait for what should happen (`drawn`, `until`, `page.waitForFunction`), never for a fixed time: GitHub's machines draw slowly. A fixed time is only right
  where nothing should happen.
- A test that sometimes fails holds up everybody. Repair it; do not skip it and do not run it again until it passes.

A file that cannot be loaded, is not ready after 20 seconds, has no `export default` function or adds no test counts as a failed test;
`node --check tools/page/example.mjs` names the line of a slip in the writing. Anything else in this folder is a failed test too, for example a folder or a
`.js` file, so that no test is passed over in silence. Only this README and names that begin with a dot are left alone.

When a test fails, the log shows the words that stood on the page and the page's own errors.
