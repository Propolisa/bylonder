// Fits the logo SVGs' viewBox to the drawn shape, square and centered, and renders the favicon and app icons from them
// on a transparent background (the maskable icon keeps an opaque one, which its format needs).
// usage: node scripts/app-icons.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import '../tests/e2e/tools.mjs';
import { chromium } from 'playwright';

const LOGO = new URL('../public/logo/', import.meta.url);
const SVGS = ['bylonder.svg', 'bylonder-32.svg'];
const PNGS = [['bylonder-32.png', 'bylonder-32.svg', 32], ...[192, 256, 512].map(size => [`bylonder-${size}.png`, 'bylonder.svg', size])];
const MASKABLE = { file: 'bylonder-maskable-512.png', size: 512, background: '#1d1d1d', safeZone: 0.8 };
const SEARCH = { x: -64, y: -64, size: 384, pixels: 3072 };

const read = name => readFileSync(new URL(name, LOGO), 'utf8');
const withViewBox = (svg, box) => svg.replace(/viewBox="[^"]*"/, `viewBox="${box.join(' ')}"`);
const round = n => Math.round(n * 1000) / 1000;

const browser = await chromium.launch();
const page = await browser.newPage();

const render = (svg, size, inset = 0, background = null) => page.evaluate(async ({ svg, size, inset, background }) => {
  const image = new Image();
  image.src = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  await image.decode();
  const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size });
  const context = canvas.getContext('2d');
  if (background) context.fillStyle = background, context.fillRect(0, 0, size, size);
  context.drawImage(image, inset, inset, size - 2 * inset, size - 2 * inset);
  return canvas.toDataURL('image/png');
}, { svg, size, inset, background });

const drawnBounds = async svg => page.evaluate(async (dataUrl) => {
  const image = new Image();
  image.src = dataUrl;
  await image.decode();
  const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
  const context = canvas.getContext('2d');
  context.drawImage(image, 0, 0);
  const { data, width, height } = context.getImageData(0, 0, image.width, image.height);
  let left = width, top = height, right = 0, bottom = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!data[(y * width + x) * 4 + 3]) continue;
    left = Math.min(left, x), right = Math.max(right, x + 1), top = Math.min(top, y), bottom = Math.max(bottom, y + 1);
  }
  return { left, top, right, bottom };
}, await render(svg, SEARCH.pixels));

async function squareViewBox(svg) {
  const scale = SEARCH.size / SEARCH.pixels;
  const pixels = await drawnBounds(withViewBox(svg, [SEARCH.x, SEARCH.y, SEARCH.size, SEARCH.size]));
  const [left, right] = [pixels.left, pixels.right].map(p => SEARCH.x + p * scale);
  const [top, bottom] = [pixels.top, pixels.bottom].map(p => SEARCH.y + p * scale);
  const side = Math.max(right - left, bottom - top);
  return [(left + right - side) / 2, (top + bottom - side) / 2, side, side].map(round);
}

const writePng = (name, dataUrl) => writeFileSync(new URL(name, LOGO), Buffer.from(dataUrl.split(',')[1], 'base64'));

for (const name of SVGS) writeFileSync(new URL(name, LOGO), withViewBox(read(name), await squareViewBox(read(name))));
for (const [name, svg, size] of PNGS) writePng(name, await render(read(svg), size));
const maskInset = MASKABLE.size * (1 - MASKABLE.safeZone / Math.SQRT2) / 2;
writePng(MASKABLE.file, await render(read('bylonder.svg'), MASKABLE.size, maskInset, MASKABLE.background));
await browser.close();
