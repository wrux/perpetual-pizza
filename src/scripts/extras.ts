import { compose, createTexture, geometryFrom, gridIndex, merge, rotation, scaling, torus, translation, type Geometry, type GL } from './gl';
import type labels from './silly.json';
import type { Material } from './renderer';

/** Join successive rings, keeping separate faces for the flat facets and bevels. */
function solid(sides: number, profile: number[][]) {
  const height = Math.max(...profile.map((point) => point[1]));
  const positions: number[] = [];
  const uv: number[] = [];
  const indices: number[] = [];
  for (let j = 1; j < profile.length; j++) {
    for (let i = 0; i < sides; i++) {
      const start = positions.length / 3;
      for (const k of [i, i + 1]) {
        const angle = 2 * Math.PI * k / sides;
        for (const [radius, z] of [profile[j - 1], profile[j]]) {
          uv.push(k / sides, z / height);
          positions.push(radius * Math.cos(angle), radius * Math.sin(angle), z);
        }
      }
      indices.push(start, start + 2, start + 1, start + 1, start + 2, start + 3);
    }
  }
  return geometryFrom(positions, uv, indices);
}

export function hardware() {
  const nut = solid(6, [
    [0.021, 0], [0.045, 0], [0.051, 0.006], [0.051, 0.028],
    [0.045, 0.034], [0.025, 0.034], [0.021, 0.03], [0.021, 0],
  ]);
  const head = solid(6, [[0, 0], [0.031, 0], [0.035, 0.004], [0.035, 0.024], [0.031, 0.028], [0, 0.028]]);
  const threads = Array.from({ length: 11 }, (_, i) => [
    [0.014, 0.028 + i * 0.009], [0.019, 0.032 + i * 0.009],
  ]).flat();
  const shaft = solid(16, [...threads, [0.014, 0.127], [0, 0.127]]);
  const bolt = merge([head, shaft]).transform(compose(translation(-0.063, 0, 0.025), rotation(1, 1.68)));
  return { nut, bolt };
}

export function crystals() {
  const shard = (x: number, tilt: number, r: number, h: number) =>
    solid(5, [[0, 0], [r, 0], [r, h * 0.7], [0, h]])
      .transform(compose(translation(x, 0, 0), rotation(1, tilt)));
  return merge([shard(0, 0.12, 0.026, 0.094), shard(-0.026, -0.58, 0.018, 0.062), shard(0.024, 0.76, 0.017, 0.05)]);
}

type Toy = Exclude<keyof typeof labels, 'uranium' | 'nuts' | 'bolts'>;

// A single strip of paint swatches lets all the multicoloured toys share one draw call.
const palette = ['#fffbef', '#101324', '#ffd324', '#ff7121', '#ec1532', '#91dc42', '#139268',
  '#23d8ec', '#2361e5', '#ff6494', '#9856e5', '#bcd9e8', '#994423', '#ffb342', '#322653', '#197c96', '#ffe2a6'];
const [white, black, yellow, orange, red, lime, green, cyan, blue, pink, violet, silver, brown, gold, plum, teal, cream] =
  palette.map((_, i) => (i + 0.5) / palette.length);

export function toyMaterial(gl: GL): Material {
  const strip = document.createElement('canvas');
  strip.width = palette.length;
  strip.height = 1;
  const ctx = strip.getContext('2d')!;
  palette.forEach((color, i) => {
    ctx.fillStyle = color;
    ctx.fillRect(i, 0, 1, 1);
  });
  return { map: createTexture(gl, strip, { srgb: true, flat: true }), enamel: true, rough: 0.31, clearcoat: 0.35, casts: true, receives: true };
}

// Assemble each small figurine upright in local units, with its feet at z = 0.
function paint(g: Geometry, color: number, x: number, y: number, z: number) {
  for (let i = 0; i < g.count; i++) g.uv[i * 2] = color;
  return g.transform(translation(x, y, z));
}

const tau = 2 * Math.PI;
const pair = (piece: (sign: number) => Geometry) => [-1, 1].map(piece);
const around = (n: number, piece: (i: number) => Geometry) =>
  Array.from({ length: n }, (_, i) => piece(i).transform(rotation(2, i * tau / n)));

