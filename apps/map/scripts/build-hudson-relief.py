#!/usr/bin/env python3
"""Measured Hudson relief from NYC DoITT 2017 lidar via NOAA OCM (CC BY 1.0).
1792x1280 PNG aligned with hudson-2024.webp XYZ grid (14x10 z18, NW 77180,98503).
R=clamped rounded height m above local ground, G=255 valid / 0 unknown, B=0.
Deps: laspy[lazrs], pyproj, pillow, numpy. Tiles in $HUDSON_LIDAR_DIR."""
import os, json, hashlib, math
import numpy as np, laspy
from pyproj import Transformer
from PIL import Image
W,S,E,N=-74.0093994140625,40.762861133145016,-73.99017333984375,40.77326187862263
PW,PH=1792,1280
SRC=os.environ.get('HUDSON_LIDAR_DIR','.')
FILES=['20170504_982217.copc.laz','20170504_982220.copc.laz','20170504_985217.copc.laz','20170504_985220.copc.laz']
tr=Transformer.from_crs('EPSG:6347','EPSG:4326',always_xy=True)
def merc_y(lat): return math.log(math.tan(math.pi/4+math.radians(lat)/2))
yN,yS=merc_y(N),merc_y(S)
surf=np.full((PH,PW),-1e9,np.float32); cnt=np.zeros((PH,PW),np.int32)
ground_cells={}
used=0
for fn in FILES:
    with laspy.open(os.path.join(SRC,fn)) as r:
        for pts in r.chunk_iterator(2_000_000):
            x,y,z=np.asarray(pts.x),np.asarray(pts.y),np.asarray(pts.z)
            cls=np.asarray(pts.classification)
            keep=~np.isin(cls,[7,9,18]) & (z>-2) & (z<260)  # noise, water, high-noise
            x,y,z,cls=x[keep],y[keep],z[keep],cls[keep]
            lon,lat=tr.transform(x,y)
            px=((lon-W)/(E-W)*PW).astype(int)
            py=((yN-np.log(np.tan(np.pi/4+np.radians(lat)/2)))/(yN-yS)*PH).astype(int)
            ok=(px>=0)&(px<PW)&(py>=0)&(py<PH)
            px,py,z,cls=px[ok],py[ok],z[ok],cls[ok]; used+=len(z)
            np.maximum.at(surf,(py,px),z); np.add.at(cnt,(py,px),1)
            g=cls==2
            for gy,gx,gz in zip((py[g]//32).tolist(),(px[g]//32).tolist(),z[g].tolist()):
                ground_cells.setdefault((gy,gx),[]).append(gz)
# local ground: median ground-class per 32px cell, nearest-fill
gh,gw=PH//32,PW//32
ground=np.full((gh,gw),np.nan)
for (gy,gx),v in ground_cells.items():
    if 0<=gy<gh and 0<=gx<gw: ground[gy,gx]=np.median(v)
for _ in range(200):
    if not np.isnan(ground).any(): break
    m=np.isnan(ground); filled=ground.copy()
    for dy,dx in [(1,0),(-1,0),(0,1),(0,-1)]:
        sh=np.roll(ground,(dy,dx),(0,1)); take=m&~np.isnan(sh); filled[take]=sh[take]
    ground=filled
ground_px=np.repeat(np.repeat(ground,32,0),32,1)
valid=(cnt>=2)&(surf>-1e8)  # isolated-return filter
h=np.clip(np.round(surf-ground_px),0,255)
# despike: pixel >25m above all valid neighbours -> unknown
pad=np.pad(np.where(valid,h,-1),1,constant_values=-1)
neigh=np.maximum.reduce([pad[:-2,:-2],pad[:-2,1:-1],pad[:-2,2:],pad[1:-1,:-2],pad[1:-1,2:],pad[2:,:-2],pad[2:,1:-1],pad[2:,2:]])
valid&=~(h>neigh+25)
img=np.zeros((PH,PW,3),np.uint8); img[...,0]=np.where(valid,h,0); img[...,1]=np.where(valid,255,0)
out=os.path.join(os.path.dirname(__file__),'..','public','practice')
Image.fromarray(img).save(os.path.join(out,'hudson-relief.png'),optimize=True)
meta={'file':'hudson-relief.png','width':PW,'height':PH,'bounds_wgs84':[W,S,E,N],
 'alignment':'hudson-2024.webp XYZ grid 14x10 z18 NW tile 77180,98503, half resolution, north-up',
 'encoding':'R=clamped rounded height metres above local ground (32px-cell median ground class), G=255 valid/0 unknown, B=0',
 'source':'NYC DoITT 2017 lidar via NOAA Office for Coastal Management, dataset 9306, geoid18 COPC tiles',
 'tiles':FILES,'acquisition':'2017-05-04 (tile date)','license':'CC BY 1.0 (NOAA STAC 9306)',
 'attribution':'NYC DoITT / NOAA OCM','crs':'EPSG:6347 NAD83(2011)/UTM18N + NAVD88 m',
 'processing':'classes 7/9/18 excluded, z -2..260m, max surface per pixel, >=2 returns, >25m isolated spike -> unknown',
 'points_used':int(used),'valid_pixels':int(valid.sum()),'total_pixels':PW*PH,
 'holes':'G=0 where <2 returns / water / filtered; no interpolation of surface'}
json.dump(meta,open(os.path.join(out,'hudson-relief.json'),'w'),indent=2)
print(json.dumps({k:meta[k] for k in ['points_used','valid_pixels','total_pixels']},indent=1))
print('height p50/p95/max valid',np.percentile(h[valid],[50,95,100]))
