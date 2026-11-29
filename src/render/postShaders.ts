/**
 * GLSL of the post chain. Every pass reads a sub-rectangle of a fixed-size target (dynamic resolution
 * renders into a viewport, never reallocates): `uUv.xy` scales 0..1 into that rectangle and `uUv.zw` is
 * the last texel centre inside it, so no tap ever reads the stale texels beyond.
 */

/** Scene -> first bloom level: half resolution, soft threshold around a linear value of 1. */
export const BLOOM_PREFILTER_FRAGMENT = /* glsl */ `
precision highp float;
precision highp sampler2D;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D tSrc;
uniform vec4 uUv;
uniform vec2 uTexel;
// x: threshold, y: knee
uniform vec2 uThreshold;

vec3 bright(vec2 uv) {
  vec3 c = texture(tSrc, min(uv, uUv.zw)).rgb;
  // One broken shader elsewhere must not smear a NaN across the whole screen.
  if (any(isnan(c)) || any(isinf(c))) return vec3(0.0);
  c = min(c, vec3(64.0));
  float peak = max(c.r, max(c.g, c.b));
  float soft = clamp(peak - uThreshold.x + uThreshold.y, 0.0, 2.0 * uThreshold.y);
  soft = soft * soft / (4.0 * uThreshold.y + 1e-4);
  return c * (max(soft, peak - uThreshold.x) / max(peak, 1e-4));
}

void main() {
  vec2 uv = vUv * uUv.xy;
  vec3 a = bright(uv + uTexel * vec2(-1.0, -1.0));
  vec3 b = bright(uv + uTexel * vec2(1.0, -1.0));
  vec3 c = bright(uv + uTexel * vec2(-1.0, 1.0));
  vec3 d = bright(uv + uTexel * vec2(1.0, 1.0));
  // Karis average: a single very bright texel does not flicker through the whole pyramid.
  float wa = 1.0 / (1.0 + max(a.r, max(a.g, a.b)));
  float wb = 1.0 / (1.0 + max(b.r, max(b.g, b.b)));
  float wc = 1.0 / (1.0 + max(c.r, max(c.g, c.b)));
  float wd = 1.0 / (1.0 + max(d.r, max(d.g, d.b)));
  fragColor = vec4((a * wa + b * wb + c * wc + d * wd) / (wa + wb + wc + wd), 1.0);
}
`;

/** One bloom level -> the next smaller one (13 taps, no pulsing). */
export const BLOOM_DOWN_FRAGMENT = /* glsl */ `
precision highp float;
precision highp sampler2D;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D tSrc;
uniform vec4 uUv;
uniform vec2 uTexel;

vec3 tap(vec2 uv, float x, float y) {
  return texture(tSrc, min(uv + uTexel * vec2(x, y), uUv.zw)).rgb;
}

void main() {
  vec2 uv = vUv * uUv.xy;
  vec3 a = tap(uv, -2.0, -2.0);
  vec3 b = tap(uv, 0.0, -2.0);
  vec3 c = tap(uv, 2.0, -2.0);
  vec3 d = tap(uv, -1.0, -1.0);
  vec3 e = tap(uv, 1.0, -1.0);
  vec3 f = tap(uv, -2.0, 0.0);
  vec3 g = tap(uv, 0.0, 0.0);
  vec3 h = tap(uv, 2.0, 0.0);
  vec3 i = tap(uv, -1.0, 1.0);
  vec3 j = tap(uv, 1.0, 1.0);
  vec3 k = tap(uv, -2.0, 2.0);
  vec3 l = tap(uv, 0.0, 2.0);
  vec3 m = tap(uv, 2.0, 2.0);
  vec3 col = (d + e + i + j) * 0.125;
  col += (a + b + g + f) * 0.03125;
  col += (b + c + h + g) * 0.03125;
  col += (f + g + l + k) * 0.03125;
  col += (g + h + m + l) * 0.03125;
  fragColor = vec4(col, 1.0);
}
`;