// Indexed surfaces share smooth normals. Keep the small parts cheap at pizza scale.
function grid(cols: number, rows: number, vertex: (u: number, v: number) => number[]) {
  const p: number[] = [];
  for (let j = 0; j <= rows; j++) {
    for (let i = 0; i <= cols; i++) p.push(...vertex(i / cols, j / rows));
  }
  return geometryFrom(p, new Array((cols + 1) * (rows + 1) * 2).fill(0), gridIndex(cols, rows));
}

function sphere(n: number) {
  const g = grid(n, n / 2, (u, v) => [
    Math.sin(v * Math.PI) * Math.cos(u * tau), Math.sin(v * Math.PI) * Math.sin(u * tau), Math.cos(v * Math.PI),
  ]);
  g.normal.set(g.position);
  return g;
}
const round = sphere(24);
const small = sphere(12);
const bead = sphere(8);
function ball(c: number, x: number, y: number, z: number, w: number, d = w, h = w) {
  const r = Math.max(w, d, h);
  const mesh = r > 23 ? round : r > 6 ? small : bead;
  return paint(mesh.clone().transform(scaling(w, d, h)), c, x, y, z);
}

// Trace the outside of a turned part from bottom to top. Duplicate end vertices
// along the seam so the normal does not jump when a highlight sweeps past.
function lathe(c: number, profile: number[][], n = 32, ribs = 0) {
  const g = grid(n, profile.length - 1, (u, v) => {
    const [r, z] = profile[Math.round((1 - v) * (profile.length - 1))];
    const a = tau * u;
    const radius = ribs ? r * (1 + 0.09 * Math.cos(ribs * a)) : r;
    return [radius * Math.cos(a), radius * Math.sin(a), z];
  });
  for (let j = 0; j < profile.length; j++) {
    const first = j * (n + 1) * 3;
    for (let k = first; k < first + 3; k++) {
      g.normal[k] = g.normal[k + n * 3] = (g.normal[k] + g.normal[k + n * 3]) * 0.5;
    }
  }
  return paint(g, c, 0, 0, 0);
}

function disc(c: number, x: number, y: number, z: number, r: number, h: number, top = r) {
  const b = Math.min(r * 0.12, h * 0.3, 1.5, top * 0.5);
  return lathe(c, [[0, 0], [r - b, 0], [r, b], [top, h - b], [top - b, h], [0, h]], r < 13 ? 14 : 28)
    .transform(translation(x, y, z));
}

// Round each face around the same inner box. The normals on adjoining edges
// point away from the nearest point in that box and meet exactly.
function box(c: number, w: number, d: number, h: number, bevel: number) {
  const sizes = [w / 2, d / 2, h / 2];
  const faces: Geometry[] = [];
  for (let axis = 0; axis < 3; axis++) {
    for (const side of [-1, 1]) {
      const normals: number[] = [];
      const face = grid(5, 5, (u, v) => {
        const p = [0, 0, 0];
        const a = (axis + 1) % 3, b = (axis + 2) % 3;
        const edge = (t: number, r: number) => Math.sign(t - 0.5) * (r - Math.min(t, 1 - t) * 2.5 * bevel);
        p[axis] = side * sizes[axis];
        p[a] = edge(u, sizes[a]);
        p[b] = -side * edge(v, sizes[b]);
        const delta = p.map((x, i) => Math.sign(x) * Math.max(0, Math.abs(x) - sizes[i] + bevel));
        const len = Math.hypot(...delta);
        normals.push(...delta.map(x => x / len));
        return p.map((x, i) => x + delta[i] * (bevel / len - 1));
      });
      face.normal.set(normals);
      faces.push(face);
    }
  }
  return paint(merge(faces), c, 0, 0, h / 2);
}

const hoop = (c: number, r: number, tube: number, z: number) =>
  paint(torus(r, tube, 8, 32), c, 0, 0, z);

