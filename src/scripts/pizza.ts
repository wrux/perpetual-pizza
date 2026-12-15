import { createPipeline, createTransition, EFFECTS, type EffectName, type EffectPipeline } from './effects';
import {
  compose,
  createTarget,
  createTexture,
  deleteTarget,
  geometryFrom,
  identity,
  loadImage,
  lookAt,
  merge,
  multiply,
  normalize,
  perspective,
  ring,
  rotation,
  scaling,
  torus,
  translation,
  tube,
  type Geometry,
  type GL,
  type Mat4,
  type Target,
  type TextureOptions,
  type Vec3,
} from './gl';
import { clamp01, makeNoise, mix, mulberry32, normalMap, smoothstep, type Maps } from './paint';
import type { PaintJob } from './paint.worker';
import { createRenderer, srgb, type Item, type Material, type Mesh, type View } from './renderer';
import labels from './silly.json';
import { crystals, hardware, toyGeometry, toyMaterial } from './extras';
import photoManifest from './topping-photos.json';

/**
 * Perpetual pizza: a pizza whose centre is a smaller pizza, whose centre is a
 * smaller pizza... The camera zooms in forever. Every level is an identical
 * clone, so once one level has grown to the size its parent started at we can
 * silently reset and nobody can tell.
 */

type Silly = keyof typeof labels;
const specials = Object.keys(labels) as Silly[];
export type ToppingCounts = Record<PhotoKind | Silly, number>;

export interface PizzaConfig {
  /** Seconds for one level to zoom into the next. Lower = faster. */
  cycleSeconds: number;
  /** Rotation of the whole stack, in turns per cycle. */
  spinTurns: number;
  toppings: ToppingCounts;
  /** Zoom in (1) or out (-1). */
  direction: 1 | -1;
  /** Camera elevation above the pizza, in degrees. 90 looks straight down. */
  elevation: number;
  /** Camera field of view, in degrees. */
  fov: number;
  /** Post-processing look. */
  effect: EffectName;
}

export const defaultConfig: PizzaConfig = {
  cycleSeconds: 7 / 3.35,
  spinTurns: -0.4,
  toppings: {
    ...Object.fromEntries(specials.map((key) => [key, 0])) as Record<Silly, number>,
    pepperoni: 12, mushroom: 12, basil: 12, olive: 12, jalapeno: 12, ham: 12,
  },
  direction: 1,
  elevation: 41,
  fov: 42,
  effect: 'none',
};

/** Seed for topping placement and texture noise: every visitor gets the same pizza. */
const SEED = 7;
/** Size of the inner pizza relative to its parent. */
const RATIO = 0.2;
/** How many nested levels are drawn. */
const LEVELS = 6;
/** Pixel block size for the pixel look, in device pixels. */
const PIXEL_SIZE = 12;

/** Start-up progress: a human caption and a 0..1 fraction. */
export type ProgressCallback = (caption: string, fraction: number) => void;

export interface PizzaController {
  config: PizzaConfig;
  pause(value: boolean): void;
  frameEditor(right: number, bottom: number): void;
  update(patch: Partial<PizzaConfig>): void;
  /** Render only the previews for the active editor, one at a time. */
  previews(section: string, show: (key: string, url: string) => void): Promise<void>;
}

/** Planar bounds of an extruded topping, shared by its UV map and its painter. */
interface Bounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/* ------------------------------------------------------------------ */
/* Geometry                                                            */
/* ------------------------------------------------------------------ */

const DISC_RADIUS = 0.9;
const CRUST_RADIUS = 0.9;
const CRUST_TUBE = 0.1;
const BASE_THICKNESS = 0.06;
/** How far each nested level sits below its parent's surface, in parent units. */
const LEVEL_DROP = -0.004;

/**
 * Average the normals of vertices that share a position, so closed surfaces
 * built from an open grid (torus, lathe) shade without a seam.
 */
function weldNormals(geo: Geometry) {
  geo.computeNormals();
  const p = geo.position;
  const n = geo.normal;
  const sums = new Map<string, [number, number, number]>();
  const keys: string[] = [];
  for (let i = 0; i < p.length; i += 3) {
    const key = `${Math.round(p[i] * 1e5)},${Math.round(p[i + 1] * 1e5)},${Math.round(p[i + 2] * 1e5)}`;
    keys.push(key);
    const sum = sums.get(key);
    if (sum) {
      sum[0] += n[i];
      sum[1] += n[i + 1];
      sum[2] += n[i + 2];
    } else sums.set(key, [n[i], n[i + 1], n[i + 2]]);
  }
  for (let i = 0; i < p.length; i += 3) {
    const [x, y, z] = sums.get(keys[i / 3])!;
    const len = Math.hypot(x, y, z) || 1;
    n[i] = x / len;
    n[i + 1] = y / len;
    n[i + 2] = z / len;
  }
  return geo;
}

/**
 * A torus swollen unevenly like hand-stretched dough, with the painted crust
 * height map pushed into it so the bubbles are real bumps, and a flattened
 * underside so it sits on the board rather than rolling on it.
 */
function crustGeometry(seed: number, tex: Painted) {
  const n = makeNoise(seed + 41);
  const geo = torus(CRUST_RADIUS, CRUST_TUBE, 40, 256);
  const p = geo.position;
  for (let i = 0; i < geo.count; i++) {
    const t = geo.uv[i * 2]; // 0..1 around the ring
    const ring = t * Math.PI * 2;
    const cx = Math.cos(ring) * CRUST_RADIUS;
    const cy = Math.sin(ring) * CRUST_RADIUS;
    const dx = p[i * 3] - cx;
    const dy = p[i * 3 + 1] - cy;
    const dz = p[i * 3 + 2];
    // Radial component of the tube offset (positive = outside of the ring).
    const radial = dx * Math.cos(ring) + dy * Math.sin(ring);
    const tube = Math.atan2(dz, radial);
    const puff = 0.64 + n.fbm(t * 17, 2.5, 3, 0.5, 17) * 0.72;
    // Fatter on the outside edge, melting into the cheese on the inside.
    const outward = Math.cos(tube) * 0.5 + 0.5;
    const bumps = sampleHeight(tex, t, 1 - geo.uv[i * 2 + 1]) - 0.4;
    const s = puff * (0.94 + outward * 0.12) + bumps * 0.4;
    // The mesh is laid flat with geometry +z facing down.
    p[i * 3] = cx + dx * s;
    p[i * 3 + 1] = cy + dy * s;
    p[i * 3 + 2] = dz * s * (dz > 0 ? 0.5 : 1.03 + (puff - 1) * 0.8);
  }
  return weldNormals(geo);
}

