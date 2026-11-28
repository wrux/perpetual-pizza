// Draws the pictures shown when a link to the site is shared: the real pizza, darkened, with the
// logo and one line of words over it.
//
//   node tools/brand/sharing-images.cjs
//
// The pizza pictures in tools/brand/backdrops are captures of the live app at each size (the canvas
// at 2x, with ?elevation=52 and the animation held still). The logo comes from src/assets.
// Writes public/og-wide.jpg, og-x.jpg and og-square.jpg.
const fs = require('fs'), path = require('path'), sharp = require('sharp');
const ROOT = path.join(__dirname, '../..'), OUT = path.join(ROOT, 'public');
const LOGO = fs.readFileSync(path.join(ROOT, 'src/assets/perpetual-pizza-logo.svg'), 'utf8');
const CREAM = '#f5ebd7', DARK = '#1c1c1e';
const LINE = 'THE NEVER ENDING DIGITAL PIZZA';

/** The logo in cream, `width` wide and centred across a picture `w` wide, with its top at y. */
const logo = (w, y, width) => `<svg x="${(w - width) / 2}" y="${y}" width="${width}" height="${(width * 758) / 1465}" viewBox="0 0 1465 758">${LOGO.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '').replaceAll('#123be0', CREAM)}</svg>`;
const words = (w, y, size) => `<text x="${w / 2}" y="${y}" fill="${CREAM}" font-family="'SF Pro Rounded','Arial Rounded MT Bold','Helvetica Neue',Arial,sans-serif" font-weight="800" font-style="italic" font-size="${size}" letter-spacing="${size * 0.14}" text-anchor="middle">${LINE}</text>`;

const PICTURES = {
  // Wide card: Facebook, LinkedIn, Slack, iMessage.
  'og-wide': { w: 1200, h: 630, backdrop: 'wide', logoWidth: 700, logoTop: 104, wordsAt: 538, wordSize: 26 },
  // X (Twitter) large card, 2:1.
  'og-x': { w: 1200, h: 600, backdrop: 'x', logoWidth: 680, logoTop: 92, wordsAt: 514, wordSize: 26 },
  // Square: WhatsApp and other small or square previews.
  'og-square': { w: 1200, h: 1200, backdrop: 'square', logoWidth: 940, logoTop: 318, wordsAt: 900, wordSize: 36 },
};

(async () => {
  for (const [name, { w, h, backdrop, logoWidth, logoTop, wordsAt, wordSize }] of Object.entries(PICTURES)) {
    // The pizza is dimmed, and dimmed a little more toward the middle, so the cream logo stands clear of it.
    const pizza = await sharp(path.join(__dirname, 'backdrops', `${backdrop}.jpg`)).resize(w, h, { fit: 'cover' }).modulate({ brightness: 0.62, saturation: 0.95 }).toBuffer();
    const over = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><defs><radialGradient id="dim" cx="50%" cy="50%" r="65%"><stop offset="0" stop-color="${DARK}" stop-opacity=".5"/><stop offset="1" stop-color="${DARK}" stop-opacity=".18"/></radialGradient></defs><path fill="url(#dim)" d="M0 0h${w}v${h}H0z"/>${logo(w, logoTop, logoWidth)}${words(w, wordsAt, wordSize)}</svg>`;
    const info = await sharp(pizza).composite([{ input: Buffer.from(over) }]).jpeg({ quality: 84, mozjpeg: true }).toFile(`${OUT}/${name}.jpg`);
    console.log(`${name}.jpg`, w, h, info.size);
  }
})();
