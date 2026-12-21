#!/usr/bin/env python3
"""Bake the Hudson 3DGS viewer's static path into 15 WebP pages.
Requires Python 3.10+, NumPy, Pillow with WebP, Node 24 and Mesa EGL/GLES3.
Run python3 bake-hudson-preview.py /path/to/hudson-street output-dir [--jobs 6]. The input directory
contains trusted street.js, street.json, street.splat. No images are used.
"""
from concurrent.futures import ProcessPoolExecutor
import subprocess
import base64
import argparse
from hashlib import sha256
import re
import os
os.environ.update(OPENBLAS_NUM_THREADS="1", LP_NUM_THREADS="1")
import numpy as np

import ctypes as C
import json
from pathlib import Path
from time import perf_counter
from PIL import Image

HERE = Path(__file__).resolve().parent
os.environ.update(EGL_PLATFORM='surfaceless', LIBGL_ALWAYS_SOFTWARE='1',
                  MESA_SHADER_CACHE_DISABLE='true', XDG_CACHE_HOME=str(HERE))
egl = C.CDLL('libEGL.so.1')
gl = C.CDLL('libGLESv2.so.2')
Int, UInt, Float = C.c_int, C.c_uint, C.c_float
Bool, Void, String, Ptr = C.c_ubyte, None, C.c_char_p, C.c_void_p
Pint, Puint, Pfloat = C.POINTER(Int), C.POINTER(UInt), C.POINTER(Float)

def bind(lib, name, result, *args):
    f = getattr(lib, name)
    f.restype, f.argtypes = result, args
    return f

def eb(name, result, *args):
    return bind(egl, 'egl'+name, result, *args)
def gb(name, result, *args):
    return bind(gl, 'gl'+name, result, *args)
def chk(value, name):
    if not value:
        raise RuntimeError(f'{name}: EGL error 0x{eb("GetError", Int)():04x}')
    return value

def start(width, height):
    display = chk(eb('GetDisplay', Ptr, Ptr)(None), 'getDisplay')
    maj, min_ = Int(), Int()
    chk(eb('Initialize', UInt, Ptr, Pint, Pint)(display, C.byref(maj), C.byref(min_)), 'initialize')
    chk(eb('BindAPI', UInt, UInt)(0x30A0), 'bindAPI')
    def attrs(*pairs):
        return (Int * (len(pairs)+1))(*pairs, 0x3038)
    # EGL_PBUFFER_BIT, EGL_OPENGL_ES3_BIT, RGBA8 color.
    params = attrs(0x3033,1,0x3040,0x40,0x3024,8,0x3023,8,0x3022,8,0x3021,8,0x3025,24)
    cfg, n = Ptr(), Int()
    chk(eb('ChooseConfig', UInt, Ptr, Pint, C.POINTER(Ptr), Int, Pint)(
        display, params, C.byref(cfg), 1, C.byref(n)), 'chooseConfig')
    if n.value < 1:
        raise RuntimeError('No ES3 pbuffer config')
    surface = chk(eb('CreatePbufferSurface', Ptr, Ptr, Ptr, Pint)(
        display, cfg, attrs(0x3057,width,0x3056,height)), 'pbuffer')
    context = chk(eb('CreateContext', Ptr, Ptr, Ptr, Ptr, Pint)(
        display, cfg, None, attrs(0x3098,3)), 'context')
    chk(eb('MakeCurrent', UInt, Ptr, Ptr, Ptr, Ptr)(display, surface, surface, context), 'makeCurrent')
    print(f'EGL {maj.value}.{min_.value}',*[gb('GetString', String, UInt)(s).decode()
        for s in (0x1F02,0x1F01,0x8B8C)],flush=True)
    gb('Viewport',Void,Int,Int,Int,Int)(0,0,width,height)
    gb('ClearColor',Void,Float,Float,Float,Float)(0,0,0,0)
    gb('ClearDepthf',Void,Float)(1.0)
    gb('Clear',Void,UInt)(0x4000 | 0x100)
    gb('DepthFunc',Void,UInt)(0x203)
    return display,surface,context

def stop(display, surface, context):
    eb('MakeCurrent',UInt,Ptr,Ptr,Ptr,Ptr)(display,None,None,None)
    eb('DestroySurface',UInt,Ptr,Ptr)(display,surface)
    eb('DestroyContext',UInt,Ptr,Ptr)(display,context)
    eb('Terminate',UInt,Ptr)(display)

def check(op):
    err=gb('GetError',UInt)()
    if err:
        raise RuntimeError(f'{op}: GL error 0x{err:04x}')

def verify(name, obj, key):
    ok = Int()
    gb('Get'+name+'iv',Void,UInt,UInt,Pint)(obj,key,C.byref(ok))
    log = C.create_string_buffer(65536)
    gb('Get'+name+'InfoLog',Void,UInt,Int,Pint,Ptr)(obj,len(log),None,log)
    if log.value:
        print(log.value.decode('utf8',errors='replace'))
    if not ok.value:
        raise RuntimeError(f'{name} failed')

