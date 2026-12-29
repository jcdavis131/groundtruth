# Drop-in generated assets

`planter.glb` is the pavement planter with a clipped topiary shrub that the
page draws beside invented street lamps (kind 21 in the renderer). It is
invented street furniture: no planter is mapped, and the page's info panel
and `../sources.txt` say so.

## Where it came from

Made with open-canvas, the local procedural canvas tool (no hosted model,
no credits, nothing dressed up as model output):

```sh
canvas workflow 3d-asset \
  "Street planter with clipped topiary shrub, pavement furniture for a city street" \
  --dir <out>
```

`canvas.json` here is that run's canvas, kept as provenance; its
`asset-glb.glb` output is kept here as `planter.glb`, byte for byte. The workflow
also made a reference SVG and a turntable PPM; they are not used by the page
and are not kept here. The GLB itself names its generator:
`open-canvas procedural (not model output)`.

## How the page uses it

The page does not parse GLB at run time. `convert.mjs` turns the GLB into
`../look/planter.js` in the renderer's 28-byte model layout (lowest box =
planter tub, the rest = topiary, scaled to about 1.0 m wide and 1.65 m
tall):

```sh
cd apps/map/public/drop
node assets/convert.mjs
```

Re-run that after replacing `planter.glb`, and commit both files together.