function die() {
  const pips: Geometry[] = [box(red, 72, 72, 72, 10)];
  // Each pair of opposite faces adds to seven.
  const faces = [[0], [-4, 4], [-4, 0, 4], [-4, -2, 2, 4], [-4, -2, 0, 2, 4], [-4, -2, -1, 1, 2, 4]];
  const axes = [rotation(0, Math.PI / 2), rotation(0, Math.PI), rotation(1, Math.PI / 2),
    rotation(1, -Math.PI / 2), rotation(0, 0), rotation(0, -Math.PI / 2)];
  faces.forEach((dots, i) => {
    for (const k of dots) {
      const y = Math.round(k / 3);
      const x = k - 3 * y;
      pips.push(ball(white, x * 18, y * 18, 35.6, 6.4, 6.4, 1.5)
        .transform(compose(translation(0, 0, 36), axes[i])));
    }
  });
  return pips;
}

function saturn() {
  // Latitude bands share the globe's curvature. Leave a gap between the rings.
  const globe = ball(violet, 0, 0, 0, 32, 32, 30);
  const stripes = [[-17, -13, pink], [-7, 2, plum], [2, 6, pink], [10, 12, cream], [14, 22, pink]];
  const bands = stripes.map(([low, high, color]) => lathe(color, [low, (low + high) / 2, high]
    .map(z => [32.4 * Math.sqrt(1 - (z / 30) ** 2), z])));
  const ring = (color: number, inner: number, outer: number) =>
    lathe(color, [[inner, -1], [outer, -1], [outer, 1], [inner, 1], [inner, -1]], 44);
  return [globe, ...bands, ring(gold, 38, 49), ring(cream, 49, 52), ring(gold, 55, 59)]
    .map(g => g.transform(compose(translation(0, 0, 31), rotation(1, 0.38), rotation(0, -0.23))));
}

function ladybird() {
  // Spots follow the wing curvature rather than standing proud of the shell.
  const shell = ball(red, 0, 5, 15, 38, 41, 28);
  const spots = [-14, 5, 24].flatMap(y => pair(s => {
    const patch = grid(14, 2, (u, v) => {
      const r = v * (y === 5 ? 7 : 5.5);
      const x = s * (y === 5 ? 23 : 15) + r * Math.cos(tau * u);
      const b = y + r * Math.sin(tau * u);
      return [x, b, 15.55 + 28 * Math.sqrt(1 - (x / 38) ** 2 - ((b - 5) / 41) ** 2)];
    });
    return paint(patch, black, 0, 0, 0);
  }));
  return [
    ball(black, 0, 4, 12, 39, 42, 13), shell, ...spots,
    ball(black, 0, 5, 15, 1.4, 41.5, 28.4), ball(black, 0, -33, 15, 24, 20, 17),
    ...pair(s => ball(white, 12 * s, -43, 26, 5)),
    ...pair(s => ball(black, 12 * s, -46, 29, 3)),
    ...[-15, 3, 21].flatMap(y => pair(s => ball(black, 35 * s, y, 7, 10, 4, 4))),
  ];
}

function cactus() {
  const lobe = (x: number, z: number, r: number, h: number, tilt: number) =>
    lathe(green, [[0, 0], [r * 0.72, 2], [r, h * 0.45], [r * 0.94, h * 0.8], [r * 0.67, h * 0.94], [0, h]], 36, 9)
      .transform(compose(translation(x, 0, z), rotation(1, tilt)));
  return [
    disc(brown, 0, 0, 0, 24, 28, 31), disc(orange, 0, 0, 24, 35, 9),
    disc(cream, 0, 0, 18, 29, 3, 30), disc(plum, 0, 0, 32, 30, 2),
    lobe(0, 32, 17, 62, 0), lobe(-11, 44, 11, 36, -0.81), lobe(10, 49, 10, 31, 0.92),
    ...around(7, () => ball(pink, 7, 0, 94, 6, 4, 5)), ball(yellow, 0, 0, 98, 5),
    ...around(7, i => ball(cream, 16, 0, 64 + (i % 3) * 6, 1.6)),
  ];
}

