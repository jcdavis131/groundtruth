#!/usr/bin/env bash
# Naked-eye stars from ESA's copy of the Hipparcos new reduction (van Leeuwen 2007).
set -euo pipefail
cd "$(dirname "$0")"
for wait in 0 20 60 120 240; do
  sleep "$wait"
  curl -sS -m 90 -A 'universe-probe/1.0' -G 'https://gea.esac.esa.int/tap-server/tap/sync' --data-urlencode REQUEST=doQuery \
    --data-urlencode LANG=ADQL --data-urlencode FORMAT=csv \
    --data-urlencode "QUERY=SELECT hip,ra,dec,plx,hp_mag,b_v FROM public.hipparcos_newreduction WHERE hp_mag < 6.5" -o stars.part || continue
  if head -1 stars.part | grep -q '^"\?hip'; then mv stars.part hipparcos_bright.csv; sha256sum hipparcos_bright.csv; wc -l hipparcos_bright.csv; exit 0; fi
done
rm -f stars.part; echo "ESA archive did not answer" >&2; exit 1
