# The preview pass

`apps/map/scripts/live-check.mjs` is the preview pass as a script. A map PR's preview gets the same four checks every time. The human look at the preview stays Cam's; this script does not stand in for it.

## What it checks

Each line is one assertion, counted in the last line (`live-check: N assertions, M failed`). Exit code 1 on any failure, 2 on a usage error.

| Check | Fails when |
|---|---|
| Front door: `GET /` answers 200 itself, and the server HTML has an `<h1>` | any other status. A redirect is not followed: a 3xx fails both assertions and the message names the host it points to, so a protected preview that sends you to a login page cannot pass on the login page's `<h1>`. Also fails with no `<h1>` before JavaScript runs |
| `POST /api/mcp` `initialize` carries `instructions` | the field is missing or empty |
| `tools/list` names exactly `EXPECTED_TOOL_NAMES` (`lib/mcp/expectedTools.mjs`, the list `lib/mcp/server.test.ts` also uses) | a name is missing or an unlisted tool appears; the message names it |
| `_meta["anthropic/alwaysLoad"]` is true on `world_context` and on no other tool | any other count or name |
| `world_context {"fips":"01097"}` (the recorded fixture place, `lib/mcp/__fixtures__/world/mobile_01097.json`) has the baseline's shape | top-level keys, a topic's keys or item count, or `coverageStatus.status` differ. Values may differ |

