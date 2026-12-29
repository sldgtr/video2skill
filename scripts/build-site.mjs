import { cp, copyFile, mkdir } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const site = new URL('_site/', root);
await cp(new URL('web/', root), site, { recursive: true });
await mkdir(new URL('src/', site), { recursive: true });
for (const file of ['browser', 'captions', 'recipe', 'extractor', 'brief', 'article', 'segments', 'visual-evidence', 'destination']) {
  const path = 'src/' + file + '.mjs';
  await copyFile(new URL(path, root), new URL(path, site));
}
