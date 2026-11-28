// Converts raw PBR texture sets to 1024 px WebP (diffuse sRGB, normal/rough/ao linear).
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const src = 'raw-assets/tex';
const out = 'public/assets/tex';
fs.mkdirSync(out, { recursive: true });
for (const id of fs.readdirSync(src)) {
  for (const f of fs.readdirSync(path.join(src, id))) {
    const name = `${id}_${path.basename(f, '.jpg')}.webp`;
    await sharp(path.join(src, id, f)).resize(1024, 1024, { fit: 'inside' }).webp({ quality: 86 }).toFile(path.join(out, name));
  }
  console.log('tex', id);
}
