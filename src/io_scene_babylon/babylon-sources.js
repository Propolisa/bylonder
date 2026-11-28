// The sources of @babylonjs/core's modules a bundled package is made from (bundle.js): one archive the app serves from its
// own origin (vite.config.js babylonSources), fetched on the first bundled export and kept in the browser's Cache Storage,
// so later exports bundle offline. Babylon's licence text is in it as license.md.

/** The archive's file name, beside the app's pages. */
export const babylonArchive = (version) => `babylon-core-${version}.zip`;

async function archive(url) {
  const cache = await globalThis.caches?.open('bylonder-export').catch(() => null);
  const cached = await cache?.match(url);
  if (cached) return cached;
  const response = await fetch(url);
  if (!response.ok) throw Error(`Babylon's sources for the bundle: ${url} answered ${response.status}`);
  await cache?.put(url, response.clone()).catch(() => {});
  return response;
}

// Each archive's files, unzipped once a session, by URL.
const unzipped = new Map();
const archiveFiles = (version, base) => {
  const url = new URL(babylonArchive(version), base).href;
  return unzipped.get(url) ?? unzipped.set(url, (async () => {
    const { unzipSync } = await import('fflate');
    return unzipSync(new Uint8Array(await (await archive(url)).arrayBuffer()));
  })().catch((error) => { unzipped.delete(url); throw error; })).get(url);
};

/** The text of @babylonjs/core `version`'s file at a path (`Engines/engine.js`), as the app serves it. */
export async function babylonSources(version, base = document.baseURI) {
  const files = await archiveFiles(version, base);
  const { strFromU8 } = await import('fflate');
  return (path) => {
    if (!files[path]) throw Error(`@babylonjs/core ${version} has no ${path}`);
    return strFromU8(files[path]);
  };
}

let published = null;
/**
 * @babylonjs/core `version`'s modules where a page's import map can point `@babylonjs/core/` (the Export editor's
 * Package page, which then loads only the modules its scene imports): `publish(files)` puts them there, once a session,
 * and gives their base URL.
 */
export const publishedBabylon = (version, publish, base = document.baseURI) => (published ??= archiveFiles(version, base).then(publish)
  .catch((error) => { published = null; throw error; }));