def build(program):
    p = gb('CreateProgram',UInt)()
    for key,shader in [('vs',0x8B31),('fs',0x8B30)]:
        sid = gb('CreateShader',UInt,UInt)(shader)
        source = String(program[key].encode())
        gb('ShaderSource',Void,UInt,Int,C.POINTER(String),Pint)(sid,1,C.byref(source),None)
        gb('CompileShader',Void,UInt)(sid)
        try:
            verify('Shader',sid,0x8B81)
        except RuntimeError:
            print('\n'.join(f'{i:4} {s}' for i,s in enumerate(program[key].splitlines(),1)))
            raise
        gb('AttachShader',Void,UInt,UInt)(p,sid)
        gb('DeleteShader',Void,UInt)(sid)
    gb('LinkProgram',Void,UInt)(p)
    verify('Program',p,0x8B82)
    check('link')
    return p

def uniforms(p, values):
    n=Int()
    gb('GetProgramiv',Void,UInt,UInt,Pint)(p,0x8B86,C.byref(n))
    active={}
    for i in range(n.value):
        name=C.create_string_buffer(512)
        count,typ=Int(),UInt()
        gb('GetActiveUniform',Void,UInt,UInt,Int,Pint,Pint,Puint,Ptr)(
           p,i,len(name),None,C.byref(count),C.byref(typ),name)
        active[name.value.decode().removesuffix('[0]')]=(typ.value,count.value)
    for name,(typ,count) in active.items():
        if name not in values:
            print('WARNING: default uniform',name)
            continue
        loc=gb('GetUniformLocation',Int,UInt,String)(p,name.encode())
        val=values[name]
        if isinstance(val,dict):
            val=val['sampler']
        data=val if isinstance(val,list) else [val]
        matrices={0x8B5A:2,0x8B5B:3,0x8B5C:4}
        floats={0x1406:1,0x8B50:2,0x8B51:3,0x8B52:4}
        ints={0x1404:1,0x8B53:2,0x8B54:3,0x8B55:4,0x8B56:1,0x8B5E:1}
        if typ in matrices:
            d=matrices[typ]
            if len(data)!=count*d*d: raise ValueError(name)
            gb('UniformMatrix'+str(d)+'fv',Void,Int,Int,Bool,Pfloat)(loc,count,0,(Float*len(data))(*data))
        else:
            if typ in ints: base, suffix, d=Int,'iv',ints[typ]
            elif typ in floats: base, suffix, d=Float,'fv',floats[typ]
            else: raise ValueError(f'{name}: unsupported uniform type 0x{typ:x}')
            if len(data)!=count*d: raise ValueError(f'{name}: expected {count*d} values, got {len(data)}')
            gb('Uniform'+str(d)+suffix,Void,Int,Int,C.POINTER(base))(loc,count,(base*len(data))(*data))
        check('uniform '+name)


SPLAT_DTYPE = np.dtype([
    ('xyz', '<f4', 3), ('scale', '<f4', 3),
    ('rgba', 'u1', 4), ('wxyz', 'u1', 4)])
assert SPLAT_DTYPE.itemsize == 32


def shader_text(source):
    stages = {}
    for key in ('vs', 'fs'):
        match = re.search(r'\b' + key + r'\s*=\s*`([^`]+)`', source)
        if not match or '${' in match[1]:
            raise ValueError(f'Expected literal {key} ES3 shader')
        stages[key] = match[1]
    return stages