/** Move every vertex of a geometry, then rebuild its normals. */
function deform(geo: Geometry, move: (p: { x: number; y: number; z: number }) => void) {
  const pos = geo.position;
  const p = { x: 0, y: 0, z: 0 };
  for (let i = 0; i < pos.length; i += 3) {
    p.x = pos[i];
    p.y = pos[i + 1];
    p.z = pos[i + 2];
    move(p);
    pos[i] = p.x;
    pos[i + 1] = p.y;
    pos[i + 2] = p.z;
  }
  return geo.computeNormals();
}

/** A point of an outline in the xy plane. */
interface Point {
  x: number;
  y: number;
}

interface SlabOptions {
  /** Outline in the xy plane, winding anticlockwise and visible from `centre`. */
  outline: Point[];
  centre?: Point;
  /** Planar bounds the painted texture covers. */
  bounds: Bounds;
  /** Height of the top face. `edge` runs from 0 at the centre to 1 on the outline. */
  top: (x: number, y: number, edge: number) => number;
  /** Where the rings of inside vertices sit, as fractions of the way out. Must end at 1. */
  rings?: number[];
}

/**
 * A solid slice filling an outline: a top face with vertices inside it so it
 * can be bent, a wall down to z = 0 and a flat underside. The top and wall
 * share their edge, so a top that dips toward the outline reads as a rounded
 * rim. UVs are planar, so the wall picks up the colour of the outline.
 */
function slab({ outline, centre = { x: 0, y: 0 }, bounds: b, top, rings = [0.3, 0.6, 0.82, 0.94, 1] }: SlabOptions) {
  const n = outline.length;
  const positions: number[] = [];
  const uvs: number[] = [];
  const index: number[] = [];
  const push = (x: number, y: number, z: number) => {
    positions.push(x, y, z);
    uvs.push((x - b.minX) / (b.maxX - b.minX), (y - b.minY) / (b.maxY - b.minY));
    return positions.length / 3 - 1;
  };

  // Top face: a fan around the centre, then rings out to the outline.
  push(centre.x, centre.y, top(centre.x, centre.y, 0));
  for (const f of rings) {
    for (const p of outline) {
      const x = centre.x + (p.x - centre.x) * f;
      const y = centre.y + (p.y - centre.y) * f;
      push(x, y, top(x, y, f));
    }
  }
  for (let i = 0; i < n; i++) index.push(0, 1 + i, 1 + ((i + 1) % n));
  for (let j = 1; j < rings.length; j++) {
    for (let i = 0; i < n; i++) {
      const a = 1 + (j - 1) * n + i;
      const a2 = 1 + (j - 1) * n + ((i + 1) % n);
      index.push(a, a + n, a2 + n, a, a2 + n, a2);
    }
  }

  // Wall from the top's outer ring down to the underside, then the underside itself.
  const rim = 1 + (rings.length - 1) * n;
  const foot = positions.length / 3;
  for (const p of outline) push(p.x, p.y, 0);
  for (let i = 0; i < n; i++) {
    const i2 = (i + 1) % n;
    index.push(rim + i, foot + i, foot + i2, rim + i, foot + i2, rim + i2);
  }
  const under = push(centre.x, centre.y, 0);
  for (let i = 0; i < n; i++) index.push(under, foot + ((i + 1) % n), foot + i);

  return geometryFrom(positions, uvs, index);
}

/** Bilinear sample of a painted height map. u, v in 0..1 with v running top-down like the canvas. */
function sampleHeight(tex: Painted, u: number, v: number) {
  const { heightData, width, height } = tex;
  const fx = clamp01(u) * (width - 1);
  const fy = clamp01(v) * (height - 1);
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(x0 + 1, width - 1);
  const y1 = Math.min(y0 + 1, height - 1);
  const tx = fx - x0;
  const ty = fy - y0;
  return mix(
    mix(heightData[y0 * width + x0], heightData[y0 * width + x1], tx),
    mix(heightData[y1 * width + x0], heightData[y1 * width + x1], tx),
    ty,
  );
}

const CHEESE_RELIEF = 0.028;
const cheeseHeight = (h: number) => (h - 0.2) * CHEESE_RELIEF;

/** Push a flat ring's vertices up by a planar height map (ring UVs span its bounding square). */
function displaceRing(geo: Geometry, tex: Painted) {
  for (let i = 0; i < geo.count; i++) {
    // Canvas rows run top-down, texture v runs bottom-up.
    geo.position[i * 3 + 2] = cheeseHeight(sampleHeight(tex, geo.uv[i * 2], 1 - geo.uv[i * 2 + 1]));
  }
  return geo.computeNormals();
}

/* ------------------------------------------------------------------ */
/* Photographed toppings                                               */
/* ------------------------------------------------------------------ */

type Kind = keyof ToppingCounts;
type PhotoKind = keyof typeof photoManifest.toppings;

/** One topping cut out of a photo: its outline as radii from the tile centre, as fractions of the tile. */
interface PhotoCutout {
  /** Clockwise from 3 o'clock in the image. */
  outer: number[];
  /** The hole of a ring-shaped slice, if it has one. */
  inner: number[] | null;
}

/** All the cut-outs of one topping, packed side by side into one texture. */
interface PhotoSheet {
  texture: WebGLTexture;
  normalMap: WebGLTexture;
  cutouts: PhotoCutout[];
}
type PhotoSet = Partial<Record<PhotoKind, PhotoSheet>>;

/** How far a cut-out's widest point sits from its tile centre. Must match tools/cutout.mjs. */
const PHOTO_FILL = 0.46;

interface PhotoLook {
  /** World distance from the model's centre to the cut-out's widest point. */
  radius: number;
  thick: number;
  rough: number;
  clearcoat: number;
  /** Multiplies the photo's colour. The photos were lit when taken, so most are darkened a little to stop the scene's light washing them out. */
  tint: string;
  /** Strength of the relief faked from the photo's brightness. Low for glossy things, whose highlights would read as bumps. */
  relief: number;
  /** Strength of the fine grain laid over the photo. */
  grain: number;
  /** Edges lifting like a shallow cup. */
  cup: number;
  /** Ripples around the rim. */
  wave: number;
  /** Uneven buckling all over. */
  buckle: number;
  /** For leaves: how far the two halves lift either side of the midrib. */
  fold: number;
}

