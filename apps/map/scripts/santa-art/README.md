# Santa's pictures

`main.rs` sculpts Santa, his sleigh, nine reindeer, a teddy bear and the presents in modelling clay, dents and thumb
prints included, from distance fields and ray marches them to frames: twelve poses a second, as in stop motion. The
figures are our own. It uses the standard library only and no picture or model from anywhere else, so there is nothing
to credit.
`pack.py` (Pillow, NumPy) puts the frames on the sheets in `public/santa-team/` and writes `lib/santa/art.ts`.

```bash
rustc -O -C target-cpu=native -o santa-art main.rs
./santa-art team 1000 580 12 3 team.rgba > places.json
./santa-art wave 1000 580 12 3 wave.rgba > /dev/null
./santa-art gifts 96 16 3 gifts.rgba
python3 pack.py team.rgba wave.rgba 1000 580 12 gifts.rgba 96 16 places.json ../..
```

`ONLY=0` draws one frame, `THREADS=4` sets the workers. The build and the site never run this.
