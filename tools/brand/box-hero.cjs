// Draws the pizza box for the About page's hero: turned a little, with a soft shadow under it, on
// the page's own colour. One for light mode and one for dark.
//
//   node tools/brand/box-hero.cjs
//
// A flat background compresses about a third smaller than a see-through one, so the page colour is
// baked in; it must match --paper in src/layouts/Layout.astro for each mode. Reads
// src/assets/about/box-source.webp and writes box-light.webp and box-dark.webp beside it, which
// Astro then resizes and compresses for the page.
const path = require('path'), sharp = require('sharp');
const DIR = path.join(__dirname, '../../src/assets/about');
const PAGES = { light: { paper: '#f5ebd7', shadow: 0.2 }, dark: { paper: '#1c1c1e', shadow: 0.45 } };
const TURN = -4, WIDTH = 1200;
const rgb = (h) => ({ r: parseInt(h.slice(1, 3), 16), g: parseInt(h.slice(3, 5), 16), b: parseInt(h.slice(5, 7), 16) });
const clear = { r: 0, g: 0, b: 0, alpha: 0 };

(async () => {
  const box = await sharp(path.join(DIR, 'box-source.webp')).trim().rotate(TURN, { background: clear }).toBuffer({ resolveWithObject: true });
  const { width, height } = box.info;
  // Room round the box: a little at the sides and top, more below for the shadow.
  const side = 40, top = 30, below = 150, W = width + side * 2, H = height + top + below;
  const outline = await sharp(box.data).extractChannel('alpha').toBuffer();
  const silhouette = await sharp({ create: { width, height, channels: 3, background: '#000' } }).joinChannel(outline).png().toBuffer();
  for (const [name, { paper, shadow }] of Object.entries(PAGES)) {
    const cast = await sharp({ create: { width: W, height: H, channels: 4, background: clear } }).composite([{ input: silhouette, left: side, top: top + 60 }]).png().toBuffer();
    const soft = await sharp(cast).blur(28).linear([1, 1, 1, shadow], [0, 0, 0, 0]).png().toBuffer();
    const info = await sharp({ create: { width: W, height: H, channels: 3, background: rgb(paper) } })
      .composite([{ input: soft }, { input: box.data, left: side, top }]).png().toBuffer()
      .then((flat) => sharp(flat).resize({ width: WIDTH }).webp({ lossless: true, effort: 6 }).toFile(path.join(DIR, `box-${name}.webp`)));
    console.log(`box-${name}.webp`, info.width, info.height, info.size);
  }
})();
