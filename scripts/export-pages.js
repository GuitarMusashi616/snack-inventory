// Export the running local inventory for publication as a static GitHub Pages site.
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const target = process.argv[2];
if (!target) {
  console.error('Usage: node scripts/export-pages.js <new output directory>');
  process.exit(1);
}

const output = resolve(target);
const assets = new URL('../public/', import.meta.url);
const origin = `http://127.0.0.1:${process.env.PORT || 4748}`;

async function readApi(path) {
  const response = await fetch(origin + path, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return response.json();
}

try {
  const [{ today, meals, onTheWay, spares, recipes }, palette, html] = await Promise.all([
    readApi('/api/state'),
    readApi('/api/palette'),
    readFile(new URL('index.html', assets), 'utf8'),
  ]);
  if (!Array.isArray(recipes) || !Array.isArray(meals) || !Array.isArray(onTheWay?.items) || !today) {
    throw new Error('The local server did not return a Snack Inventory state.');
  }

  await mkdir(output);
  await cp(assets, output, { recursive: true });
  const state = { today, meals, onTheWay, spares, recipes, history: [], canUndo: null, canRedo: null };
  await Promise.all([
    writeFile(join(output, 'index.html'), html.replace('<html lang="en">', '<html lang="en" data-read-only>')),
    writeFile(join(output, 'inventory.json'), JSON.stringify({ state, palette }) + '\n'),
    writeFile(join(output, '.nojekyll'), ''),
  ]);
  console.log(`Exported the ${today} inventory snapshot to ${output}`);
} catch (error) {
  console.error(`Could not export the inventory snapshot. ${error.message}`);
  process.exitCode = 1;
}
