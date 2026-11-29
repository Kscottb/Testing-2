/**
 * GLSL of the sky dome and of the noise texture it reads.
 *
 * The sky is evaluated per pixel from the view direction: atmosphere gradient, stars, the planetary ring
 * arc (a real ring plane around the planet below us, with the planet's shadow on it), two moons, the sun
 * disc or its eclipse corona, a high cloud deck, the storm vortex, three layers of cloud banks standing
 * on the horizon and the cloud sea below the rig. Everything that looks like noise comes from ONE baked
 * tiling texture, so a pixel costs a handful of fetches instead of octaves of procedural noise.
 * Output is linear scene-referred colour (no tone mapping, no fog).
 */

/** Bakes the tiling noise texture: R perlin-worley billows, G worley detail, B / A two smooth fbm fields. */
export const NOISE_FRAGMENT = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 fragColor;

uint hashU(uvec2 p, uint seed) {
  uint h = p.x * 0x9E3779B1u + p.y * 0x85EBCA77u + seed * 0xC2B2AE3Du;
  h ^= h >> 15; h *= 0x2C1B3C6Du; h ^= h >> 12; h *= 0x297A2D39u; h ^= h >> 15;
  return h;
}

// Two uniform numbers for a lattice point; the lattice repeats every "period" cells.
vec2 hash2(ivec2 p, int period, uint seed) {
  ivec2 q = p - period * ivec2(floor(vec2(p) / float(period)));
  uint h = hashU(uvec2(q), seed);
  return vec2(float(h & 0xFFFFu), float(h >> 16)) / 65535.0;
}

float gradDot(ivec2 cell, vec2 offset, int period, uint seed) {
  float a = hash2(cell, period, seed).x * 6.28318530718;
  return dot(vec2(cos(a), sin(a)), offset);
}

// Tiling gradient noise, about -1..1.
float perlin(vec2 x, int period, uint seed) {
  ivec2 i = ivec2(floor(x));
  vec2 f = fract(x);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float a = gradDot(i, f, period, seed);
  float b = gradDot(i + ivec2(1, 0), f - vec2(1.0, 0.0), period, seed);
  float c = gradDot(i + ivec2(0, 1), f - vec2(0.0, 1.0), period, seed);
  float d = gradDot(i + ivec2(1, 1), f - vec2(1.0, 1.0), period, seed);
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y) * 1.41421356;
}

// Tiling cellular noise: 1 at a feature point, falling to 0 between them.
float worley(vec2 x, int period, uint seed) {
  ivec2 i = ivec2(floor(x));
  vec2 f = fract(x);
  float best = 1.0;
  for (int oy = -1; oy <= 1; oy++) {
    for (int ox = -1; ox <= 1; ox++) {
      ivec2 o = ivec2(ox, oy);
      vec2 p = vec2(o) + hash2(i + o, period, seed) - f;
      best = min(best, dot(p, p));
    }
  }
  return 1.0 - min(sqrt(best), 1.0);
}