/** Real-world shape and finish of each photographed topping: the photo only gives its outline and colour. */
const PHOTO_LOOK: Record<PhotoKind, PhotoLook> = {
  pepperoni: { radius: 0.078, thick: 0.009, rough: 0.35, clearcoat: 0.3, tint: '#ededed', relief: 0.65, grain: 1, cup: 0.007, wave: 0.004, buckle: 0.002, fold: 0 },
  mushroom: { radius: 0.073, thick: 0.015, rough: 0.5, clearcoat: 0, tint: '#ededed', relief: 0.65, grain: 1, cup: 0.002, wave: 0.002, buckle: 0.004, fold: 0 },
  // Fresh basil goes on after the oven: bright, smooth, creased down the middle.
  basil: { radius: 0.095, thick: 0.0018, rough: 0.5, clearcoat: 0, tint: '#d7edba', relief: 0.7, grain: 0.5, cup: 0.002, wave: 0.004, buckle: 0.005, fold: 0.009 },
  // Baked olive slices: matt black flesh with a soft wet sheen, not a mirror gloss.
  olive: { radius: 0.05, thick: 0.016, rough: 0.4, clearcoat: 0.25, tint: '#d8d8d8', relief: 0.8, grain: 1, cup: 0, wave: 0.001, buckle: 0.001, fold: 0 },
  jalapeno: { radius: 0.056, thick: 0.014, rough: 0.36, clearcoat: 0.3, tint: '#ededed', relief: 0.65, grain: 1, cup: 0, wave: 0.001, buckle: 0, fold: 0 },
  ham: { radius: 0.066, thick: 0.008, rough: 0.5, clearcoat: 0, tint: '#ededed', relief: 0.65, grain: 1, cup: 0.004, wave: 0.004, buckle: 0.008, fold: 0 },
};

/** Fetch every topping atlas listed in the manifest. A topping whose atlas fails to load is left off the pizza. */
async function loadPhotos(gl: GL): Promise<PhotoSet> {
  const set: PhotoSet = {};
  const sheets = photoManifest.toppings as Partial<Record<PhotoKind, { file: string; cutouts: PhotoCutout[] }>>;
  await Promise.all(
    (Object.keys(sheets) as PhotoKind[]).map(async (kind) => {
      const sheet = sheets[kind]!;
      try {
        const image = await loadImage(sheet.file);
        set[kind] = {
          texture: createTexture(gl, image, { srgb: true, anisotropy: 8 }),
          // Smaller tiles pack the same slopes into fewer pixels, so the relief is scaled to stay as it was at 512.
          normalMap: createTexture(gl, photoNormals(image, (2.5 * image.height) / 512), { anisotropy: 8 }),
          cutouts: sheet.cutouts,
        };
      } catch {
        // Leave this kind off the pizza.
      }
    }),
  );
  return set;
}

/** A photo has no depth, so fake some: treat brightness as height. Read at half size, which also softens it. */
function photoNormals(image: HTMLImageElement, strength = 2.5) {
  const w = Math.max(1, image.width >> 1);
  const h = Math.max(1, image.height >> 1);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(image, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);
  const heights = new Float32Array(w * h);
  for (let i = 0; i < heights.length; i++) {
    heights[i] = (data[i * 4] * 0.3 + data[i * 4 + 1] * 0.59 + data[i * 4 + 2] * 0.11) / 255;
  }
  return new ImageData(normalMap(heights, w, h, strength, false, false), w, h);
}

/**
 * A ring-shaped slice (olive, jalapeño) between an inner and an outer outline,
 * which must have the same number of points at the same angles, anticlockwise.
 * Rounded over the top, with a wall down into the hole and one down the outside.
 */
function ringSlab(outer: Point[], inner: Point[], b: Bounds, thick: number) {
  const n = outer.length;
  // Across the ring from the foot of the inner wall to the foot of the outer: [position, height].
  const profile = [
    [0, 0],
    [0, 0.55],
    [0.12, 0.9],
    [0.3, 1],
    [0.5, 1],
    [0.7, 1],
    [0.88, 0.9],
    [1, 0.55],
    [1, 0],
  ];
  const positions: number[] = [];
  const uvs: number[] = [];
  const index: number[] = [];
  for (const [t, z] of profile) {
    for (let k = 0; k < n; k++) {
      const x = mix(inner[k].x, outer[k].x, t);
      const y = mix(inner[k].y, outer[k].y, t);
      positions.push(x, y, z * thick);
      uvs.push((x - b.minX) / (b.maxX - b.minX), (y - b.minY) / (b.maxY - b.minY));
    }
  }
  for (let r = 0; r < profile.length - 1; r++) {
    for (let k = 0; k < n; k++) {
      const a = r * n + k;
      const a2 = r * n + ((k + 1) % n);
      index.push(a, a + n, a2 + n, a, a2 + n, a2);
    }
  }
  return geometryFrom(positions, uvs, index);
}

/**
 * Model for one photo cut-out: a slice with the photo's outline, mapped to its
 * tile of the atlas, then bent a little so it isn't a flat sticker.
 */
