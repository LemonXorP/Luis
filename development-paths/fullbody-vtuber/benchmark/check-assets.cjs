// Verify the actual runtime textures and local isolation, in the master coordinate system.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { PNG } = require('pngjs');

const folder = path.resolve(__dirname, '../player/assets');
const files = Object.fromEntries(['front', 'blink', 'mouth'].map(name => {
  const bytes = fs.readFileSync(path.join(folder, name + '.png'));
  const png = PNG.sync.read(bytes);
  return [name, { png, sha256: crypto.createHash('sha256').update(bytes).digest('hex') }];
}));
const master = files.front.png;
const { width, height } = master;
const metrics = {};
const eyeBoxes = [[381, 471, 559, 614], [611, 471, 782, 614]];
const mouthBox = [550, 596, 612, 649];
const inBox = (x, y, [l, t, r, b]) => x >= l && x < r && y >= t && y < b;
for (const [name, { png, sha256 }] of Object.entries(files)) {
  assert.equal(png.width, width);
  assert.equal(png.height, height);
  let outside = 0;
  let nonzero = 0;
  const bounds = [width, height, -1, -1];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!png.data[4 * (y * width + x) + 3]) continue;
      nonzero++;
      bounds[0] = Math.min(bounds[0], x);
      bounds[1] = Math.min(bounds[1], y);
      bounds[2] = Math.max(bounds[2], x);
      bounds[3] = Math.max(bounds[3], y);
      if (name === 'blink' && !eyeBoxes.some(box => inBox(x, y, box))) outside++;
      if (name === 'mouth' && !inBox(x, y, mouthBox)) outside++;
    }
  }
  assert(nonzero > 0);
  assert.equal(outside, 0);
  metrics[name] = { width, height, sha256, nontransparentPixels: nonzero, inclusiveBounds: bounds };
  if (name !== 'front') metrics[name].nontransparentOutsideFeature = outside;
}
// Use high saturation within each open iris; the closed-eye art should have skin and lashes here.
const irisBoxes = [[452, 519, 518, 593], [646, 519, 710, 593]];
const bluePixels = (image, [l, t, r, b]) => {
  let count = 0;
  for (let y = t; y < b; y++) {
    for (let x = l; x < r; x++) {
      const i = 4 * (y * width + x);
      if (image.data[i + 3] >= 245 && image.data[i + 2] - image.data[i] > 60) count++;
    }
  }
  return count;
};
const irises = irisBoxes.map(box => ({
  open: bluePixels(master, box), closed: bluePixels(files.blink.png, box)
}));
assert(irises.every(eye => eye.open > 1000 && eye.closed === 0));
let openMouthInterior = 0;
for (let y = 608; y <= 640; y++) {
  for (let x = 566; x <= 594; x++) {
    const i = 4 * (y * width + x);
    if (files.mouth.png.data[i + 3] >= 245 &&
        master.data[i + 1] - files.mouth.png.data[i + 1] > 50) openMouthInterior++;
  }
}
assert(openMouthInterior > 150);
console.log(JSON.stringify({ textures: metrics, blueIrisPixels: irises, openMouthInterior }, null, 2));
