// Draws the site's icons: a loop of two chasing arrows, from the logo's ring, on dark grey.
//
//   node tools/brand/icons.cjs
//
// Writes public/favicon.svg, favicon.ico, favicon-48x48.png, apple-touch-icon.png and the two
// android-chrome PNGs. A version with the logo's slice inside the loop is one setting away (SLICE).
const fs = require('fs'), path = require('path'), sharp = require('sharp');
const ROOT = path.join(__dirname, '../..'), OUT = path.join(ROOT, 'public');
const logo = fs.readFileSync(path.join(ROOT, 'src/assets/perpetual-pizza-logo.svg'), 'utf8');
const BLUE = '#123be0', RED = '#f05235', CREAM = '#f5ebd7', DARK = '#1c1c1e';
// The icon in use: with or without the slice, and what it sits on.
const SLICE = false, BACKGROUND = DARK;
const n = (v) => String(Math.round(v * 10) / 10);
const sliceD = logo.match(/<path id="slice" d="([^"]+)"/)[1];
const subs = sliceD.match(/M[^M]+/g), holes = subs.slice(-3).join('');
(async () => {
  // Where the slice sits in the logo's own coordinates.
  const flat = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1465" height="758" viewBox="0 0 1465 758"><path d="${sliceD}"/></svg>`)).flatten({ background: '#fff' }).png().toBuffer();
  const t = await sharp(flat).trim().toBuffer({ resolveWithObject: true });
  const box = { x: -t.info.trimOffsetLeft, y: -t.info.trimOffsetTop, w: t.info.width, h: t.info.height };

  /**
   * The icon on a 512 canvas: a loop of two chasing arrows, with or without the logo's slice inside.
   * `corner` rounds the background, `pad` draws everything smaller, and without the slice the loop
   * is drawn heavier so it holds up in a browser tab.
   */
  function icon({ corner = 0, pad = 0, slice = SLICE, bg = BACKGROUND, arrows = [CREAM, CREAM] } = {}) {
    const C = 256, k = 1 - pad;
    let inside = '';
    if (slice) {
      const s = (250 * k) / Math.max(box.w, box.h), tx = C - (box.x + box.w / 2) * s + 4, ty = C - (box.y + box.h / 2) * s + 6;
      inside = `<g transform="translate(${n(tx)} ${n(ty)}) scale(${s.toFixed(4)})"><path fill="${CREAM}" d="${holes}"/><path fill="${RED}" d="${sliceD}"/></g>`;
    }
    const rx = (slice ? 212 : 186) * k, ry = (slice ? 150 : 138) * k, th = (-30 * Math.PI) / 180, w = (slice ? 30 : 50) * k, cs = Math.cos(th), sn = Math.sin(th);
    const at = (deg) => { const a = (deg * Math.PI) / 180, u = rx * Math.cos(a), v = ry * Math.sin(a); return [C + u * cs - v * sn, C + u * sn + v * cs]; };
    const dirAt = (deg) => { const a = (deg * Math.PI) / 180, u = -rx * Math.sin(a), v = ry * Math.cos(a), x = u * cs - v * sn, y = u * sn + v * cs, l = Math.hypot(x, y); return [x / l, y / l]; };
    let ring = '';
    [192, 12].forEach((start, i) => {
      const end = start + (slice ? 136 : 128), p0 = at(start), p1 = at(end), [dx, dy] = dirAt(end + 4), len = (slice ? 84 : 112) * k, half = (slice ? 52 : 72) * k, r = (slice ? 9 : 12) * k;
      const back = [p1[0] - dx * 6, p1[1] - dy * 6], tip = [back[0] + dx * len, back[1] + dy * len], colour = arrows[i];
      ring += `<path fill="none" stroke="${colour}" stroke-width="${n(w)}" stroke-linecap="round" d="M${n(p0[0])} ${n(p0[1])}A${n(rx)} ${n(ry)} -30 0 1 ${n(p1[0])} ${n(p1[1])}"/>`;
      ring += `<path fill="${colour}" stroke="${colour}" stroke-width="${n(r * 2)}" stroke-linejoin="round" d="M${n(tip[0] - dx * r * 2)} ${n(tip[1] - dy * r * 2)}L${n(back[0] - dy * (half - r) + dx * r)} ${n(back[1] + dx * (half - r) + dy * r)}L${n(back[0] + dy * (half - r) + dx * r)} ${n(back[1] - dx * (half - r) + dy * r)}z"/>`;
    });
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="${corner}" fill="${bg}"/>${ring}${inside}</svg>\n`;
  }
  // `node tools/brand/icons.cjs options <file.png>` draws the candidates side by side and writes nothing else.
  if (process.argv[2] === 'options') {
    const candidates = [{}, { slice: false, bg: BLUE }, { slice: false, bg: DARK }, { slice: false, bg: DARK, arrows: [CREAM, RED] }, { slice: false, bg: DARK, arrows: [BLUE, RED] }, { slice: true, bg: DARK }];
    const tiles = []; let x = 12;
    for (const c of candidates) {
      const svg = Buffer.from(icon({ corner: 116, slice: true, bg: BLUE, ...c }));
      for (const [size, left, top] of [[160, 0, 12], [48, 0, 184], [32, 60, 184], [16, 104, 184]]) tiles.push({ input: await sharp(svg, { density: 300 }).resize(size, size).png().toBuffer(), left: x + left, top });
      x += 176;
    }
    await sharp({ create: { width: x, height: 246, channels: 3, background: '#e8e8e8' } }).composite(tiles).png().toFile(process.argv[3]);
    return;
  }
  // Browser tabs get rounded corners. Everything else is a full square, drawn a little smaller so that
  // nothing is lost when a phone or Google crops it to a circle or its own rounded shape.
  const rounded = icon({ corner: 116 }), square = Buffer.from(icon({ pad: 0.14 }));
  fs.writeFileSync(`${OUT}/favicon.svg`, rounded);
  for (const [name, size] of [['favicon-48x48.png', 48], ['apple-touch-icon.png', 180], ['android-chrome-192x192.png', 192], ['android-chrome-512x512.png', 512]]) {
    const info = await sharp(square, { density: 300 }).resize(size, size).png({ palette: true, effort: 10 }).toFile(`${OUT}/${name}`);
    console.log(name, info.size);
  }
  // The .ico holds one 32px PNG, for browsers that can't draw the SVG.
  const png = await sharp(Buffer.from(rounded), { density: 300 }).resize(32, 32).png().toBuffer();
  const head = Buffer.alloc(22); head.writeUInt16LE(1, 2); head.writeUInt16LE(1, 4); head[6] = 32; head[7] = 32; head.writeUInt16LE(1, 10); head.writeUInt16LE(32, 12); head.writeUInt32LE(png.length, 14); head.writeUInt32LE(22, 18);
  fs.writeFileSync(`${OUT}/favicon.ico`, Buffer.concat([head, png]));
  console.log('favicon.svg', rounded.length, 'favicon.ico', png.length + 22);
})();