function photoGeometry(kind: PhotoKind, cut: PhotoCutout, tile: number, tiles: number, seed: number) {
  const look = PHOTO_LOOK[kind];
  const widest = Math.max(...cut.outer);
  const W = look.radius / PHOTO_FILL; // world width of the whole tile
  const b: Bounds = { minX: -W / 2, maxX: W / 2, minY: -W / 2, maxY: W / 2 };
  const n = cut.outer.length;
  // Image y runs down and the model's runs up, which also flips the winding: walk the ring backwards.
  const ring = (radii: number[]) =>
    Array.from({ length: n }, (_, i) => {
      const k = (n - i) % n;
      const a = (k / n) * Math.PI * 2;
      return { x: Math.cos(a) * radii[k] * W, y: -Math.sin(a) * radii[k] * W };
    });
  const geo = cut.inner
    ? ringSlab(ring(cut.outer), ring(cut.inner), b, look.thick)
    : slab({
        outline: ring(cut.outer),
        bounds: b,
        top: (_x, _y, edge) => look.thick * (1 - 0.55 * smoothstep(0.8, 1, edge) ** 2),
      });
  for (let i = 0; i < geo.count; i++) geo.uv[i * 2] = (tile + geo.uv[i * 2]) / tiles;

  const rng = mulberry32(seed + tile * 31);
  const p2 = rng() * Math.PI * 2;
  const p3 = rng() * Math.PI * 2;
  const noise = makeNoise(seed + 211 + tile, 64);
  const reach = widest * W;
  // A leaf's long axis runs through its widest point (tip or stem), in model space.
  const longest = cut.outer.indexOf(widest);
  const axis = -(longest / n) * Math.PI * 2;
  return deform(geo, (p) => {
    const rr = Math.hypot(p.x, p.y) / reach;
    const a = Math.atan2(p.y, p.x);
    const across = Math.abs(-p.x * Math.sin(axis) + p.y * Math.cos(axis)) / (reach * 0.45);
    p.z +=
      look.fold * Math.pow(Math.min(across, 1.4), 1.4) +
      look.cup * rr ** 3 +
      (kind === 'mushroom' ? 0.009 * (1 - rr * rr) : 0) +
      look.wave * (Math.sin(a * 2 + p2) + 0.6 * Math.sin(a * 3 + p3)) * rr * rr +
      look.buckle * (noise.fbm(p.x * 22 + 3, p.y * 22 + 8, 2) - 0.5);
  });
}

/* ------------------------------------------------------------------ */
/* Surface grain                                                       */
/* ------------------------------------------------------------------ */

/**
 * A small tiling texture of fine grain shared by every food material:
 * red tints the colour, green varies the roughness, blue is a height field of
 * grain and pores. The painted maps give each surface its look at arm's
 * length; this keeps them from going smooth and plasticky when the zoom
 * magnifies them.
 */
function grainMap() {
  const SIZE = 256;
  const n = makeNoise(9001);
  const c = document.createElement('canvas');
  c.width = c.height = SIZE;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(SIZE, SIZE);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const u = (x / SIZE) * 16;
      const v = (y / SIZE) * 16;
      const tint = n.fbm(u, v, 4, 0.6, 16, 16);
      const rough = n.fbm(u + 40.5, v + 12.5, 3, 0.6, 16, 16);
      const pore = n.cells(u * 1.5, v * 1.5, 24, 24);
      const pores = smoothstep(0.05, 0.45, pore.f1);
      const height = n.fbm(u * 2 + 7.5, v * 2 + 3.5, 3, 0.55, 32, 32) * 0.6 + pores * 0.4;
      const i = (y * SIZE + x) * 4;
      img.data[i] = tint * 255;
      img.data[i + 1] = rough * 255;
      img.data[i + 2] = height * 255;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

/** A painted surface, with its maps as images ready to become textures. */
interface Painted {
  color: ImageData;
  normal: ImageData;
  rough: ImageData;
  heightData: Float32Array;
  width: number;
  height: number;
}
interface PaintedSet {
  cheese: Painted;
  crust: Painted;
}

/** Let the browser paint a frame between heavy steps. */
const breathe = () => new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));

/** Paint one surface in a worker of its own, off the page's thread. */
function paintInWorker(job: PaintJob): Promise<Painted> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./paint.worker.ts', import.meta.url), { type: 'module' });
    worker.onerror = reject;
    worker.onmessage = ({ data }: MessageEvent<Maps>) => {
      worker.terminate();
      const image = (bytes: Uint8ClampedArray<ArrayBuffer>) => new ImageData(bytes, data.width, data.height);
      resolve({ ...data, color: image(data.color), normal: image(data.normal), rough: image(data.rough) });
    };
    worker.postMessage(job);
  });
}

/** Decode the bake once. Keep the procedural base for browsers without AVIF. */
async function prepaint(report: ProgressCallback): Promise<PaintedSet> {
  report('Stretching the dough', 0);
  let image: ImageData | undefined;
  const bake = await loadImage('/pizza/margherita.avif').catch(() => null);
  if (bake) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = bake.width;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(bake, 0, 0);
    image = ctx.getImageData(0, 0, bake.width, bake.height);
  }
  const crust = paintInWorker({ what: 'crust', seed: SEED, image });
  const cheese = paintInWorker({ what: 'cheese', seed: SEED, image });
  void crust.then(() => report('Spreading sauce and grating cheese', 1 / 4));
  return { cheese: await cheese, crust: await crust };
}

/** A geometry and the material it is drawn with. */
interface Part {
  geometry: Geometry;
  material: Material;
}

interface BuiltPizza {
  /** One pizza, as a handful of merged meshes. Every nesting level draws the same ones. */
  parts: Part[];
  /** One of each topping on its own, standing up, for the options panel thumbnails. */
  samples: Partial<Record<Kind, Part>>;
  /** Textures made for this pizza alone, to delete with it. */
  textures: WebGLTexture[];
}

/** Rows of vertices around the cheese, and from its hole out to its edge. */
const TOP_AROUND = 320;
const TOP_ACROSS = 80;