function saucer() {
  return [
    lathe(teal, [[0, 0], [20, 0], [48, 12], [56, 17], [54, 22], [0, 22]]),
    lathe(silver, [[54, 18], [58, 20], [55, 24], [34, 34], [0, 34]]),
    hoop(gold, 55, 2, 18), hoop(plum, 31, 3, 33),
    ball(teal, 0, 0, 33, 31, 31, 26), ball(cyan, 0, 0, 36, 29, 29, 25),
    ...around(10, () => ball(black, 45, 0, 28, 5, 6, 3)),
    ...around(10, i => ball(i % 2 ? yellow : cyan, 45, 0, 30, 4, 4, 3)),
  ];
}

// Faces look up towards the orbiting camera. A small catchlight makes each
// pupil readable even on the side of the pizza away from the studio light.
const eyes = (offset: number, y: number, z: number, r: number) => [
  ...pair(s => ball(black, s * offset, y, z, r, r * 0.82, r * 1.16)),
  ...pair(s => ball(white, s * offset - r * 0.27, y - r * 0.6, z + r * 0.7, r * 0.3)),
];

function doughnut() {
  const icing = grid(48, 9, (u, v) => {
    const a = tau * u;
    const dip = (1 + Math.cos(9 * a + Math.sin(4 * a))) ** 2 * 0.22;
    const b = Math.PI * (1 - v) - dip * v;
    const r = 33 + 18.7 * Math.cos(b);
    return [r * Math.cos(a), r * Math.sin(a), 21 + 18.7 * Math.sin(b)];
  });
  return [
    hoop(brown, 33, 18, 18), paint(icing, pink, 0, 0, 0),
    ...around(17, i => {
      const x = 33 + 9 * Math.sin(4 * i);
      return ball([cyan, yellow, white, red][i % 4], 0, 0, 0, 5, 1.8, 1.7)
        .transform(compose(translation(x, 0, 40 - (x - 33) ** 2 / 37), rotation(2, i * 5)));
    }),
  ];
}

function ghost() {
  const body = grid(36, 12, (u, v) => {
    const a = u * tau;
    const cap = Math.min(1, v * 2);
    const r = 34 * Math.sin(cap * Math.PI / 2) + v ** 5 * (5 + 4 * Math.sin(6 * a));
    return [r * Math.cos(a), r * Math.sin(a), 42 + 34 * Math.cos(cap * Math.PI / 2) - Math.max(0, 2 * v - 1) * (36 + 5 * Math.sin(6 * a))];
  });
  return [paint(body, white, 0, 0, 0), ...eyes(14, -29, 53, 6),
    ball(black, 0, -34, 38, 4, 3, 6), ...pair(s => ball(pink, 21 * s, -27, 42, 5, 2, 3)),
    ...pair(s => ball(white, 33 * s, -6, 31, 12, 9, 10))];
}

