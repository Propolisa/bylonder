// Side-by-side and diff images of a Blender and a Bylonder screenshot, with mismatch scores, computed in a browser page.
// A pixel differs when its channels differ by more than DIFFERENT in sum, enough to ignore small color shifts. Two
// renderers place a letter's or line's edge a fraction of a pixel apart and blend it another way, so a pixel that
// differs counts as an edge, not as a real difference, when there is an edge and each picture's color there lies within
// the range of the colors the other has within 1 pixel of it (EDGE to spare in each channel). Where neither picture has an
// edge, channels off by more than SHADE in sum are another shade of the same thing, counted apart from both.
export const DIFFERENT = 48, EDGE = 16, SHADE = 12;

// The functions below run in the page, which knows them as `pixels`.
const PIXELS = ({ DIFFERENT, EDGE, SHADE }) => {
  const load = async (base64) => createImageBitmap(await (await fetch("data:image/png;base64," + base64)).blob());
  const read = (bitmap) => {
    const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
    ctx.drawImage(bitmap, 0, 0);
    return ctx.getImageData(0, 0, bitmap.width, bitmap.height);
  };
  const encode = async (canvas, type = "image/png") => {
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type, quality: 0.9 })).arrayBuffer());
    let text = "";
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(text);
  };
  // The lowest and highest value of each channel within 1 pixel of (x, y).
  const around = ({ data, width, height }, x, y) => {
    const low = [255, 255, 255], high = [0, 0, 0];
    for (let j = Math.max(0, y - 1); j <= Math.min(height - 1, y + 1); j++) for (let i = Math.max(0, x - 1); i <= Math.min(width - 1, x + 1); i++) for (let c = 0; c < 3; c++) {
      const value = data[(j * width + i) * 4 + c];
      if (value < low[c]) low[c] = value;
      if (value > high[c]) high[c] = value;
    }
    return { low, high };
  };
  const within = ({ data }, o, { low, high }) => low.every((value, c) => data[o + c] >= value - EDGE && data[o + c] <= high[c] + EDGE);
  const isEdge = ({ low, high }) => low.some((value, c) => high[c] - value > EDGE);
  const SAME = 0, SHADED = 1, EDGES = 2, REAL = 3;
  const apart = (a, o, b, p) => Math.abs(a.data[o] - b.data[p]) + Math.abs(a.data[o + 1] - b.data[p + 1]) + Math.abs(a.data[o + 2] - b.data[p + 2]);
  // How `a` at (x, y) compares with `b` at (u, v).
  const kind = (a, x, y, b, u, v) => {
    if (u < 0 || v < 0 || u >= b.width || v >= b.height) return REAL;
    const o = (y * a.width + x) * 4, p = (v * b.width + u) * 4, off = apart(a, o, b, p);
    if (off <= SHADE) return SAME;
    const nearA = around(a, x, y), nearB = around(b, u, v), edge = isEdge(nearA) || isEdge(nearB);
    if (off <= DIFFERENT) return edge ? SAME : SHADED;
    return edge && within(a, o, nearB) && within(b, p, nearA) ? EDGES : REAL;
  };
  // `a` in dark gray, for the differences to be drawn over.
  const gray = ({ data, width, height }) => {
    const image = new ImageData(width, height);
    for (let o = 0; o < data.length; o += 4) image.data.fill((data[o] + data[o + 1] + data[o + 2]) / 12, o, o + 3), (image.data[o + 3] = 255);
    return image;
  };
  const COLORS = { [SHADED]: [50, 90, 150, 255], [EDGES]: [200, 160, 40, 255], [REAL]: [255, 40, 90, 255] };
  const canvasOf = (image) => { const canvas = new OffscreenCanvas(image.width, image.height); canvas.getContext("2d").putImageData(image, 0, 0); return canvas; };
  return { load, read, encode, apart, kind, gray, canvasOf, COLORS, DIFFERENT, SAME, SHADED, EDGES, REAL };
};
const inPage = (page, fn, arg) => page.evaluate(`(async () => { const pixels = (${PIXELS})(${JSON.stringify({ DIFFERENT, EDGE, SHADE })}); return (${fn})(${JSON.stringify(arg)}, pixels); })()`);
const bytes = (base64) => Buffer.from(base64, "base64");

// `areas`: rectangles ({ type, x, y, width, height }) to score each on its own.
export async function compare(page, blenderPng, bylonderPng, areas) {
  const result = await inPage(page, async ({ left, right, areas }, { load, read, encode, kind, gray, canvasOf, COLORS, SHADED }) => {
    const [a, b] = await Promise.all([load(left), load(right)]), pa = read(a), pb = read(b), { width, height } = a;
    const diff = gray(pa), mask = new Uint8Array(width * height);
    for (let i = 0; i < mask.length; i++) {
      const x = i % width, y = (i - x) / width;
      mask[i] = kind(pa, x, y, pb, x, y);
      if (mask[i]) diff.data.set(COLORS[mask[i]], i * 4);
    }
    const score = (x0, y0, w, h) => {
      let n = 0;
      for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) n += mask[y * width + x] > SHADED;
      return n / (w * h);
    };
    const both = new OffscreenCanvas(width * 2, height), ctx = both.getContext("2d");
    ctx.drawImage(a, 0, 0);
    ctx.drawImage(b, width, 0);
    return {
      mismatch: score(0, 0, width, height),
      editors: Object.fromEntries((areas || []).map((r) => [r.type, score(r.x, r.y, r.width, r.height)])),
      sideBySide: await encode(both),
      diff: await encode(canvasOf(diff)),
    };
  }, { left: blenderPng.toString("base64"), right: bylonderPng.toString("base64"), areas });
  return { ...result, sideBySide: bytes(result.sideBySide), diff: bytes(result.diff) };
}