function buildPizza(
  config: PizzaConfig,
  gl: GL,
  photos: PhotoSet,
  special: (kind: Silly, face?: number) => Part,
  painted: PaintedSet,
  /** The texture of a painted map, uploaded once and kept. */
  cached: (image: ImageData, options: TextureOptions) => WebGLTexture,
): BuiltPizza {
  const rng = mulberry32(SEED);
  const parts: Part[] = [];
  const tiled: TextureOptions = { wrap: 'repeat', anisotropy: 8 };

  // Inner pizza hole: next level is `ratio` the size, including its crust.
  const holeRadius = (CRUST_RADIUS + CRUST_TUBE) * RATIO * 0.97;

  /* Cheese + sauce top, from the hole out under the crust. */
  const cheese = painted.cheese;
  const cheeseMaterial: Material = {
    normalMap: cached(cheese.normal, tiled),
    roughMap: cached(cheese.rough, tiled),
    grain: { repeat: [30, 30], tint: 0.09, bump: 1.1 },
    receives: true,
  };
  // Built lying in the xy plane, then laid flat for drawing.
  const top = displaceRing(ring(holeRadius, DISC_RADIUS, TOP_AROUND, TOP_ACROSS), cheese);
  parts.push({ geometry: top.clone().transform(rotation(0, -Math.PI / 2)), material: cheeseMaterial });
  // Surface height at a point on the pizza, so toppings sit on the cheese.
  // Read back from the ring's own vertices rather than the height map, so it
  // matches the mesh that is actually drawn and toppings neither sink into it
  // nor hover over it. Laid flat, world z = -geometry y.
  const topHeights = top.position;
  const vertexHeight = (ring: number, spoke: number) => topHeights[(ring * (TOP_AROUND + 1) + spoke) * 3 + 2];
  const heightAt = (x: number, z: number) => {
    const across = clamp01((Math.hypot(x, z) - holeRadius) / (DISC_RADIUS - holeRadius)) * TOP_ACROSS;
    const around = ((Math.atan2(-z, x) / (Math.PI * 2) + 1) % 1) * TOP_AROUND;
    const j = Math.min(Math.floor(across), TOP_ACROSS - 1);
    const i = Math.min(Math.floor(around), TOP_AROUND - 1);
    const tj = across - j;
    const ti = around - i;
    return mix(
      mix(vertexHeight(j, i), vertexHeight(j, i + 1), ti),
      mix(vertexHeight(j + 1, i), vertexHeight(j + 1, i + 1), ti),
      tj,
    );
  };
  /**
   * The plane through the cheese under a topping's footprint: where a stiff
   * topping rests, and how it tilts to the local slope.
   */
  const fitAt = (x: number, z: number, footprint: number) => {
    const f = footprint * 0.7;
    const east = heightAt(x + f, z);
    const west = heightAt(x - f, z);
    const south = heightAt(x, z + f);
    const north = heightAt(x, z - f);
    const centre = heightAt(x, z);
    const mean = (east + west + south + north + centre) / 5;
    let peak = Math.max(east, west, south, north, centre);
    for (let i = 0; i < 8; i++) {
      const a = ((i + 0.5) / 8) * Math.PI * 2;
      const d = footprint * (i % 2 ? 0.4 : 0.9);
      peak = Math.max(peak, heightAt(x + Math.cos(a) * d, z + Math.sin(a) * d));
    }
    return { x, z, mean, h: mean * 0.1 + peak * 0.9, gx: (east - west) / (2 * f), gz: (south - north) / (2 * f) };
  };

  /*
   * Toppings mark the cheese around them: a soft contact shadow, and for the
   * fatty ones a halo of orange grease. Painted onto a copy of the cheese
   * colour map so every pizza gets marks that match its own toppings.
   */
  const stains = document.createElement('canvas');
  stains.width = stains.height = cheese.width;
  const ink = stains.getContext('2d')!;
  ink.putImageData(cheese.color, 0, 0);
  const halo = (x: number, z: number, from: number, to: number, colour: string, alpha: number) => {
    if (alpha <= 0) return;
    const px = (v: number) => (v / (2 * DISC_RADIUS)) * stains.width;
    const cx = px(x + DISC_RADIUS);
    const cy = px(z + DISC_RADIUS);
    const g = ink.createRadialGradient(cx, cy, px(from), cx, cy, px(to));
    g.addColorStop(0, `rgba(${colour},${alpha})`);
    g.addColorStop(1, `rgba(${colour},0)`);
    ink.fillStyle = g;
    ink.beginPath();
    ink.arc(cx, cy, px(to), 0, Math.PI * 2);
    ink.fill();
  };
  const stain = (x: number, z: number, radius: number, grease: number, shadow: number) => {
    halo(x, z, radius * 0.75, radius * 1.9, '216,98,28', grease);
    halo(x, z, radius * 0.71, radius * 1.42, '52,16,4', shadow * 1.32);
  };
  // The inner pizza presses a shadow into the cheese around its recess.
  halo(0, 0, holeRadius * 0.9, holeRadius * 1.45, '52,20,6', 0.6);

  /* Hole wall so the inner pizza sits in a little recess. */
  parts.push({
    geometry: tube(holeRadius, holeRadius, BASE_THICKNESS, 64).transform(translation(0, -BASE_THICKNESS / 2, 0)),
    material: { color: srgb('#6e3a16'), inside: true },
  });

  /* Crust. */
  const crustMaps = painted.crust;
  parts.push({
    geometry: crustGeometry(SEED, crustMaps).transform(compose(translation(0, -0.012, 0), rotation(0, Math.PI / 2))),
    material: {
      map: cached(crustMaps.color, { ...tiled, srgb: true }),
      normalMap: cached(crustMaps.normal, tiled),
      normalScale: 0.75,
      roughMap: cached(crustMaps.rough, tiled),
      grain: { repeat: [94, 10], tint: 0.14, bump: 2 },
      casts: true,
      receives: true,
    },
  });

  /* Toppings: the cut-out's outline gives the model its shape, the photo its surface. */
  const pick = <T,>(list: T[]) => list[Math.floor(rng() * list.length)];
  const models: Partial<Record<Kind, Part[]>> = {};
  for (const kind of Object.keys(photos) as PhotoKind[]) {
    const sheet = photos[kind]!;
    const look = PHOTO_LOOK[kind];
    const tiles = sheet.cutouts.length;
    // Tile the grain by real size: a tile is this many grain widths across.
    const across = look.radius / PHOTO_FILL / 0.06;
    const material: Material = {
      map: sheet.texture,
      color: srgb(look.tint),
      normalMap: sheet.normalMap,
      normalScale: look.relief,
      rough: look.rough,
      clearcoat: look.clearcoat,
      grain: { repeat: [tiles * across, across], tint: 0.08, bump: look.grain },
      casts: true,
      receives: true,
    };
    models[kind] = sheet.cutouts.map((cut, i) => ({ geometry: photoGeometry(kind, cut, i, tiles, SEED), material }));
  }

  const placed: Array<{ x: number; z: number; r: number }> = [];
  const minR = holeRadius + 0.1;
  const maxR = CRUST_RADIUS - CRUST_TUBE - 0.05;

  function place(radius: number, tries = 40): { x: number; z: number } | null {
    for (let i = 0; i < tries; i++) {
      const a = rng() * Math.PI * 2;
      const d = Math.sqrt(mix(minR * minR, maxR * maxR, rng()));
      const x = Math.cos(a) * d;
      const z = Math.sin(a) * d;
      const ok = placed.every((p) => Math.hypot(p.x - x, p.z - z) > (p.r + radius) * 0.85);
      if (ok) {
        placed.push({ x, z, r: radius });
        return { x, z };
      }
    }
    return null;
  }

  /*
   * Toppings are baked straight into the pizza rather than placed as objects:
   * each one is moved into position, pressed onto the cheese under it vertex
   * by vertex, and then everything sharing a material is merged into a single
   * mesh. Nothing hovers, and a pizza costs a handful of draw calls instead of
   * one per topping.
   */
  const baked = new Map<Material, Geometry[]>();
  /** Models are built lying in the xy plane; stand them up so y is up. */
  const stand = rotation(0, -Math.PI / 2);

  interface Lay {
    x: number;
    z: number;
    /** Size along x, up, and along z once the model is y-up. */
    scale: [number, number, number];
    /** Small random lean, radians about x and z. */
    lean: number;
    footprint: number;
    /** 0 rests stiffly on the fitted plane, 1 follows every bump of the cheese. */
    conform: number;
  }
  /** Slices rest just proud of the cheese so the two never fight for the same depth. */
  const LIFT = 0.0002;

  const lay = (model: Part, o: Lay) => {
    const fit = fitAt(o.x, o.z, o.footprint);
    const leanX = (rng() - 0.5) * o.lean;
    const turn = rng() * Math.PI * 2;
    const leanZ = (rng() - 0.5) * o.lean;
    const m = compose(translation(o.x, 0, o.z), rotation(1, turn), rotation(0, leanX), rotation(2, leanZ), scaling(...o.scale), stand);

    // Rigid pieces settle into the cheese. Their plane has a constant slope,
    // so even detailed models only need one footprint sample per instance.
    const base = o.conform ? fit.h + LIFT : fit.mean - 0.001;
    const surface = (x: number, z: number) => {
      const plane = base + fit.gx * (x - fit.x) + fit.gz * (z - fit.z);
      return o.conform ? mix(plane, heightAt(x, z) + LIFT, o.conform) : plane;
    };
    const E = 0.004;
    const g = model.geometry.clone().transform(m);
    const p = g.position;
    const n = g.normal;
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i];
      const z = p[i + 2];
      const h = surface(x, z);
      p[i + 1] += h;
      // Adding a height field shears the model, so shear its normals to match.
      const hx = o.conform ? (surface(x + E, z) - h) / E : fit.gx;
      const hz = o.conform ? (surface(x, z + E) - h) / E : fit.gz;
      const ny = n[i + 1];
      const nx = n[i] - hx * ny;
      const nz = n[i + 2] - hz * ny;
      const len = Math.hypot(nx, ny, nz) || 1;
      n[i] = nx / len;
      n[i + 1] = ny / len;
      n[i + 2] = nz / len;
    }
    const list = baked.get(model.material);
    if (list) list.push(g);
    else baked.set(model.material, [g]);
  };

  /** Place up to the configured number of one topping. A topping whose photos failed to load is left off. */
  const scatter = (kind: Kind, footprint: number, make: (model: Part, x: number, z: number) => void) => {
    const variants = models[kind];
    if (!variants) return;
    for (let i = 0; i < config.toppings[kind]; i++) {
      const pos = place(footprint);
      if (pos) make(pick(variants), pos.x, pos.z);
    }
  };

  // Give the specials space before filling in the smaller ingredients.
  for (const kind of specials) {
    if (!config.toppings[kind]) continue;
    models[kind] = kind === 'dice' ? Array.from({ length: 6 }, (_, i) => special(kind, i)) : [special(kind)];
    const radius = kind === 'bolts' || kind === 'bricks' ? 0.068 : 0.052;
    scatter(kind, radius, (model, x, z) => {
      const s = 0.86 + rng() * 0.26;
      lay(model, { x, z, scale: [s, s, s], lean: 0.06, footprint: radius, conform: 0 });
      const contact = (kind === 'cacti' || kind === 'saturn' ? 0.032 : radius) * s;
      halo(x, z, contact * 0.4, contact * 1.55, '52,16,4', 0.52);
      halo(x, z, contact * 0.68, contact * 1.07, '36,10,2', 0.65);
      if (kind === 'uranium') halo(x, z, 0.012, 0.115, '163,255,30', 0.84);
    });
  }

  scatter('pepperoni', 0.078, (model, x, z) => {
    const s = 0.8 + rng() * 0.45;
    lay(model, {
      x,
      z,
      scale: [s, 0.85 + rng() * 0.35, s * (0.92 + rng() * 0.16)],
      lean: 0.04,
      footprint: 0.075 * s,
      conform: 0.85,
    });
    stain(x, z, 0.078 * s, 0.5, 0.5);
  });
  scatter('mushroom', 0.075, (model, x, z) => {
    const s = 0.8 + rng() * 0.28;
    lay(model, { x, z, scale: [s, s, s], lean: 0.08, footprint: 0.06 * s, conform: 0.7 });
    stain(x, z, 0.063 * s, 0.12, 0.45);
  });
  scatter('basil', 0.07, (model, x, z) => {
    const s = 0.75 + rng() * 0.35;
    lay(model, {
      x,
      z,
      scale: [s * (0.85 + rng() * 0.3), s * (0.7 + rng() * 0.8), s],
      lean: 0.1,
      footprint: 0.05 * s,
      conform: 0.75,
    });
    stain(x, z, 0.05 * s, 0, 0.4);
  });
  scatter('olive', 0.045, (model, x, z) => {
    const s = 0.85 + rng() * 0.3;
    lay(model, { x, z, scale: [s * (0.9 + rng() * 0.2), 1, s], lean: 0.16, footprint: 0.04 * s, conform: 0.35 });
    stain(x, z, 0.04 * s, 0.15, 0.5);
  });
  scatter('jalapeno', 0.055, (model, x, z) => {
    const s = 0.8 + rng() * 0.35;
    lay(model, { x, z, scale: [s, 1, s], lean: 0.14, footprint: 0.05 * s, conform: 0.4 });
    stain(x, z, 0.05 * s, 0.1, 0.45);
  });
  scatter('ham', 0.065, (model, x, z) => {
    const s = 0.75 + rng() * 0.4;
    lay(model, { x, z, scale: [s, s, s], lean: 0.08, footprint: 0.055 * s, conform: 0.9 });
    stain(x, z, 0.056 * s, 0.25, 0.45);
  });

  for (const [material, geometries] of baked) parts.push({ geometry: merge(geometries), material });

  const samples: BuiltPizza['samples'] = {};
  for (const kind of Object.keys(photos) as PhotoKind[]) {
    const model = models[kind]![0];
    samples[kind] = { geometry: model.geometry.clone().transform(stand), material: model.material };
  }

  // The cheese is drawn with the stained copy of its colour map.
  cheeseMaterial.map = createTexture(gl, stains, { srgb: true, anisotropy: 8 });

  return { parts, samples, textures: [cheeseMaterial.map] };
}