/** Smaller level (tent filtered) + this level's own contribution. */
export const BLOOM_UP_FRAGMENT = /* glsl */ `
precision highp float;
precision highp sampler2D;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D tSmall;
uniform sampler2D tLevel;
uniform vec4 uSmallUv;
uniform vec4 uLevelUv;
// xy: texel of the smaller level, z: weight of this level
uniform vec3 uTexel;

vec3 tap(vec2 uv, float x, float y) {
  return texture(tSmall, min(uv + uTexel.xy * vec2(x, y), uSmallUv.zw)).rgb;
}

void main() {
  vec2 uv = vUv * uSmallUv.xy;
  vec3 s = tap(uv, 0.0, 0.0) * 4.0;
  s += (tap(uv, -1.0, 0.0) + tap(uv, 1.0, 0.0) + tap(uv, 0.0, -1.0) + tap(uv, 0.0, 1.0)) * 2.0;
  s += tap(uv, -1.0, -1.0) + tap(uv, 1.0, -1.0) + tap(uv, -1.0, 1.0) + tap(uv, 1.0, 1.0);
  vec3 level = texture(tLevel, min(vUv * uLevelUv.xy, uLevelUv.zw)).rgb;
  fragColor = vec4(level * uTexel.z + s * 0.0625, 1.0);
}
`;

/**
 * The one combined pass: lens effects on the HDR scene, bloom, exposure, grade, tone map, the reactive
 * gameplay overlays, sRGB encoding, grain and dither. Writes luma into alpha for the FXAA pass.
 */