// Scores the regions of panes, each pane placed over its counterpart, so one that sits elsewhere in the window is
// compared with itself. panes: [{ blender: [x, y, w, h], bylonder: [x, y, w, h] or null, regions: [{ rect, at: where the
// region's top left is in Bylonder's window }] }], a region over the ones before it. Returns { regions: per pane and
// region { pixels, differ: the share of pixels that differ, real: without the edges, shade: the share in another shade,
// moved: [x, y] where the region matches much better one pixel further }, diff }.
export async function comparePanes(page, blenderPng, bylonderPng, panes) {
  const result = await inPage(page, async ({ left, right, panes }, { load, read, encode, apart, kind, gray, canvasOf, COLORS, DIFFERENT, SAME, SHADED, REAL }) => {
    const [pa, pb] = (await Promise.all([load(left), load(right)])).map(read), diff = gray(pa), BESIDE = [-1, 0, 1].flatMap((y) => [-1, 0, 1].map((x) => [x, y])).filter(([x, y]) => x || y);
    const regions = panes.map(({ blender: [ax, ay, aw, ah], bylonder, regions }) => {
      const owner = new Int16Array(aw * ah).fill(-1);
      const clip = ([x, y, w, h]) => [Math.max(0, x - ax), Math.max(0, y - ay), Math.min(aw, x + w - ax), Math.min(ah, y + h - ay)];
      regions.forEach(({ rect }, i) => { const [x0, y0, x1, y1] = clip(rect); for (let y = y0; y < y1; y++) owner.fill(i, y * aw + x0, Math.max(y * aw + x0, y * aw + x1)); });
      const scores = regions.map(() => ({ pixels: 0, differ: 0, real: 0, shade: 0, beside: BESIDE.map(() => 0) }));
      for (let i = 0; i < owner.length; i++) {
        if (owner[i] < 0) continue;
        const { rect, at } = regions[owner[i]], score = scores[owner[i]], x = ax + (i % aw), y = ay + Math.floor(i / aw);
        if (x >= pa.width || y >= pa.height) continue;
        const u = at && x - rect[0] + at[0], v = at && y - rect[1] + at[1];
        const inside = at && u >= bylonder[0] && v >= bylonder[1] && u < bylonder[0] + bylonder[2] && v < bylonder[1] + bylonder[3];
        const found = inside ? kind(pa, x, y, pb, u, v) : REAL;
        score.pixels++;
        if (inside && u && v && u < pb.width - 1 && v < pb.height - 1) BESIDE.forEach(([i, j], n) => { score.beside[n] += apart(pa, (y * pa.width + x) * 4, pb, ((v + j) * pb.width + u + i) * 4) > DIFFERENT; });
        if (found === SAME) continue;
        score.shade += found === SHADED;
        score.differ += found !== SHADED;
        score.real += found === REAL;
        diff.data.set(COLORS[found], (y * pa.width + x) * 4);
      }
      return scores.map(({ pixels, beside, ...counts }) => {
        const least = Math.min(...beside), moved = counts.differ > 0.01 * pixels && least < 0.75 * counts.differ && { moved: BESIDE[beside.indexOf(least)] };
        return { pixels, ...Object.fromEntries(Object.entries(counts).map(([name, n]) => [name, pixels ? n / pixels : 0])), ...moved };
      });
    });
    return { regions, diff: await encode(canvasOf(diff)) };
  }, { left: blenderPng.toString("base64"), right: bylonderPng.toString("base64"), panes });
  return { ...result, diff: bytes(result.diff) };
}

// One picture of rows of pictures and lines of text: rows: [{ height, items: [{ png, label }] } | { text: [lines] }].
// Returns JPEG bytes.
export async function contactSheet(page, width, rows) {
  const sheet = rows.map((row) => (row.text ? row : { ...row, items: row.items.map(({ png, label }) => ({ label, png: png?.toString("base64") })) }));
  return bytes(await inPage(page, async ({ width, rows }, { load, encode }) => {
    const LINE = 18, GAP = 8, heights = rows.map(({ height, text }) => (text ? text.length * LINE : height + LINE) + GAP);
    const canvas = new OffscreenCanvas(width, heights.reduce((a, b) => a + b, GAP)), ctx = canvas.getContext("2d");
    ctx.fillStyle = "#181818";
    ctx.fillRect(0, 0, width, canvas.height);
    ctx.font = "13px sans-serif";
    ctx.textBaseline = "top";
    ctx.imageSmoothingQuality = "high";
    let y = GAP;
    for (const [i, { height, text, items }] of rows.entries()) {
      ctx.fillStyle = "#ddd";
      (text ?? []).forEach((line, j) => ctx.fillText(line, GAP, y + j * LINE));
      let x = GAP;
      for (const { png, label } of items ?? []) {
        const image = png && (await load(png)), w = image ? (image.width * height) / image.height : height * 1.7;
        ctx.fillText(label, x, y, w);
        if (image) ctx.drawImage(image, x, y + LINE, w, height);
        x += w + GAP;
      }
      y += heights[i];
    }
    return encode(canvas, "image/jpeg");
  }, { width, rows: sheet }));
}
