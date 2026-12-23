// Small WebGL2 helpers. Every failure carries the driver's own words.
export function start(gl, defines, vs, fs) {
  const head = "#version 300 es\n" + defines + "precision highp float; precision highp int; precision highp sampler2D;\n";
  const make = (type, text) => { const s = gl.createShader(type); gl.shaderSource(s, head + text); gl.compileShader(s); return s; };
  const p = gl.createProgram(), v = make(gl.VERTEX_SHADER, vs), f = make(gl.FRAGMENT_SHADER, fs);
  gl.attachShader(p, v); gl.attachShader(p, f); gl.linkProgram(p);
  return { p, v, f };
}
/** Checked only after all programs are started, so the driver can compile them side by side. */
export function ready(gl, name, { p, v, f }, units) {
  if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(`${name}: ${gl.getShaderInfoLog(v) || ""}${gl.getShaderInfoLog(f) || ""}${gl.getProgramInfoLog(p) || ""}`);
  gl.deleteShader(v); gl.deleteShader(f); gl.useProgram(p);
  const at = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) || 0;
  for (let i = 0; i < n; i++) { const u = gl.getActiveUniform(p, i), key = u.name.replace("[0]", ""), l = gl.getUniformLocation(p, u.name); if (l) { at[key] = l; if (key in units) gl.uniform1i(l, units[key]); } }
  const block = gl.getUniformBlockIndex(p, "Frame"); if (block !== gl.INVALID_INDEX) gl.uniformBlockBinding(p, block, 0);
  return { p, at };
}
export function texture(gl, unit, filter, wrap) {
  const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter === gl.NEAREST ? gl.NEAREST : gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
  return t;
}
/** Is any of the box inside the view of matrix m (column major)? */
export function seen(m, b, skipDepth) {
  for (let k = 0; k < (skipDepth ? 4 : 6); k++) {
    const r = k >> 1, s = k & 1 ? -1 : 1;
    const x = m[3] + s * m[r], y = m[7] + s * m[4 + r], z = m[11] + s * m[8 + r], w = m[15] + s * m[12 + r];
    if (x * (x > 0 ? b[3] : b[0]) + y * (y > 0 ? b[4] : b[1]) + z * (z > 0 ? b[5] : b[2]) + w < 0) return false;
  }
  return true;
}