The shape comparison is strict on item counts. Live feeds can move them, and a sub-route that times out on one side (production's dams route did once while this was written) shows as a diff. Re-run once before reading it as a regression, and read the named topic.

## Running it

```
node apps/map/scripts/live-check.mjs <origin> [--cookie-jar <file>] [--bypass-header] [--baseline <file | origin>] [--ref <deployment id | head sha>]
```

- `--baseline` is master's reply. By default it is `scripts/live-check.baseline.01097.json`, the shape recorded from `https://www.arxiviq.com` on 2026-11-26 (production serves master). To compare against master as it is now, pass `--baseline https://www.arxiviq.com`. The baseline is fetched with no credentials. Re-record with `--record-baseline <file>` after a PR that changes the reply's shape on purpose.
- `--cookie-jar` sends the cookies in a curl cookie jar for the origin's host.
- `--bypass-header` sends `x-vercel-protection-bypass` with the value of the `VERCEL_AUTOMATION_BYPASS_SECRET` environment variable. The value is never a command-line argument and is never printed.
- `--ref` names what this run checked (see the run id, below).

## Production health check

The scheduled and manually dispatched production workflow runs the same front door, MCP initialization and tool list checks. Its county assertion checks the live response against the expected server version and `world_context` output schema in `lib/mcp/server.lock.json`. It requires the Census identity for county `01097`, the eight default topics, substantive sourced data, and typed coverage for missing data. Live counts and optional coverage fields can change as publishers update their data. Query caps and publisher absences remain visible in the log. Failed, timed out, uncited, or unloaded data reported in the response fails the check.

Production mode also checks Drop in, after the checks above. A preview is never asked these: it has no kept cells, so each pull request would send a question to a volunteer's map server.

| Check | Fails when |
|---|---|
| `/drop` leads to the page | it does not redirect to `/drop/index.html` on the same site, the page is not there, or it does not load `main.js` |
| `main.js` is there | it is not there, not served as JavaScript, or does not load the engine |
| `drop.wasm` is there | it is not there, not served as `application/wasm`, or not a whole wasm file |
| The kept cell in Austin, `/api/world/cell?cx=-9399&cy=3363`, has streets | the reply is not a city cell, or has no streets |
| The ground of that cell, the same address with `&part=ground`, has heights | the reply has no ground heights, or not all. This is the page's question everywhere outside the US; inside, it asks USGS first |
| The weather there, `/api/weather?lats=30.27&lons=-97.74`, answers | the reply has no reading, or one more than 3 hours old |

Busy is not broken. A 429, a 503 of the cell service that says when to come back, and a refusal of Open-Meteo (also when the US weather service stands in for it) are printed as `busy <check>: <why>`. A busy check has neither passed nor failed: it is in neither number of the last line, which then ends in `, 1 busy (neither passed nor failed)`, and it does not change the exit code. The page, `main.js` and `drop.wasm` are never busy. Nobody is mailed about a busy check, so one that is busy week after week needs somebody who looks at the runs.

What it costs: at most 8 requests a run, seven and one repeat in the whole run. Only a request that got no answer or a 5xx is asked again, after the time the reply names, at least 9 seconds because the cell service repeats a failure for 8, and not if that is over 30 seconds. The site keeps the cell for a week and then serves the old one while it makes a new one, so a weekly run may cause one new cell. That is one question to one volunteer's map server, a second one when the first is silent for 3 seconds, and more only when they fail; a visitor who lands in a new place needs that cell and the ones around it. The ground comes from open data on S3, the weather is one question to Open-Meteo.

What it does not see: whether the page runs in a browser, and whether a place that nobody has opened yet can be built. A kept cell answers also when all map servers are down.

From the repository root, with the map app's locked dependencies installed:

```sh
node apps/map/scripts/live-check.mjs https://www.arxiviq.com --production-contract --ref <deployment-id-or-head-sha>
```

The workflow installs those dependencies with `npm ci --ignore-scripts` in `apps/map`. The preview comparison runs with Node alone. `--production-contract` cannot be combined with `--baseline` or `--record-baseline`.

## How the loop runs it on a protected preview

Two rules, both from the finding that led to PR #36 (a preview could not answer `world_context` because its own sub-requests were refused). Two separate things need credentials:

1. **The loop's own requests to the preview** (front door, `/api/mcp`). They use a share link or the automation header. With a share link: open `https://<preview>/?_vercel_share=<token>` once with `curl -c jar.txt -L`, which stores the cookies Vercel sets, then pass `--cookie-jar jar.txt`; the jar is sent whole for the preview's host. Where the loop holds the automation secret instead, export `VERCEL_AUTOMATION_BYPASS_SECRET` and pass `--bypass-header`.

   **Where the share token comes from.** The loop mints it itself with the Vercel connector's `get_access_to_vercel_url` (give it the preview URL and the team; it returns the `?_vercel_share=` URL). No one has to supply it. The link expires in about 23 hours, so mint a fresh one per run rather than keeping one. After the `curl -c` step the jar holds one HttpOnly cookie, `_vercel_jwt`, for the preview's host; curl writes it with a `#HttpOnly_` prefix, which the script's cookie-jar reader strips (`cookieHeaderFor`). Treat the token and the jar like a password: do not print either, do not paste them into a PR or a ledger row, and delete `jar.txt` after the run.
2. **The server's sub-requests from `/api/mcp` to its own origin.** The script cannot supply these. PR #36 put them in the route's own code: `app/api/mcp/route.ts` adds the bypass header itself, only on a preview, only to its own origin, from the deployment's `VERCEL_AUTOMATION_BYPASS_SECRET`. If that secret is not enabled in the project, `world_context` answers `auth refusal` on a preview and the last two assertions fail. That is the check working, not a script bug.

```
curl -sSL -c jar.txt "https://<preview>/?_vercel_share=<token>" -o /dev/null
node apps/map/scripts/live-check.mjs https://<preview> --cookie-jar jar.txt --baseline https://www.arxiviq.com --ref dpl_xxx
```

With no credentials at all, a protected preview answers `GET /` with a 302 to `vercel.com/sso-api` and `POST /api/mcp` with 401 (both seen on this PR's own preview). The script then fails every assertion and exits 1. That is the expected result of running it without a share link or the header, not a finding about the change under test.

## The run id and the ledger

Every run prints one line before the checks: `live-check-run: <origin> ref=<ref> at=<ISO timestamp>`. Pass `--ref` with the preview's deployment id (`dpl_...`) or the PR head sha; without it the line says `ref=none`. A map merge's ledger row takes three things from the run: that `live-check-run:` line, the exit code, and the closing `live-check: N assertions, M failed (<origin>)` line.

**No ledger exists in this repo yet.** A search of the tracked files for "ledger" finds this document and unrelated hits, and this PR adds no workflow step and no ledger file. The loop keeps its merge ledger outside this repo. Its "CI + preview" column is where a map merge's row takes the three things above: the `live-check-run:` line, the exit code, and the `live-check:` line. Writing them there is the merging loop's step, done at merge, and this PR cannot do it from inside the repo. It gives that step something to record, and this PR's own merge row is the first that must carry them.

## What has and has not been run

The stubbed-preview tests (`scripts/live-check.test.ts`) run in CI (`.github/workflows/map-ci.yml`). They cover the cookie-jar and bypass-header paths, a missing tool name, a redirect on `/`, the run-id line, and the shape comparison.

Run, with the share-link recipe above, against a protected preview: on 2026-10-20 at 14:11:31Z, deployment `dpl_4hiqWdwcKiYLoTQthiFUvoYzqBLz` (this PR's preview at head `ec8555b`, host `groundtruth-7yszgngwn-cams-projects-c5c4c5f6.vercel.app`), with a share link minted by `get_access_to_vercel_url`, `--cookie-jar` and `--baseline https://www.arxiviq.com`. Result: `live-check: 10 assertions, 0 failed`, exit 0. Because the last two assertions passed (`world_context` answered without `isError` and with the baseline's shape), the sub-request bypass from PR #36 works on the protected preview end to end; its secret was neither read nor printed, and the share link is the path the loop's own requests take. The same preview without credentials fails all six assertions it reaches and exits 1 (302 on `/`, 401 on `/api/mcp`); the PR body has both runs.

Not run: `--bypass-header` (the automation-header path) against a real preview. It is covered only by the stub test. A run on a preview is one preview's result on one date, not a standing guarantee: re-run it on each map PR's own preview.
