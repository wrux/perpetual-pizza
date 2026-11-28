// Draws the pictures shown when a link to the site is shared: the logo, a starburst carrying the
// "never ending pizza" line, rays, sparkles and a checkered wave.
//
//   node tools/brand/sharing-images.cjs
//
// The headline letters, checkers and sparkle are traced artwork (pieces.json); everything else is
// drawn here, and the logo comes from src/assets. Writes public/og-wide.png, og-x.png and og-square.png.
const fs = require('fs'), sharp = require('sharp');
const path = require('path');
const shapes = require('./pieces.json');
const ROOT = path.join(__dirname, '../..');
const LOGO = fs.readFileSync(path.join(ROOT, 'src/assets/perpetual-pizza-logo.svg'), 'utf8');
const OUT = path.join(ROOT, 'public');
const BLUE = '#123be0', RED = '#f05235', CREAM = '#f5ebd7', PAPER = '#fbf5ea';
const n = (v) => String(Math.round(v * 10) / 10);
const pathOf = (shape) => shape.subs.map((sub) => `M${n(sub.start[0])} ${n(sub.start[1])}` + sub.segs.map((s) => `C${s.slice(1).map((p) => `${n(p[0])} ${n(p[1])}`).join(' ')}`).join('') + 'z').join('');
const d = (ids) => ids.map((i) => pathOf(shapes[i])).join('');
const HEADLINE = d([5, 3, 2, 1, 0, 27, 21, 20, 18, 17, 15, 34, 32, 31, 29, 28]); // spans x 814..1643, y 16..727
const CHECKERS = d([33, 41, 42, 43, 44]); // spans x 0..1672, y 456..941
const SPARKLE = d([46]); // centred on 144, 104; about 86 across

let uid = 0;
/** The logo, `width` wide with its top-left corner at x, y. */
const logo = (x, y, width) => { const p = `l${uid++}-`; return `<svg x="${n(x)}" y="${n(y)}" width="${n(width)}" height="${n((width * 758) / 1465)}" viewBox="0 0 1465 758">${LOGO.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '').replace(/\b(id="|href="#|url\(#)/g, `$1${p}`)}</svg>`; };
/** The checkered wave along the bottom, flipped so it climbs to the right. `rise` is how tall it stands at the right edge. */
const checkers = (w, h, rise, drop = 0) => { const sx = w / 1672, sy = rise / (941 - 456); return `<g transform="translate(${w} ${n(h + drop)}) scale(${-sx.toFixed(4)} ${sy.toFixed(4)}) translate(0 -941)"><path fill="${BLUE}" d="${CHECKERS}"/></g>`; };
const sparkle = (x, y, size, fill = BLUE) => `<g transform="translate(${n(x)} ${n(y)}) scale(${(size / 86).toFixed(3)}) translate(-144 -104)"><path fill="${fill}" d="${SPARKLE}"/></g>`;
/** A many-pointed burst with the headline set inside it. */
function burst(cx, cy, r, turn = -8) {
  const points = 14, pts = [];
  // Points of slightly uneven length, the same every time.
  for (let i = 0; i < points * 2; i++) { const a = (Math.PI * i) / points - Math.PI / 2, k = i % 2 ? 0.8 : 1.04 + 0.07 * Math.sin(i * 2.3); pts.push(`${n(cx + Math.cos(a) * r * k)} ${n(cy + Math.sin(a) * r * k)}`); }
  const s = (r * 1.42) / 830; // the headline's width inside the burst
  return `<g transform="rotate(${turn} ${n(cx)} ${n(cy)})"><path fill="${RED}" stroke="${RED}" stroke-width="${n(r * 0.04)}" stroke-linejoin="round" d="M${pts.join('L')}z"/><g transform="translate(${n(cx)} ${n(cy)}) rotate(${-turn - 3}) scale(${s.toFixed(4)}) translate(-1228 -372)"><path fill="${PAPER}" d="${HEADLINE}"/></g></g>`;
}
const tri = (a, b, c) => `<path fill="${RED}" d="M${n(a[0])} ${n(a[1])}L${n(b[0])} ${n(b[1])}L${n(c[0])} ${n(c[1])}z"/>`;
/** Three short strokes flying off the logo's slice; x, y, width are the logo's own. */
const dashes = (x, y, width) => { const h = (width * 758) / 1465, at = (fx, fy) => `${n(x + fx * width)} ${n(y + fy * h)}`; return `<path fill="none" stroke="${RED}" stroke-width="${n(width * 0.013)}" stroke-linecap="round" d="M${at(0.962, 0.705)}L${at(1.02, 0.735)}M${at(0.935, 0.765)}L${at(0.978, 0.845)}M${at(0.9, 0.8)}L${at(0.918, 0.895)}"/>`; };

const LAYOUTS = {
  // Wide card: Facebook, LinkedIn, Slack, iMessage.
  'og-wide': { w: 1200, h: 630, draw: (w, h) => [
    checkers(w, h, 244, -22),
    tri([40, 62], [88, 16], [166, 132]), tri([150, 0], [226, 0], [214, 112]),
    tri([0, 420], [128, 450], [0, 490]), tri([0, 528], [168, 478], [0, 590]),
    sparkle(96, 160, 50), sparkle(52, 208, 68),
    logo(96, 44, 700), dashes(96, 44, 700),
    burst(1000, 208, 186),
  ] },
  // X (Twitter) large card, 2:1.
  'og-x': { w: 1200, h: 600, draw: (w, h) => [
    checkers(w, h, 232, -20),
    tri([40, 58], [88, 14], [164, 126]), tri([150, 0], [224, 0], [212, 106]),
    tri([0, 398], [126, 426], [0, 464]), tri([0, 500], [166, 452], [0, 562]),
    sparkle(96, 152, 48), sparkle(52, 198, 66),
    logo(98, 38, 676), dashes(98, 38, 676),
    burst(1004, 198, 178),
  ] },
  // Square: WhatsApp and other small or square previews.
  'og-square': { w: 1200, h: 1200, draw: (w, h) => [
    checkers(w, h, 300),
    tri([60, 190], [130, 120], [250, 310]), tri([220, 70], [330, 70], [312, 280]),
    tri([0, 880], [150, 916], [0, 960]), tri([0, 1010], [200, 952], [0, 1090]),
    sparkle(130, 400, 70), sparkle(72, 470, 96),
    logo(110, 420, 900), dashes(110, 420, 900),
    burst(905, 225, 200),
  ] },
};
(async () => {
  for (const [name, { w, h, draw }] of Object.entries(LAYOUTS)) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><path fill="${PAPER}" d="M0 0h${w}v${h}H0z"/>${draw(w, h).join('')}</svg>`;
    // Flat colours: a palette PNG is small and stays crisp.
    const info = await sharp(Buffer.from(svg)).png({ palette: true, colours: 64, effort: 10 }).toFile(`${OUT}/${name}.png`);
    console.log(`${name}.png`, w, h, info.size);
  }
})();