const figures: Record<Toy, () => Geometry[]> = {
  saturn, ladybugs: ladybird, cacti: cactus, dice: die, ufos: saucer, donuts: doughnut, ghosts: ghost,
  ducks: () => [
    ball(yellow, 0, 7, 22, 37, 45, 24), ball(yellow, 0, -20, 56, 30),
    ball(orange, 0, -48, 54, 18, 14, 6), ball(orange, 0, -46, 49, 15, 11, 4),
    ...eyes(16, -43, 66, 5), ...pair(s => ball(gold, s * 31, 8, 26, 10, 27, 13)),
    ball(yellow, 0, 44, 31, 14, 12, 13),
  ],
  eyes: () => [
    ball(white, 0, 0, 28, 44, 44, 30), ball(teal, 5, -6, 51, 27, 27, 10),
    ball(cyan, 5, -6, 54, 24, 24, 8), ball(black, 7, -8, 59, 18, 18, 6),
    ball(white, 0, -14, 65, 6, 6, 2), ball(white, 13, -5, 65, 2.5),
  ],
  frogs: () => [
    ball(lime, 0, 0, 24, 41, 35, 25), ball(cream, 0, -16, 19, 31, 21, 16),
    ball(black, 0, -36, 24, 10, 2, 2),
    ...pair(s => ball(green, s * 34, 12, 13, 16, 24, 14)),
    ...pair(s => ball(lime, s * 22, -13, 44, 19)),
    ...pair(s => ball(white, s * 22, -20, 49, 15)),
    ...eyes(22, -29, 57, 9), ...pair(s => ball(pink, s * 24, -27, 32, 5, 3, 3)),
    ...pair(s => ball(green, s * 24, -28, 6, 12, 11, 6)),
  ],
  aliens: () => [
    ball(lime, 0, 0, 30, 40, 36, 34), ...eyes(17, -25, 46, 11),
    ball(plum, 0, -35, 29, 5, 3, 3),
    ...pair(s => disc(green, 0, 0, 0, 3, 26).transform(compose(translation(s * 17, 0, 54), rotation(1, s * 0.4)))),
    ...pair(s => ball(lime, s * 27, 0, 79, 8)), ...pair(s => ball(pink, s * 25, -28, 32, 5, 2, 3)),
  ],
  cones: () => [
    box(black, 82, 82, 8, 3), disc(orange, 0, 0, 7, 36, 6),
    disc(orange, 0, 0, 12, 33, 19, 26), disc(white, 0, 0, 30, 26.5, 14, 21),
    disc(orange, 0, 0, 43, 21.5, 15, 16), disc(white, 0, 0, 57, 16.5, 10, 12),
    disc(orange, 0, 0, 66, 12.5, 16, 7), disc(black, 0, 0, 82, 4, 0.6),
  ],
  bricks: () => [
    box(blue, 108, 72, 34, 3),
    ...[-36, 0, 36].flatMap(x => pair(s => disc(blue, x, s * 18, 33, 11, 11))),
  ],
  hats: () => [
    lathe(black, [[0, 0], [49, 0], [53, 3], [51, 6], [32, 7], [30, 44], [37, 62], [36, 66], [30, 67], [0, 67]]),
    disc(red, 0, 0, 7, 34, 14, 33), hoop(gold, 32, 1.4, 21),
    box(gold, 16, 4, 11, 1).transform(translation(0, -33, 9)),
  ],
  flowers: () => [
    ...around(11, i => ball(i % 2 ? cream : white, 31, 0, 9 + i % 2 * 3, 23, 10, 7)),
    ball(gold, 0, 0, 13, 21, 21, 11), ...around(8, () => ball(yellow, 12, 0, 21, 4)),
  ],
  eggs: () => [
    ball(cream, 0, 0, 5, 52, 43, 6), ball(white, -4, 1, 8, 48, 40, 7),
    ball(white, -21, 18, 7, 29, 30, 7), ball(gold, 5, -5, 13, 26, 26, 9),
    ball(yellow, 5, -5, 16, 23, 23, 16),
  ],
  pizzas: () => [
    disc(gold, 0, 0, 0, 51, 9), hoop(brown, 47, 7, 8), disc(red, 0, 0, 9, 43, 2),
    disc(cream, 0, 0, 11, 39, 2), ...around(5, () => disc(red, 26, 0, 13, 10, 3)),
    ...around(5, () => ball(green, 24, 16, 15, 7, 4, 2)), disc(red, 0, 0, 13, 10, 3),
  ],
  snowmen: () => [
    ball(white, 0, 0, 26, 34), ball(white, 0, 0, 70, 26), hoop(red, 22, 6, 51),
    ...eyes(10, -22, 76, 3.6),
    disc(orange, 0, 0, 0, 6, 21, 0.5).transform(compose(translation(0, -23, 68), rotation(0, 1.27))),
    disc(black, 0, 0, 89, 26, 4), disc(black, 0, 0, 93, 17, 14),
    ...[14, 29].map(z => ball(black, 0, -32, z, 4)),
  ],
};

export function toyGeometry(kind: Toy, face = 0) {
  const g = merge(figures[kind]());
  // Rotate about the cube centre, then shade the face that actually touches the cheese.
  if (kind === 'dice' && face) {
    const axis = face < 4 ? 0 : 1;
    const turns = face < 4 ? face : face === 4 ? 1 : -1;
    g.transform(compose(translation(0, 0, 36), rotation(axis, turns * Math.PI / 2), translation(0, 0, -36)));
  }
  // Reserve the other UV channel for ambient shading near the base.
  for (let i = 0; i < g.count; i++) g.uv[i * 2 + 1] = Math.min(1, g.position[i * 3 + 2] / 42);
  return g.transform(scaling(0.001));
}