export const COMPOSITE_FRAGMENT = /* glsl */ `
precision highp float;
precision highp sampler2D;
in vec2 vUv;
out vec4 fragColor;

uniform sampler2D tScene;
uniform sampler2D tBloom;
uniform vec4 uSceneUv;
uniform vec4 uBloomUv;
uniform vec2 uResolution;
// x: exposure, y: bloom strength, z: contrast, w: saturation
uniform vec4 uGrade;
uniform vec3 uTint;
uniform vec3 uShadowTint;
// x: decorative vignette, y: chromatic aberration (uv scale at the corner), z: grain, w: radial blur 0..1
uniform vec4 uFilm;
// x: damage, y: shield, z: low health, w: heartbeat 0..1
uniform vec4 uHurt;
// x: overclock, y: dash, z: ADS, w: time in seconds (wrapped)
uniform vec4 uState;
// rgb: flash colour (sRGB encoded), a: amount
uniform vec4 uFlash;
uniform vec3 uDamageColor;
uniform vec3 uShieldColor;
uniform vec3 uCoolColor;

const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

vec3 scene(vec2 uv) {
  return texture(tScene, min(max(uv, vec2(0.0)) * uSceneUv.xy, uSceneUv.zw)).rgb;
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

#ifdef TONEMAP_AGX
// AgX (minimal fit by Benjamin Wrensch) with a punchier look; returns display-linear.
vec3 agxContrast(vec3 x) {
  vec3 x2 = x * x;
  vec3 x4 = x2 * x2;
  return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
}
vec3 toneMap(vec3 c) {
  const mat3 inMat = mat3(0.842479062253094, 0.0423282422610123, 0.0423756549057051,
                          0.0784335999999992, 0.878468636469772, 0.0784336,
                          0.0792237451477643, 0.0791661274605434, 0.879142973793104);
  const mat3 outMat = mat3(1.19687900512017, -0.0528968517574562, -0.0529716355144438,
                           -0.0980208811401368, 1.15190312990417, -0.0980434501171241,
                           -0.0990297440797205, -0.0989611768448433, 1.15107367264116);
  c = inMat * max(c, vec3(1e-6));
  c = clamp((log2(c) + 12.47393) / 16.5, 0.0, 1.0);
  c = agxContrast(c);
  float l = dot(c, LUMA);
  c = pow(max(c, vec3(0.0)), vec3(1.3));
  c = l + 1.35 * (c - l);
  c = outMat * c;
  return pow(clamp(c, 0.0, 1.0), vec3(2.2));
}
#else
// ACES filmic (fit by Stephen Hill): input scene-linear Rec.709, output display-linear.
vec3 toneMap(vec3 c) {
  const mat3 inMat = mat3(0.59719, 0.07600, 0.02840,
                          0.35458, 0.90834, 0.13383,
                          0.04823, 0.01566, 0.83777);
  const mat3 outMat = mat3(1.60475, -0.10208, -0.00327,
                           -0.53108, 1.10813, -0.07276,
                           -0.07367, -0.00605, 1.07602);
  vec3 v = inMat * c;
  vec3 a = v * (v + 0.0245786) - 0.000090537;
  vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
  vec3 perChannel = clamp(outMat * (a / b), 0.0, 1.0);
  // The same curve on the brightest channel only keeps the hue of saturated lights (per-channel ACES
  // turns orange-red into yellow and every bright colour into white).
  float peak = max(c.r, max(c.g, c.b));
  float pa = peak * 0.6;
  float mapped = clamp((pa * (2.51 * pa + 0.03)) / (pa * (2.43 * pa + 0.59) + 0.14), 0.0, 1.0);
  vec3 hueKept = c * (mapped / max(peak, 1e-5));
  return mix(perChannel, hueKept, 0.5);
}
#endif

vec3 encodeSrgb(vec3 c) {
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3(0.0031308), c));
}

void main() {
  vec2 p = vUv - 0.5;
  float aspect = uResolution.x / max(uResolution.y, 1.0);
  vec2 q = p * vec2(aspect, 1.0);
  // 0 in the middle of the screen, 1 in the corners.
  float rn = length(q) / length(vec2(aspect, 1.0) * 0.5);

  // Chromatic aberration: red and blue are magnified a little differently.
  vec3 col;
  if (uFilm.y > 0.00002) {
    float ca = uFilm.y * rn;
    col.r = scene(0.5 + p * (1.0 + ca)).r;
    col.g = scene(vUv).g;
    col.b = scene(0.5 + p * (1.0 - ca)).b;
  } else {
    col = scene(vUv);
  }

  // Radial blur toward the centre (dash, Overclock): the middle of the view stays sharp.
  if (uFilm.w > 0.001) {
    float mask = smoothstep(0.1, 0.8, rn) * uFilm.w;
    float jitter = hash12(gl_FragCoord.xy + fract(uState.w) * 61.0);
    vec3 acc = col;
    float total = 1.0;
    for (int i = 1; i <= 6; i++) {
      float t = (float(i) - jitter * 0.8) / 6.0;
      float w = 1.0 - 0.55 * t;
      acc += scene(0.5 + p * (1.0 - t * 0.2 * mask)) * w;
      total += w;
    }
    col = mix(col, acc / total, min(mask * 1.5, 1.0));
  }

  col += texture(tBloom, min(vUv * uBloomUv.xy, uBloomUv.zw)).rgb * uGrade.y;
  col *= uGrade.x;

  // Grade in scene-linear: white balance, split toning, Overclock's cold cast, contrast, saturation.
  col *= uTint;
  float luma = dot(col, LUMA);
  col *= mix(uShadowTint, vec3(1.0), smoothstep(0.0, 0.42, luma));
  col = mix(col, col * uCoolColor, uState.x);
  col = pow(max(col, vec3(0.0)) / 0.18, vec3(uGrade.z)) * 0.18;
  luma = dot(col, LUMA);
  col = max(mix(vec3(luma), col, uGrade.w), vec3(0.0));

  col = toneMap(col);

  // ---- display-referred overlays ------------------------------------------------------------------
  float edge = smoothstep(0.3, 1.05, rn);
  col *= 1.0 - uFilm.x * edge * edge;
  col *= 1.0 - uState.z * 0.62 * smoothstep(0.2, 0.95, rn);

  float angle = atan(q.y, q.x);
  // Overclock: thin streaks of cold light running outward along the rim of the view.
  if (uState.x > 0.001) {
    float lanes = angle * 22.28 + 70.0;
    float rnd = hash12(vec2(floor(lanes), 3.7));
    float thin = 1.0 - smoothstep(0.06, 0.24, abs(fract(lanes) - 0.5));
    float travel = fract(rn * 1.5 - uState.w * (0.3 + 0.5 * rnd) + rnd * 7.0);
    float streak = smoothstep(0.0, 0.4, travel) * (1.0 - smoothstep(0.4, 0.95, travel)) * step(0.6, rnd) * thin;
    float rim = smoothstep(0.52, 1.05, rn);
    col += uShieldColor * uState.x * (streak * rim * 0.4 + rim * rim * 0.07);
  }
  // Dash: a burst of hair-thin speed lines.
  if (uState.y > 0.001) {
    float lanes = angle * 50.93 + 160.0;
    float rnd = hash12(vec2(floor(lanes), floor(uState.w * 30.0)));
    float thin = 1.0 - smoothstep(0.05, 0.3, abs(fract(lanes) - 0.5));
    float line = step(0.86, rnd) * thin * smoothstep(0.5, 1.05, rn);
    col += vec3(0.75, 0.92, 1.0) * (line * uState.y * 0.22);
  }

  // Low health: colour drains from everything but the lights, and the rim of the view darkens to
  // blood red and beats.
  float brightest = max(col.r, max(col.g, col.b));
  col = mix(col, vec3(dot(col, LUMA)), 0.6 * uHurt.z * (1.0 - smoothstep(0.5, 0.95, brightest)));
  float low = uHurt.z * smoothstep(0.25, 1.0, rn) * (0.5 + 0.5 * uHurt.w);
  col = mix(col, col * vec3(0.9, 0.2, 0.18) + uDamageColor * 0.12, low);
  // Damage: a red wash that closes in from the rim and leaves the middle of the view readable.
  float wash = smoothstep(0.3, 1.05, rn);
  col = mix(col, uDamageColor, uHurt.x * (0.05 + 0.95 * wash * sqrt(wash)) * 0.78);
  // Shield hit: a cyan flare around the rim with a fine scanline shimmer.
  float flare = uHurt.y * pow(smoothstep(0.4, 1.05, rn), 1.7);
  col += uShieldColor * flare * (0.5 + 0.1 * sin(gl_FragCoord.y * 1.4 + uState.w * 40.0));

  vec3 srgb = encodeSrgb(clamp(col, 0.0, 1.0));
  // Full-screen flash, mixed in display space so half the intensity looks like half a white-out.
  srgb = mix(srgb, uFlash.rgb, uFlash.a);
  float noise = hash12(gl_FragCoord.xy + fract(uState.w * 7.31) * 173.0);
  float noise2 = hash12(gl_FragCoord.yx * 1.37 + fract(uState.w * 3.17) * 89.0);
  // Film grain (decorative) and a one-step triangular dither against banding in the sky (always).
  float lum = dot(srgb, LUMA);
  srgb += (noise - 0.5) * uFilm.z * (1.0 - 0.6 * lum);
  srgb += (noise + noise2 - 1.0) / 255.0;
  srgb = clamp(srgb, 0.0, 1.0);
  fragColor = vec4(srgb, dot(srgb, vec3(0.299, 0.587, 0.114)));
}
`;