def draw_splats(p, instances, world_to_camera, K, width, height):
    R = np.asarray(world_to_camera, dtype=np.float64).reshape(4, 4)
    if not np.isfinite(R).all() or not np.allclose(R[3], [0, 0, 0, 1]):
        raise ValueError('Invalid world to camera matrix')
    # Match depthOrder's JS number math, Float32Array and bits 9..30.
    x,y,z = XYZ
    depth = R[2,0]*x+R[2,1]*y+R[2,2]*z+R[2,3]
    vis = np.flatnonzero(depth>.01)
    key = depth[vis].astype(np.float32).view(np.uint32) >> 9
    order = vis[np.argsort(~key,kind='stable')]
    cloud = instances.view('V32')[order].view(SPLAT_DTYPE)
    assert cloud.flags.c_contiguous
    gb('Clear', Void, UInt)(0x4000)
    gb('UseProgram', Void, UInt)(p)
    uniforms(p, {
        'view': R.T.flatten().tolist(),
        'intr': [K[0][0], K[1][1], K[0][2], K[1][2]],
        'viewport': [width, height],
    })
    gb('Enable', Void, UInt)(0x0BE2)
    gb('BlendFunc', Void, UInt, UInt)(0x0302, 0x0303)
    gb('Disable', Void, UInt)(0x0B71)
    buf = UInt()
    gb('GenBuffers', Void, Int, Puint)(1, C.byref(buf))
    gb('BindBuffer', Void, UInt, UInt)(0x8892, buf.value)
    gb('BufferData', Void, UInt, C.c_ssize_t, Ptr, UInt)(
        0x8892, cloud.nbytes, cloud.ctypes.data, 0x88E4)
    for i, name in enumerate(SPLAT_DTYPE.names):
        field, offset = SPLAT_DTYPE.fields[name]
        normalized = i >= 2
        gb('EnableVertexAttribArray', Void, UInt)(i)
        gb('VertexAttribPointer', Void, UInt, Int, UInt, Bool, Int, Ptr)(
            i, field.shape[0], 0x1401 if normalized else 0x1406,
            int(normalized), 32, offset)
        gb('VertexAttribDivisor', Void, UInt, UInt)(i, 1)
    check('upload')
    gb('DrawArraysInstanced', Void, UInt, Int, Int, Int)(5, 0, 4, len(cloud))
    gb('Finish', Void)()
    check('draw')
    pixels = np.empty((height, width, 4), dtype=np.uint8)
    gb('ReadPixels', Void, Int, Int, Int, Int, UInt, UInt, Ptr)(
        0, 0, width, height, 0x1908, 0x1401, pixels.ctypes.data)
    check('readback')
    for i in range(4):
        gb('DisableVertexAttribArray', Void, UInt)(i)
    gb('DeleteBuffers', Void, Int, Puint)(1, C.byref(buf))
    return pixels[::-1, :, :3].copy()


W,H,COLS,ROWS=512,288,4,5
PER_PAGE=COLS*ROWS
def bake(page):
    t=perf_counter()
    atlas=Image.new('RGB',(COLS*W,ROWS*H))
    for slot in range(PER_PAGE):
        ix=page*PER_PAGE+slot
        if ix>=len(poses): break
        frame=draw_splats(program,cloud,poses[ix],K,W,H)
        if frame.max()<40: raise ValueError(f'Empty render {ix}')
        atlas.paste(Image.fromarray(frame),((slot%COLS)*W,(slot//COLS)*H))
        if not page and slot in (0,4,9): print('progress',ix+1,perf_counter()-t,flush=True)
    dest=args.output/f'path-{page}.webp'
    tmp=dest.with_suffix('.part')
    atlas.save(tmp,format='WEBP',quality=84,method=4)
    tmp.replace(dest)
    print(dest.name,dest.stat().st_size,round(perf_counter()-t,1),flush=True)
    return sha256(dest.read_bytes()).hexdigest()
def init():
    global ctx,program
    ctx=start(W,H)
    program=build(stages)
if __name__=='__main__':
    import multiprocessing as mp
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory',type=Path)
    parser.add_argument('output',type=Path)
    parser.add_argument('--jobs',type=int,default=6)
    args=parser.parse_args()
    args.output.mkdir(exist_ok=False, parents=True)
    starttime=perf_counter()
    source,meta,raw=[(args.directory/name).read_bytes() for name in ('street.js','street.json','street.splat')]
    stages=shader_text(source.decode())
    m=json.loads(meta)
    assert (m['width'],m['height'],len(m['poses']))==(1024,576,38)
    cloud=np.frombuffer(raw,dtype=SPLAT_DTYPE)
    assert len(cloud)==m['count']==310416
    XYZ=cloud['xyz'].astype(np.float64).T.copy()
    k=W/m['width']
    K=[[k*m['fx'],0,k*m['cx']],[0,k*m['fy'],k*m['cy']],[0,0,1]]
    js="""import fs from 'node:fs';
    const {source,m}=JSON.parse(fs.readFileSync(0,'utf8'));
    const {poseAt}=await import('data:text/javascript;base64,'+source);
    console.log(JSON.stringify(Array.from({length:297},(_,i)=>poseAt(m.poses,i/8))));"""
    poses=json.loads(subprocess.check_output(['node','--input-type=module','-e',js],
             input=json.dumps({'source':base64.b64encode(source).decode(),'m':m}).encode()))
    assert len(poses)==297 and poses[::8]==[p['w2c'] for p in m['poses']]
    print('loaded poses',len(poses),flush=True)
    with ProcessPoolExecutor(max_workers=args.jobs,mp_context=mp.get_context('fork'),initializer=init) as pool:
        hashes=list(pool.map(bake,range(15)))
    (args.output/'checks.json').write_text(json.dumps(dict(source=sha256(source).hexdigest(),metadata=sha256(meta).hexdigest(),splat=sha256(raw).hexdigest(),pages=hashes),indent=2))
    print('seconds',perf_counter()-starttime)
