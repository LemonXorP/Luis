// Register the generated expression cel to the master, then isolate the two controls.
// Run with Node and pngjs. Coordinates refer to this version of the 1161 × 1355 master.
const fs = require('node:fs');
const path = require('node:path');
const { PNG } = require('pngjs');

const assets = path.resolve(__dirname, '../player/assets');
const read = file => PNG.sync.read(fs.readFileSync(file));
const front = read(path.join(assets, 'front.png'));
const expression = read(path.join(__dirname, 'expression.png'));
if (front.width !== 1161 || front.height !== 1355 || expression.width !== 1160 || expression.height !== 1355) {
  throw Error('Source dimensions changed. Register the face again.');
}

// Measure translation on unedited hairline, cheek contour and jaw around the face.
const anchors = [[390, 414, 760, 477], [366, 602, 463, 650], [700, 602, 792, 650], [482, 648, 672, 680]];
function registrationError(dx, dy) {
  let difference = 0;
  for (const [left, top, right, bottom] of anchors) {
    for (let y = top; y < bottom; y += 2) {
      for (let x = left; x < right; x += 2) {
        const a = 4 * (y * front.width + x);
        const b = 4 * ((y + dy) * expression.width + x + dx);
        for (let channel = 0; channel < 3; channel++) {
          difference += Math.abs(front.data[a + channel] - expression.data[b + channel]);
        }
      }
    }
  }
  return difference;
}
let best = { error: Infinity };
for (let dy = -4; dy <= 4; dy++) {
  for (let dx = -4; dx <= 4; dx++) {
    const error = registrationError(dx, dy);
    if (error < best.error) best = { error, dx, dy };
  }
}

const featureBoxes = {
  blink: [[381, 471, 559, 614], [611, 471, 782, 614]],
  mouth: [[550, 596, 612, 649]]
};
for (const [name, boxes] of Object.entries(featureBoxes)) {
  const patch = new PNG({ width: front.width, height: front.height });
  for (const [left, top, right, bottom] of boxes) {
    for (let y = top; y < bottom; y++) {
      for (let x = left; x < right; x++) {
        const edge = Math.min(x - left, right - x - 1, y - top, bottom - y - 1);
        const mix = Math.min(1, edge / 9);
        if (!mix) continue;
        const src = 4 * ((y + best.dy) * expression.width + x + best.dx);
        const dst = 4 * (y * front.width + x);
        expression.data.copy(patch.data, dst, src, src + 3);
        patch.data[dst + 3] = Math.round(expression.data[src + 3] * mix * mix * (3 - 2 * mix));
      }
    }
  }
  fs.writeFileSync(path.join(assets, name + '.png'), PNG.sync.write(patch));
}
console.log('Expression source offset in pixels', best.dx, best.dy);