/* ------------------------------------------------------------------ */
/* Scene                                                               */
/* ------------------------------------------------------------------ */

const radians = (degrees: number) => (degrees * Math.PI) / 180;

/** A camera `distance` from the middle of the pizza, raised `elevation` degrees above its surface. */
function cameraAt(fov: number, aspect: number, elevation: number, distance: number): View {
  const eye: Vec3 = [0, Math.sin(radians(elevation)) * distance, Math.cos(radians(elevation)) * distance];
  return { projection: perspective(fov, aspect, 0.05, 200), view: lookAt(eye, [0, 0, 0]), eye };
}

export async function createPizza(
  canvas: HTMLCanvasElement,
  initial: Partial<PizzaConfig> = {},
  onProgress: ProgressCallback = () => {},
): Promise<PizzaController> {
  const config: PizzaConfig = { ...defaultConfig, ...initial, toppings: { ...defaultConfig.toppings, ...initial.toppings } };

  const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, powerPreference: 'high-performance' });
  if (!gl) throw new Error('This browser cannot draw the pizza: it has no WebGL2.');
  const pixelRatio = Math.min(window.devicePixelRatio, 2);
  const renderer = createRenderer(gl);
  renderer.setGrain(createTexture(gl, grainMap(), { wrap: 'repeat', anisotropy: 4 }));

  /* What is drawn each frame: every mesh of the pizza once per nesting level, and from where. */
  let items: Item[] = [];
  let view = cameraAt(config.fov, 1, config.elevation, 2.9);
  const drawScene = (target: Target | null) => renderer.render(items, view, target);

  /* Look transitions: keep the frame from before a change, then wipe from it to the live result. */
  const transition = createTransition(gl);
  let before: Target | null = null;
  let live: Target | null = null;

  const makePipeline = () => createPipeline({ gl, effect: config.effect, pixelSize: PIXEL_SIZE, drawScene });
  let pipeline: EffectPipeline = makePipeline();
  const rebuildPipeline = () => {
    pipeline.dispose();
    pipeline = makePipeline();
    pipeline.setSize(canvas.width, canvas.height);
  };

  /** Run `change` with a wipe from the frame before it to the frames after. */
  function withTransition(change: () => void) {
    before ??= createTarget(gl!, 'image', canvas.width, canvas.height);
    pipeline.render(before, elapsed);
    change();
    transition.begin(performance.now());
  }

  /* Pizza */
  let meshes: Mesh[] = [];
  let ownTextures: WebGLTexture[] = [];
  let samples: BuiltPizza['samples'] = {};
  const uploaded = new Map<ImageData, WebGLTexture>();
  const cached = (source: ImageData, options: TextureOptions) => {
    let texture = uploaded.get(source);
    if (!texture) uploaded.set(source, (texture = createTexture(gl, source, options)));
    return texture;
  };

  // Build a special only when it is ordered or its thumbnail is requested.
  const toys = new Map<string, Part>();
  const steel: Material = { color: srgb('#bed0df'), rough: 0.28, metal: true, casts: true, receives: true };
  let plastic: Material | undefined;
  function special(kind: Silly, face = 0): Part {
    const key = face ? kind + face : kind;
    const existing = toys.get(key);
    if (existing) return existing;
    if (kind === 'nuts' || kind === 'bolts') {
      const { nut, bolt } = hardware();
      toys.set('nuts', { geometry: nut, material: steel });
      toys.set('bolts', { geometry: bolt, material: steel });
    } else if (kind === 'uranium') {
      toys.set(kind, {
        geometry: crystals(),
        material: { color: srgb('#3eff32'), rough: 0.22, glow: 0.95, casts: true },
      });
    } else {
      plastic ??= toyMaterial(gl!);
      toys.set(key, { geometry: toyGeometry(kind, face), material: plastic });
    }
    return toys.get(key)!;
  }

  function rebuild() {
    meshes.forEach((mesh) => mesh.free());
    ownTextures.forEach((texture) => gl!.deleteTexture(texture));
    const built = buildPizza(config, gl!, photos, special, painted, cached);
    meshes = built.parts.map((part) => renderer.upload(part.geometry, part.material));
    ownTextures = built.textures;
    samples = built.samples;
  }

  // Start the downloads first, so they arrive while the base is being painted.
  const loading = Promise.all([loadPhotos(gl), loadImage('/pizza/env.webp')]);
  const painted = await prepaint(onProgress);
  const [photos, studio] = await loading;
  renderer.setEnvironment(studio);
  rebuild();

  /* Camera framing */
  let insetRight = 0;
  let insetBottom = 0;
  let dirty = true;
  function aim() {
    dirty = true;
    const aspect = canvas.width / canvas.height;
    // Keep the pizza filling the viewport: back off on portrait screens and narrow lenses.
    const distance = (aspect < 1 ? 2.9 / Math.max(aspect, 0.5) : 2.9) * (42 / config.fov);
    view = cameraAt(config.fov, aspect, Math.min(Math.max(config.elevation, 10), 89.9), distance);
    // Move the vanishing point into the free space without stretching the pizza.
    view.projection[8] = insetRight;
    view.projection[9] = -insetBottom;
  }
  // Sized from the canvas as it is laid out, not from the window: on phones the
  // two disagree while the address bar is showing, which stretched the picture.
  function resize() {
    const width = Math.max(1, Math.floor(canvas.clientWidth * pixelRatio));
    const height = Math.max(1, Math.floor(canvas.clientHeight * pixelRatio));
    if (width === canvas.width && height === canvas.height) return;
    canvas.width = width;
    canvas.height = height;
    pipeline.setSize(canvas.width, canvas.height);
    deleteTarget(before);
    deleteTarget(live);
    before = live = null;
    aim();
  }
  resize();
  new ResizeObserver(resize).observe(canvas);

  /* Animation */
  let paused = false;
  let phase = 0; // 0..1 progress through one zoom cycle
  let spin = 0; // accumulated rotation of the whole stack, radians
  let last = performance.now();
  let elapsed = 0;

  /** Work out where every level of the stack sits for the current phase and spin. */
  function pose() {
    // Level 1 fills the frame at phase 0 and level 2 at phase 1.
    const k = RATIO;
    const scale = Math.pow(k, -(1 + phase));
    // Each level sits LEVEL_DROP below its parent, so level n is at
    // LEVEL_DROP * (1 - k^n) / (1 - k) in the stack's own space. Lift the stack so the
    // level currently in focus (n = 1 + phase) always sits at the origin,
    // otherwise the stack drifts down over a cycle and snaps back on reset.
    const lift = (-scale * LEVEL_DROP * (1 - Math.pow(k, 1 + phase))) / (1 - k);
    // Each level sits just inside its parent's recess, a fraction of its size.
    const nest = compose(translation(0, LEVEL_DROP, 0), scaling(k));
    const levels: Mat4[] = [compose(translation(0, lift, 0), rotation(1, spin), scaling(scale))];
    for (let i = 1; i < LEVELS; i++) levels.push(multiply(levels[i - 1], nest));
    items = meshes.flatMap((mesh) => levels.map((matrix) => ({ mesh, matrix })));
  }

  function draw() {
    pose();
    if (transition.running && before) {
      live ??= createTarget(gl!, 'image', canvas.width, canvas.height);
      pipeline.render(live, elapsed);
      transition.draw(live, before, null);
    } else pipeline.render(null, elapsed);
  }

  function frame(now: number) {
    requestAnimationFrame(frame);
    const dt = paused ? 0 : Math.min((now - last) / 1000, 0.1);
    last = now;
    if (paused && !dirty && !transition.running) return;
    dirty = false;

    elapsed += dt;
    const cycle = Math.max(config.cycleSeconds, 0.2);
    const step = (dt / cycle) * config.direction;
    phase += step;
    spin += step * config.spinTurns * Math.PI * 2;
    // Loop reset: once a cycle is done, level n+1 looks exactly like level n did at its start.
    phase = (phase + 1) % 1;
    spin = ((spin % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);

    if (import.meta.env.DEV) {
      // Development only: hold the animation at a chosen moment, to compare frames.
      const seek = (window as unknown as { __seek?: { phase: number; spin: number } }).__seek;
      if (seek) ({ phase, spin } = seek);
    }

    transition.tick(now);
    draw();
  }
  // Draw once before the reveal, so the first frame is already on the canvas.
  onProgress('Into the oven', 2 / 3);
  await breathe();
  draw();

  requestAnimationFrame(frame);

  /** A target's picture as a PNG data URL. */
  function targetToDataUrl(target: Target) {
    const { width, height } = target;
    const pixels = renderer.read(target);
    const out = document.createElement('canvas');
    out.width = width;
    out.height = height;
    const ctx = out.getContext('2d')!;
    const image = ctx.createImageData(width, height);
    const row = width * 4;
    // GL's rows run bottom-up.
    for (let y = 0; y < height; y++) image.data.set(pixels.subarray(y * row, (y + 1) * row), (height - 1 - y) * row);
    // Smoothed edges come back with their colour already faded by their coverage; a PNG wants it unfaded.
    for (let i = 0; i < image.data.length; i += 4) {
      const alpha = image.data[i + 3];
      if (alpha > 0 && alpha < 255) for (let c = 0; c < 3; c++) image.data[i + c] = Math.min(255, (image.data[i + c] * 255) / alpha);
    }
    ctx.putImageData(image, 0, 0);
    return out.toDataURL('image/png');
  }

  async function previews(section: string, show: (key: string, url: string) => void) {
    const size = 96;
    if (section === 'silly') return thumbnails(size, specials, show);
    if (section === 'toppings') return thumbnails(size, Object.keys(samples) as PhotoKind[], show);

    // Every look, drawn from the live pizza with a fixed, flattering camera so the tiles match whatever angle the page is at.
    const tile = cameraAt(42, 1, 50, 2.9);
    const picture = createTarget(gl!, 'image', size, size);
    for (const effect of EFFECTS) {
      const p = createPipeline({
        gl: gl!,
        effect,
        pixelSize: PIXEL_SIZE / 2,
        drawScene: (target) => renderer.render(items, tile, target),
      });
      p.setSize(size, size);
      p.render(picture, 1.3);
      show(effect, targetToDataUrl(picture));
      p.dispose();
      await breathe();
    }
    deleteTarget(picture);
  }

  async function thumbnails(size: number, kinds: Kind[], show: (key: Kind, url: string) => void) {
    const stage = createTarget(gl!, 'scene', size, size);
    const from = normalize([0.35, 1, 0.55]);
    for (const kind of kinds) {
      const { geometry, material } = samples[kind] ?? special(kind as Silly);
      const preview = samples[kind] ? geometry : geometry.clone().transform(rotation(0, -Math.PI / 2));
      const mesh = renderer.upload(preview, material);
      // Frame the ball that encloses the topping's bounding box.
      const low: Vec3 = [Infinity, Infinity, Infinity];
      const high: Vec3 = [-Infinity, -Infinity, -Infinity];
      preview.position.forEach((v, i) => {
        low[i % 3] = Math.min(low[i % 3], v);
        high[i % 3] = Math.max(high[i % 3], v);
      });
      const centre = low.map((v, i) => (v + high[i]) / 2) as Vec3;
      const radius = Math.hypot(high[0] - low[0], high[1] - low[1], high[2] - low[2]) / 2;
      const distance = (radius * 1.15) / Math.sin(radians(14));
      const eye = centre.map((v, i) => v + from[i] * distance) as Vec3;
      renderer.render([{ mesh, matrix: identity() }], { projection: perspective(28, 1, 0.01, 10), view: lookAt(eye, centre), eye }, stage, true);
      show(kind, targetToDataUrl(stage));
      mesh.free();
      await breathe();
    }
    deleteTarget(stage);
  }

  return {
    config,
    pause(value) {
      paused = value;
    },
    frameEditor(right, bottom) {
      insetRight = right;
      insetBottom = bottom;
      aim();
    },
    previews,
    update(patch) {
      dirty = true;
      const lookChanged = patch.effect !== undefined && patch.effect !== config.effect;
      Object.assign(config, patch, patch.toppings ? { toppings: { ...config.toppings, ...patch.toppings } } : {});
      const apply = () => {
        if (lookChanged) rebuildPipeline();
        if (patch.elevation !== undefined || patch.fov !== undefined) aim();
        if (patch.toppings) rebuild();
      };
      // Wipe between looks; everything else changes live.
      if (lookChanged) withTransition(apply);
      else apply();
    },
  };
}