/** FXAA (after Timothy Lottes, FXAA 3.11 quality): expects sRGB colour with luma in alpha. */
export const FXAA_FRAGMENT = /* glsl */ `
precision highp float;
precision highp sampler2D;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D tColor;
uniform vec4 uUv;
uniform vec2 uTexel;

const float EDGE_MIN = 0.0312;
const float EDGE_REL = 0.125;
const float SUBPIXEL = 0.75;
const float STEPS[8] = float[8](1.5, 2.0, 2.0, 2.0, 2.0, 4.0, 8.0, 8.0);

vec4 tap(vec2 uv) {
  return texture(tColor, min(uv, uUv.zw));
}

void main() {
  vec2 uv = vUv * uUv.xy;
  vec4 m = tap(uv);
  float lM = m.a;
  float lN = tap(uv + vec2(0.0, uTexel.y)).a;
  float lS = tap(uv - vec2(0.0, uTexel.y)).a;
  float lE = tap(uv + vec2(uTexel.x, 0.0)).a;
  float lW = tap(uv - vec2(uTexel.x, 0.0)).a;
  float lMax = max(lM, max(max(lN, lS), max(lE, lW)));
  float lMin = min(lM, min(min(lN, lS), min(lE, lW)));
  float range = lMax - lMin;
  if (range < max(EDGE_MIN, lMax * EDGE_REL)) {
    fragColor = vec4(m.rgb, 1.0);
    return;
  }
  float lNE = tap(uv + uTexel).a;
  float lSW = tap(uv - uTexel).a;
  float lNW = tap(uv + vec2(-uTexel.x, uTexel.y)).a;
  float lSE = tap(uv + vec2(uTexel.x, -uTexel.y)).a;
  float lNS = lN + lS;
  float lWE = lW + lE;
  float edgeH = abs(-2.0 * lW + lNW + lSW) + abs(-2.0 * lM + lNS) * 2.0 + abs(-2.0 * lE + lNE + lSE);
  float edgeV = abs(-2.0 * lN + lNW + lNE) + abs(-2.0 * lM + lWE) * 2.0 + abs(-2.0 * lS + lSW + lSE);
  bool horizontal = edgeH >= edgeV;
  float l1 = horizontal ? lS : lW;
  float l2 = horizontal ? lN : lE;
  float g1 = l1 - lM;
  float g2 = l2 - lM;
  bool steeper1 = abs(g1) >= abs(g2);
  float gradient = 0.25 * max(abs(g1), abs(g2));
  float stepLength = horizontal ? uTexel.y : uTexel.x;
  float localAverage;
  if (steeper1) {
    stepLength = -stepLength;
    localAverage = 0.5 * (l1 + lM);
  } else {
    localAverage = 0.5 * (l2 + lM);
  }
  vec2 start = uv;
  if (horizontal) start.y += stepLength * 0.5;
  else start.x += stepLength * 0.5;
  vec2 along = horizontal ? vec2(uTexel.x, 0.0) : vec2(0.0, uTexel.y);
  vec2 uv1 = start - along;
  vec2 uv2 = start + along;
  float end1 = tap(uv1).a - localAverage;
  float end2 = tap(uv2).a - localAverage;
  bool done1 = abs(end1) >= gradient;
  bool done2 = abs(end2) >= gradient;
  for (int i = 0; i < 8; i++) {
    if (done1 && done2) break;
    if (!done1) {
      uv1 -= along * STEPS[i];
      end1 = tap(uv1).a - localAverage;
      done1 = abs(end1) >= gradient;
    }
    if (!done2) {
      uv2 += along * STEPS[i];
      end2 = tap(uv2).a - localAverage;
      done2 = abs(end2) >= gradient;
    }
  }
  float dist1 = horizontal ? uv.x - uv1.x : uv.y - uv1.y;
  float dist2 = horizontal ? uv2.x - uv.x : uv2.y - uv.y;
  float nearest = min(dist1, dist2);
  float span = max(dist1 + dist2, 1e-6);
  float pixelOffset = 0.5 - nearest / span;
  bool centreDarker = lM < localAverage;
  bool goodSpan = ((dist1 < dist2 ? end1 : end2) < 0.0) != centreDarker;
  float offset = goodSpan ? pixelOffset : 0.0;
  // Sub-pixel aliasing: blend single bright or dark pixels with their neighbourhood.
  float average = (2.0 * (lNS + lWE) + lNW + lNE + lSW + lSE) / 12.0;
  float sub1 = clamp(abs(average - lM) / range, 0.0, 1.0);
  float sub2 = (3.0 - 2.0 * sub1) * sub1 * sub1;
  offset = max(offset, sub2 * sub2 * SUBPIXEL);
  vec2 shifted = uv;
  if (horizontal) shifted.y += offset * stepLength;
  else shifted.x += offset * stepLength;
  fragColor = vec4(tap(shifted).rgb, 1.0);
}
`;