float perlinFbm(vec2 uv, int freq, uint seed) {
  float sum = 0.0;
  float amp = 0.5;
  float norm = 0.0;
  for (int o = 0; o < 4; o++) {
    sum += amp * perlin(uv * float(freq), freq, seed + uint(o) * 17u);
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return sum / norm;
}

float worleyFbm(vec2 uv, int freq, uint seed) {
  return 0.625 * worley(uv * float(freq), freq, seed)
       + 0.25 * worley(uv * float(freq * 2), freq * 2, seed + 5u)
       + 0.125 * worley(uv * float(freq * 4), freq * 4, seed + 11u);
}

void main() {
  float p = perlinFbm(vUv, 4, 1u) * 0.5 + 0.5;
  float w = worleyFbm(vUv, 4, 3u);
  // Perlin-worley: the smooth field eroded by cells gives rounded, cauliflower-like billows.
  float billow = clamp((p - (1.0 - w) * 0.55) / (1.0 - (1.0 - w) * 0.55), 0.0, 1.0);
  float detail = worleyFbm(vUv, 8, 7u);
  float smoothA = clamp(perlinFbm(vUv, 3, 23u) * 0.75 + 0.5, 0.0, 1.0);
  float smoothB = clamp(perlinFbm(vUv, 6, 41u) * 0.75 + 0.5, 0.0, 1.0);
  fragColor = vec4(billow, detail, smoothA, smoothB);
}
`;

export const SKY_FRAGMENT = /* glsl */ `
precision highp float;
precision highp sampler2D;

in vec3 vDir;
out vec4 fragColor;

uniform sampler2D uNoise;
uniform vec3 uCamPos;
// x: seconds (wrapped), y: drift of the cloud banks, z: drift of the cloud sea, w: drift of the high deck
uniform vec4 uClock;
uniform vec3 uSunDir;
uniform vec3 uDiscColor;
// x: disc brightness, y: eclipse 0..1, z: glow strength
uniform vec4 uSun;
uniform vec3 uStarDir;
uniform vec3 uZenith;
uniform vec3 uMid;
uniform vec3 uHorizon;
uniform vec3 uGlow;
uniform vec3 uSeaLit;
uniform vec3 uSeaShade;
uniform vec3 uCloudLit;
uniform vec3 uCloudShade;
// x: stars, y: ring, z: moons, w: storm
uniform vec4 uAmounts;
uniform vec3 uRingColor;
// x: height of the cloud banks, y: overcast, z: vortex, w: night
uniform vec4 uCloud;
// x, z: world position of the vortex axis; y: its height above the rig
uniform vec3 uVortexPos;
// xyz: unit direction toward the bolt (zero = the whole sky answers), w: strength
uniform vec4 uFlash;
uniform vec3 uFlashColor;

const float TAU = 6.28318530718;
// The ring plane passes through the planet's centre (one planet radius straight below us); its normal
// leans south, so the arc stands in the northern sky and its feet touch the horizon east and west.
const vec3 RING_N = vec3(0.0, 0.3420, 0.9397);
const float RING_IN = 1.66;
const float RING_OUT = 2.0;
const float SEA_DEPTH = 900.0;
const float DECK_HEIGHT = 1400.0;
const float VORTEX_RADIUS = 1100.0;
const float SUN_RADIUS = 0.026;
const vec3 MOON_A = vec3(0.568, 0.469, -0.676);
const vec3 MOON_B = vec3(0.426, 0.819, 0.384);

vec4 hash42(vec2 p) {
  vec4 p4 = fract(vec4(p.xyxy) * vec4(0.1031, 0.1030, 0.0973, 0.1099));
  p4 += dot(p4, p4.wzxy + 33.33);
  return fract((p4.xxyz + p4.yzzw) * p4.zywx);
}

#ifndef SKY_ENV
// One star per cell of a grid on the faces of a cube around the viewer.
vec3 starField(vec3 d, vec2 pixel) {
  vec3 a = abs(d);
  vec2 uv;
  float face;
  if (a.x >= a.y && a.x >= a.z) {
    uv = d.yz / a.x;
    face = d.x > 0.0 ? 1.0 : 2.0;
  } else if (a.y >= a.z) {
    uv = d.xz / a.y;
    face = d.y > 0.0 ? 3.0 : 4.0;
  } else {
    uv = d.xy / a.z;
    face = d.z > 0.0 ? 5.0 : 6.0;
  }
  vec2 g = uv * 42.0;
  vec2 cell = floor(g);
  vec2 f = g - cell;
  vec4 rnd = hash42(cell + face * 57.0);
  if (rnd.w < 0.5) return vec3(0.0);
  vec2 p = 0.2 + 0.6 * rnd.xy;
  // Never smaller than a pixel: a sub-pixel star would crawl when the camera turns.
  float size = 0.03 + 0.05 * rnd.z * rnd.z;
  float radius = max(size, 0.75 * max(pixel.x, pixel.y) * 42.0);
  float dist = length(f - p);
  float core = 1.0 - smoothstep(radius * 0.35, radius, dist);
  float energy = (size * size) / (radius * radius);
  float mag = 0.25 + 2.6 * pow(rnd.z, 5.0);
  float twinkle = 0.78 + 0.22 * sin(uClock.x * (1.5 + 5.0 * rnd.x) + rnd.y * 40.0);
  vec3 tint = mix(vec3(0.72, 0.84, 1.0), vec3(1.0, 0.86, 0.7), rnd.x);
  return tint * (core * energy * mag * twinkle);
}

// A moon as a lit sphere: rgb = light it adds, a = how much of the sky behind it is hidden.
vec4 moon(vec3 d, vec3 center, float radius, float pixel, float seed) {
  float c = dot(d, center);
  vec3 q = (d - center * c) / radius;
  float rr = dot(q, q);
  if (c <= 0.0 || rr >= 1.3) return vec4(0.0);
  float edge = 1.0 - smoothstep(1.0 - 2.5 * pixel / radius, 1.0, sqrt(rr));
  vec3 n = normalize(q - center * sqrt(max(1.0 - rr, 0.0)));
  float lit = smoothstep(-0.05, 0.25, dot(n, uStarDir));
  float maria = textureLod(uNoise, q.xy * 0.21 + q.z * 0.13 + seed, 1.0).a;
  vec3 albedo = mix(vec3(0.78, 0.8, 0.86), vec3(0.42, 0.45, 0.52), smoothstep(0.4, 0.7, maria));
  return vec4(albedo * (lit * 1.5 + 0.025) * edge, edge);
}
#endif

// One layer of cloud bank on the horizon. Returns its coverage; "depth" is 0 at the silhouette and 1
// deep inside, "shade" is 1 on the lobes that face the light and 0 in the folds between them.
float bankLayer(
  float az, float tanE, vec2 dAz, vec2 dTan, float sunSide,
  float freq, float row, float base, float amp, float drift,
  out float depth, out float shade
) {
  float x = az * freq + drift;
  vec4 prof = textureGrad(uNoise, vec2(x, row), vec2(dAz.x * freq, 0.0), vec2(dAz.y * freq, 0.0));
  float top = base + amp * (0.76 * smoothstep(0.28, 0.74, prof.b) + 0.24 * prof.a);
  // Keep the billows round: one texture repeat spans the same angle sideways and upwards.
  float k = 0.6366 * freq * 4.0;
  vec2 uv = vec2(x * 4.0, tanE * k + row * 3.0);
  vec2 gx = vec2(dAz.x * freq * 4.0, dTan.x * k);
  vec2 gy = vec2(dAz.y * freq * 4.0, dTan.y * k);
  float billow = textureGrad(uNoise, uv, gx, gy).r;
  // The same field a little higher and toward the light: where it falls away, this lobe catches the sun.
  float above = textureGrad(uNoise, uv + vec2(sunSide * 0.03, 0.04), gx, gy).r;
  float detail = textureGrad(uNoise, uv * 3.0 + 0.5, gx * 3.0, gy * 3.0).g;
  float shape = top - tanE + (billow - 0.5) * amp * 0.6 + (detail - 0.5) * amp * 0.16;
  depth = clamp(shape / (amp * 0.85 + 0.02), 0.0, 1.0);
  shade = clamp(0.5 + (billow - above) * 3.4 + (detail - 0.5) * 0.4, 0.0, 1.0);
  return smoothstep(0.0, 0.012 + amp * 0.05, shape);
}

void main() {
  vec3 d = normalize(vDir);
  float h = d.y;
  float hl = max(length(d.xz), 1e-4);
  float tanE = h / hl;
  float az = atan(d.x, -d.z) / TAU;

  // Screen-space derivatives of everything sampled inside a branch (implicit derivatives are undefined
  // there). The azimuth one is analytic: atan() jumps at its seam, its derivative does not.
  vec3 ddx = dFdx(d);
  vec3 ddy = dFdy(d);
  float invH = 1.0 / (hl * hl * TAU);
  vec2 dAz = vec2(-d.z * ddx.x + d.x * ddx.z, -d.z * ddy.x + d.x * ddy.z) * invH;
  vec2 dTan = vec2(dFdx(tanE), dFdy(tanE));
  vec2 pixel = vec2(length(ddx), length(ddy));
  float px = max(pixel.x, pixel.y);

  float sunDot = dot(d, uSunDir);
  float sd = max(sunDot, 0.0);
  vec2 sunFlat = normalize(uSunDir.xz + vec2(1e-5, 0.0));
  // 1 looking toward the light, -1 with the light at our back.
  float toSun = dot(d.xz / hl, sunFlat);
  float hug = exp(-abs(h) * 5.0);
  vec3 glow = uGlow * uSun.z * (0.5 * pow(sd, 5.0) * hug + 0.3 * pow(sd, 22.0) + 0.45 * pow(sd, 180.0));
  vec3 haze = uHorizon + glow;

  // Lightning: how strongly this direction answers the flash.
  float aimed = step(0.5, dot(uFlash.xyz, uFlash.xyz));
  float flash = uFlash.w * mix(0.6, 0.15 + 0.85 * pow(max(dot(d, uFlash.xyz), 0.0), 2.5), aimed);

  // ---- cloud sea below the rig --------------------------------------------------------------------
  float seaT = (max(uCamPos.y, -SEA_DEPTH * 0.5) + SEA_DEPTH) / max(-h, 0.0015);
  vec2 seaUv = (uCamPos.xz + d.xz * seaT) / 4200.0 + vec2(uClock.z, uClock.z * 0.37);
  vec2 seaGx = dFdx(seaUv);
  vec2 seaGy = dFdy(seaUv);

  // ---- high cloud deck ----------------------------------------------------------------------------
  float deckT = DECK_HEIGHT / max(h, 0.02);
  vec2 deckUv = (uCamPos.xz + d.xz * deckT) / 8200.0 + vec2(uClock.w, uClock.w * 0.6);
  vec2 deckGx = dFdx(deckUv);
  vec2 deckGy = dFdy(deckUv);

  // ---- vortex deck --------------------------------------------------------------------------------
  float vortT = uVortexPos.y / max(h, 0.02);
  vec2 vortQ = (uCamPos.xz + d.xz * vortT - uVortexPos.xz) / VORTEX_RADIUS;
  vec2 vortQx = dFdx(vortQ);
  vec2 vortQy = dFdy(vortQ);

  // ---- ring plane ---------------------------------------------------------------------------------
  float ringDn = min(dot(d, RING_N), -1e-4);
  vec3 ringP = d * (-RING_N.y / ringDn) + vec3(0.0, 1.0, 0.0);
  float ringU = (length(ringP) - RING_IN) / (RING_OUT - RING_IN);
  vec2 ringDu = vec2(dFdx(ringU), dFdy(ringU));

  vec3 col;
  if (h >= 0.0) {
    // Atmosphere: horizon haze, a band of mid sky, then the zenith.
    col = mix(uHorizon, uMid, 1.0 - exp(-h * 9.0));
    col = mix(col, uZenith, smoothstep(0.1, 0.95, h));
    col += glow;
    col += uFlashColor * flash * 0.05;
    // How much of deep space shows through here (stars).
    float space = smoothstep(0.02, 0.3, h);

    // Ring arc: thin translucent bands of ice, with gaps, in the plane of the planet's equator.
    if (uAmounts.y > 0.001 && dot(d, RING_N) < -1e-4 && ringU > 0.0 && ringU < 1.0) {
      float aa = clamp(max(abs(ringDu.x), abs(ringDu.y)), 0.002, 0.25);
      vec4 mid = textureGrad(uNoise, vec2(ringU * 3.0, 0.618), vec2(ringDu.x * 3.0, 0.0), vec2(ringDu.y * 3.0, 0.0));
      vec4 fine = textureGrad(uNoise, vec2(ringU * 19.0, 0.271), vec2(ringDu.x * 19.0, 0.0), vec2(ringDu.y * 19.0, 0.0));
      float dens = smoothstep(0.0, 0.04 + aa, ringU) * (1.0 - smoothstep(0.95 - aa, 1.0, ringU));
      // A faint inner ring, the dense main ring, a wide division, the outer ring with one narrow gap.
      dens *= mix(0.2, 1.0, smoothstep(0.17 - aa, 0.25 + aa, ringU));
      dens *= 1.0 - 0.95 * (smoothstep(0.585 - aa, 0.6 + aa, ringU) - smoothstep(0.655 - aa, 0.67 + aa, ringU));
      dens *= mix(1.0, 0.6, smoothstep(0.66, 0.69, ringU));
      dens *= 1.0 - 0.85 * (smoothstep(0.862 - aa, 0.87 + aa, ringU) - smoothstep(0.886 - aa, 0.894 + aa, ringU));
      dens *= (0.4 + 0.6 * smoothstep(0.2, 0.75, mid.r)) * (0.55 + 0.45 * fine.g);
      // The planet's shadow falls across the ring opposite the star.
      float along = dot(ringP, uStarDir);
      float perp = sqrt(max(dot(ringP, ringP) - along * along, 0.0));
      float lit = along > 0.0 ? 1.0 : smoothstep(0.97, 1.06, perp);
      float ext = smoothstep(0.02, 0.22, h);
      float amount = dens * ext * uAmounts.y;
      col += uRingColor * amount * (0.03 + 0.95 * lit);
      space *= 1.0 - 0.7 * amount;
    }

#ifndef SKY_ENV
    // Moons.
    if (uAmounts.z > 0.001) {
      vec4 m = moon(d, MOON_A, 0.023, px, 0.17) + moon(d, MOON_B, 0.011, px, 0.63);
      float ext = smoothstep(0.0, 0.12, h);
      col += m.rgb * uAmounts.z * ext * mix(vec3(1.0), uRingColor, 0.35);
      space *= 1.0 - m.a;
    }

    // Stars.
    if (uAmounts.x > 0.001 && space > 0.001) {
      col += starField(d, pixel) * (uAmounts.x * space * 2.2);
    }

    // Sun disc (the eclipsed one is drawn further down, where it can burn through the storm).
    float aSun = sqrt(max(2.0 - 2.0 * sunDot, 0.0));
    float sunRadius = SUN_RADIUS * (1.0 + 0.9 * uSun.y);
    float disc = 1.0 - smoothstep(sunRadius - px, sunRadius + px, aSun);
    if (uSun.x > 0.001 && sunDot > 0.9 && uSun.y < 0.999) {
      float limb = sqrt(max(1.0 - (aSun * aSun) / (sunRadius * sunRadius), 0.0));
      col += uDiscColor * (uSun.x * disc * (1.0 - uSun.y) * (9.0 + 22.0 * limb));
    }
#endif

    // High cloud deck: wind-drawn streaks at dusk, a closing lid in the storm.
    if (uCloud.y > 0.001) {
      // Streaks in fair weather; the storm piles the deck into heavy, shapeless masses.
      vec2 st = vec2(1.0, mix(2.4, 1.15, uAmounts.w));
      float n = textureGrad(uNoise, deckUv * st, deckGx * st, deckGy * st).a;
      vec4 w = textureGrad(uNoise, deckUv * st * 2.3 + 0.4, deckGx * st * 2.3, deckGy * st * 2.3);
      float cov = uCloud.y;
      float field = n * 0.6 + w.r * 0.4;
      float lo = 0.66 - cov * 0.5;
      float dens = smoothstep(lo, lo + 0.4, field);
      float fade = exp(-deckT / 15000.0);
      float alpha = dens * mix(0.7, 0.97, cov) * fade;
      // Thin cloud is bright with the light it scatters; only the storm makes its body dark.
      float thick = dens * dens * (0.5 + 0.5 * w.g);
      float body = thick * (0.12 + 0.88 * uAmounts.w);
      vec3 cloud = mix(uCloudLit * (0.8 + 0.3 * max(toSun, 0.0)), uCloudShade, clamp(body, 0.0, 1.0));
      cloud += glow * (1.0 - thick) * 0.9;
      cloud += uFlashColor * flash * (0.25 + 1.6 * dens * w.r);
      col = mix(col, cloud, alpha);
      space *= 1.0 - alpha;
    }

    // Storm vortex above the boss arena.
    float vortexCover = 0.0;
    if (uCloud.z > 0.001) {
      float rr = length(vortQ);
      float mask = uCloud.z * (1.0 - smoothstep(1.05, 1.7, rr)) * exp(-vortT / 9000.0);
      if (mask > 0.001) {
        float r2 = max(rr * rr, 1e-4);
        // Spiral coordinate: angle plus a logarithmic twist, with analytic derivatives (atan seam).
        float ang = atan(vortQ.y, vortQ.x) / TAU;
        float twist = 0.55 * log(rr + 0.05);
        float spin = uClock.x * 0.012;
        vec2 dAng = vec2(vortQ.x * vortQx.y - vortQ.y * vortQx.x, vortQ.x * vortQy.y - vortQ.y * vortQy.x) / (r2 * TAU);
        vec2 dR = vec2(dot(vortQ, vortQx), dot(vortQ, vortQy)) / max(rr, 1e-3);
        vec2 dS = dAng + 0.55 * dR / (rr + 0.05);
        vec2 uv = vec2((ang + twist - spin) * 3.0, rr * 1.4 - uClock.x * 0.004);
        vec2 gx = vec2(dS.x * 3.0, dR.x * 1.4);
        vec2 gy = vec2(dS.y * 3.0, dR.y * 1.4);
        vec4 arm = textureGrad(uNoise, uv, gx, gy);
        float fine = textureGrad(uNoise, uv * vec2(2.0, 3.1) + 0.3, gx * vec2(2.0, 3.1), gy * vec2(2.0, 3.1)).g;
        float band = smoothstep(0.3, 0.72, arm.r * 0.7 + fine * 0.3);
        float eye = 1.0 - smoothstep(0.045, 0.085, rr);
        float wall = exp(-pow((rr - 0.1) / 0.07, 2.0));
        // Dark arms of cloud with the storm's light burning in the cracks between them and in the eye.
        float crack = 1.0 - smoothstep(0.08, 0.42, arm.r * 0.7 + fine * 0.3);
        vec3 body = mix(uCloudShade * 0.7, uCloudLit * 0.7, band * (1.0 - smoothstep(0.05, 1.1, rr)));
        float burn = crack * exp(-rr * 2.6) * 2.4 + wall * (0.5 + 1.5 * crack) + eye * 6.0;
        body += uGlow * burn * (0.85 + 0.15 * sin(uClock.x * 2.3 + rr * 20.0));
        body += uFlashColor * flash * (0.4 + 2.0 * band);
        vortexCover = mask * band;
        col = mix(col, body, mask * mix(0.94, 1.0, eye));
      }
    }

#ifndef SKY_ENV
    // The eclipsed sun: a black disc and its corona, burning through the gaps between the storm's arms.
    if (uSun.x > 0.001 && uSun.y > 0.001 && sunDot > 0.6) {
      float through = 1.0 - 0.8 * vortexCover;
      col *= 1.0 - disc * uSun.y;
      vec3 e1 = normalize(cross(uSunDir, vec3(0.0, 1.0, 0.0)));
      vec3 e2 = cross(uSunDir, e1);
      float ang = atan(dot(d, e2), dot(d, e1));
      float c = max(aSun - sunRadius, 0.0);
      float rays = 0.7 + 0.3 * sin(ang * 9.0 + 1.3) * sin(ang * 5.0 - 0.6 + uClock.x * 0.05);
      float corona = exp(-c * 260.0) * 10.0 + exp(-c * 34.0) * 2.6 * rays + exp(-c * 7.0) * 0.5 * rays;
      col += uDiscColor * (uSun.x * uSun.y * (1.0 - disc) * corona * through);
    }
#endif

    // Cloud banks on the horizon, far to near.
    if (tanE < 0.75 * uCloud.x + 0.05) {
      float lift = smoothstep(0.0, 0.05, tanE);
      float front = 0.5 - 0.5 * toSun;
      float rimLight = pow(max(toSun, 0.0), 3.0);
      float sunSide = (d.x * sunFlat.y - d.z * sunFlat.x) / hl;
      float drift = uClock.y;
      for (int i = 0; i < 3; i++) {
        float fi = float(i);
        float freq = 3.0 + 2.0 * fi;
        float amp = (0.21 - 0.05 * fi) * uCloud.x;
        float depth;
        float shade;
        float cover = bankLayer(az, tanE, dAz, dTan, sunSide, freq, 0.11 + 0.26 * fi, 0.028 - 0.012 * fi, amp, drift * (1.0 + 0.6 * fi) + 0.37 * fi, depth, shade);
        if (cover > 0.001) {
          // Lobes that face the light are warm, the folds between them fall into the cool shade colour;
          // toward the light the whole bank is a dark shape with a burning edge.
          float light = mix(0.12, 1.0, shade) * (0.5 + 0.5 * front) * (1.0 - 0.3 * depth);
          vec3 cloud = mix(uCloudShade, uCloudLit, clamp(light, 0.0, 1.0));
          cloud += glow * (1.0 - depth) * 0.6 + uGlow * uSun.z * rimLight * (1.0 - smoothstep(0.0, 0.55, depth)) * 0.5;
          cloud += uFlashColor * flash * (0.35 + 2.2 * depth * shade);
          // Distance: far layers sit deep in the haze, and every layer dissolves into it at its foot.
          float hazed = mix(1.0, 0.7 - 0.26 * fi, lift);
          col = mix(col, mix(cloud, haze, hazed), cover);
        }
      }
    }
  } else {
    // Cloud sea: the tops of a cloud layer far below, lit low from the side so every billow throws a
    // shadow, fading into the horizon haze.
    float big = textureGrad(uNoise, seaUv, seaGx, seaGy).r;
    float lobes = textureGrad(uNoise, seaUv * 4.0 + 0.21, seaGx * 4.0, seaGy * 4.0).r;
    float fine = textureGrad(uNoise, seaUv * 11.0 + 0.5, seaGx * 11.0, seaGy * 11.0).g;
    float bigSun = textureGrad(uNoise, seaUv + sunFlat * 0.035, seaGx, seaGy).r;
    float lobesSun = textureGrad(uNoise, (seaUv + sunFlat * 0.004) * 4.0 + 0.21, seaGx * 4.0, seaGy * 4.0).r;
    float height = big * 0.6 + lobes * 0.3 + fine * 0.1;
    // Lit where the cloud top falls away toward the light, shadowed behind a higher billow.
    float light = smoothstep(-0.1, 0.12, (big - bigSun) * 1.3 + (lobes - lobesSun) * 0.9 + (fine - 0.5) * 0.12);
    float crest = smoothstep(0.25, 0.8, height);
    vec3 sea = mix(uSeaShade, uSeaLit, light * (0.35 + 0.65 * crest));
    sea *= 0.6 + 0.4 * smoothstep(0.15, 0.55, height);
    sea += glow * 0.35 * crest;
    sea += uFlashColor * flash * (0.2 + 1.2 * height);
    float seaHaze = 1.0 - exp(-seaT / 7000.0);
    col = mix(sea, haze + uFlashColor * flash * 0.05, seaHaze);
  }

#ifdef SKY_ENV
  // The probe feeds reflections: keep it free of fireflies.
  col = min(col, vec3(12.0));
#endif
  fragColor = vec4(max(col, vec3(0.0)), 1.0);
}
`;
