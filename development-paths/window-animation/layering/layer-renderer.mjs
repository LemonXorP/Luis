// Color PNGs have straight alpha. Canvas can composite each raster directly.
// Resampling a displaced edge needs interpolation in premultiplied-alpha space.
function raster(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function context(canvas) {
  return canvas.getContext('2d', {willReadFrequently: true});
}

function readPixels(image, width, height) {
  const canvas = raster(width, height);
  const ctx = context(canvas);
  ctx.drawImage(image, 0, 0);
  return ctx.getImageData(0, 0, width, height);
}

function scalarField(image, width, height) {
  const {data} = readPixels(image, width, height);
  const values = new Uint8Array(width * height);
  let left = width, right = -1, top = height, bottom = -1;
  for (let i = 0; i < values.length; i++) {
    values[i] = Math.round(data[i * 4] * data[i * 4 + 3] / 255);
    if (values[i] === 0) continue;
    const x = i % width, y = Math.floor(i / width);
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  return {image, values, left, right, top, bottom};
}

function samplePixel(source, width, height, x, y, target, offset) {
  x = Math.max(0, Math.min(width - 1, x));
  y = Math.max(0, Math.min(height - 1, y));
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const x1 = Math.min(x0 + 1, width - 1), y1 = Math.min(y0 + 1, height - 1);
  const fx = x - x0, fy = y - y0;
  const a = 4 * (y0 * width + x0), b = 4 * (y0 * width + x1);
  const c = 4 * (y1 * width + x0), d = 4 * (y1 * width + x1);
  const aa = source[a + 3] * (1 - fx) * (1 - fy);
  const ab = source[b + 3] * fx * (1 - fy);
  const ac = source[c + 3] * (1 - fx) * fy;
  const ad = source[d + 3] * fx * fy;
  const alpha = aa + ab + ac + ad;
  target[offset + 3] = alpha;
  for (let k = 0; k < 3; k++) {
    target[offset + k] = alpha === 0 ? 0 :
      (source[a + k] * aa + source[b + k] * ab + source[c + k] * ac + source[d + k] * ad) / alpha;
  }
}

function fullRaster(image, width, height) {
  return {image, pixels: null, width, height};
}

function pixelsOf(raster) {
  raster.pixels ??= readPixels(raster.image, raster.width, raster.height);
  return raster.pixels;
}

// Keep the supplement under a moving layer in the same coordinate system as the layer.
function maskedRaster(layer, masks, keep) {
  const {width, height} = layer;
  const data = new ImageData(new Uint8ClampedArray(pixelsOf(layer).data), width, height);
  for (let i = 0; i < width * height; i++) {
    let mask = 0;
    for (const field of masks) mask = Math.max(mask, field.values[i]);
    data.data[i * 4 + 3] *= keep ? mask / 255 : 1 - mask / 255;
  }
  const image = raster(width, height);
  context(image).putImageData(data, 0, 0);
  return {image, pixels: data, width, height};
}

function displaced(layer, field, dx, dy, workspace) {
  if ((!dx && !dy) || field.right < field.left) return layer.image;
  const {width, height} = layer;
  const source = pixelsOf(layer).data;
  const {canvas, ctx} = workspace;
  // A different source may be selected when the inspector removes a fill.
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(layer.image, 0, 0);
  const patchWidth = field.right - field.left + 1, patchHeight = field.bottom - field.top + 1;
  workspace.patch ??= ctx.createImageData(patchWidth, patchHeight);
  const patch = workspace.patch;
  for (let row = 0; row < patchHeight; row++) {
    const y = field.top + row;
    for (let col = 0; col < patchWidth; col++) {
      const x = field.left + col, index = y * width + x;
      const f = field.values[index] / 255;
      samplePixel(source, width, height, x - dx * f, y - dy * f, patch.data, 4 * (row * patchWidth + col));
    }
  }
  ctx.putImageData(patch, field.left, field.top);
  return canvas;
}

const requiredZones = ['head', 'left', 'right'];

export function neutralOffsets() {
  return {head: [0, 0], left: [0, 0], right: [0, 0]};
}

// Offsets are in design pixels. Each directional pose is a pressed pose plus
// the maximum tangential excursion from the touch interaction specification.
export function extremeOffsets(zone, direction) {
  const offsets = neutralOffsets();
  if (!requiredZones.includes(zone)) throw Error('未知部位');
  const head = zone === 'head';
  const [pushX, pushY] = head ? [0, 9] : [zone === 'left' ? 10 : -10, 1.8];
  const delta = {press: [0, 0], left: [head ? -23 : -16, 0], right: [head ? 23 : 16, 0],
    up: [0, head ? -15 : -10], down: [0, head ? 15 : 10]}[direction];
  if (!delta) throw Error('未知方向');
  offsets[zone] = [pushX + delta[0], pushY + delta[1]];
  return offsets;
}

export async function loadLayerRig(manifestURL) {
  const url = new URL(manifestURL, location.href);
  const response = await fetch(url);
  if (!response.ok) throw Error('分层清单读取失败 · HTTP ' + response.status);
  const manifest = await response.json();
  if (manifest.schema !== 'luis.window-layers.v1') throw Error('分层清单版本不支持');
  const {width, height} = manifest.canvas;
  const downloads = new Map();
  function asset(relative) {
    if (!downloads.has(relative)) {
      const promise = (async () => {
        const image = new Image();
        image.src = new URL(relative, url).href;
        await image.decode();
        if (image.naturalWidth !== width || image.naturalHeight !== height) throw Error('画布尺寸不一致 · ' + relative);
        return image;
      })();
      downloads.set(relative, promise);
    }
    return downloads.get(relative);
  }
  const zones = Object.keys(manifest.weights);
  for (const layer of manifest.layers) {
    if (layer.driver && (!requiredZones.includes(layer.driver) || !zones.includes(layer.driver))) {
      throw Error('图层驱动未绑定到权重 · ' + layer.id);
    }
  }
  const [layers, weights, fills] = await Promise.all([
    Promise.all(manifest.layers.map(async info => ({
      ...info, ...fullRaster(await asset(info.file), width, height),
    }))),
    Promise.all(zones.map(async zone => [zone, scalarField(await asset(manifest.weights[zone]), width, height)])),
    Promise.all(manifest.fills.map(async fill => [fill.layer, {
      ...scalarField(await asset(fill.mask), width, height), occluder:fill.occluder, filename:fill.mask,
    }])),
  ]);
  const fillById = new Map();
  for (const [id, field] of fills) {
    if (!fillById.has(id)) fillById.set(id, []);
    fillById.get(id).push(field);
  }
  return {manifest, width, height, layers, weights: new Map(weights), fillById};
}

export function createLayerRenderer(canvas, rig) {
  const {width, height, layers, weights, fillById} = rig;
  canvas.width = width;
  canvas.height = height;
  const ctx = context(canvas);
  const work = new Map(), cut = new Map(), supplements = new Map(), alphas = new Map();
  function renderPart(layer, offsets, disabled) {
    let src = layer;
    if (disabled && fillById.has(layer.id)) {
      if (!cut.has(layer.id)) cut.set(layer.id, maskedRaster(layer, fillById.get(layer.id), false));
      src = cut.get(layer.id);
    }
    const zone = layer.driver;
    const [dx, dy] = offsets[zone] ?? [0, 0];
    if (!zone || (!dx && !dy)) return src.image;
    if (!work.has(layer.id)) {
      const target = raster(width, height);
      work.set(layer.id, {canvas: target, ctx: context(target)});
    }
    return displaced(src, weights.get(zone), dx, dy, work.get(layer.id));
  }
  function alphaImage(layer) {
    if (!alphas.has(layer.id)) {
      const image = raster(width, height);
      const a = context(image);
      a.drawImage(layer.image, 0, 0);
      a.globalCompositeOperation = 'source-in';
      a.fillStyle = '#fff';
      a.fillRect(0, 0, width, height);
      alphas.set(layer.id, image);
    }
    return alphas.get(layer.id);
  }
  return function render({offsets = {}, hiddenLayers = [], disabledFills = [], view = 'composite', selected, fillMask} = {}) {
    ctx.clearRect(0, 0, width, height);
    if (view === 'composite') {
      for (const layer of layers) {
        if (!hiddenLayers.includes(layer.id)) {
          ctx.drawImage(renderPart(layer, offsets, disabledFills.includes(layer.id)), 0, 0);
        }
      }
      return;
    }
    if (view === 'weight') {
      if (weights.has(selected)) ctx.drawImage(weights.get(selected).image, 0, 0);
      return;
    }
    const layer = layers.find(item => item.id === selected);
    if (!layer) return;
    if (view === 'layer') ctx.drawImage(renderPart(layer, offsets, disabledFills.includes(selected)), 0, 0);
    else if (view === 'alpha') ctx.drawImage(alphaImage(layer), 0, 0);
    else if (view === 'fill' && fillById.has(selected)) {
      const fields = fillById.get(selected).filter(f => !fillMask || f.filename === fillMask);
      if (!fields.length) return;
      const key = selected + ':' + (fillMask ?? '');
      if (!supplements.has(key)) supplements.set(key, maskedRaster(layer, fields, true));
      ctx.drawImage(supplements.get(key).image, 0, 0);
    } else if (view === 'fill-mask' && fillById.has(selected)) {
      const fields = fillById.get(selected).filter(f => !fillMask || f.filename === fillMask);
      for (const f of fields) {
        ctx.globalCompositeOperation = 'lighten';
        ctx.drawImage(f.image, 0, 0);
      }
      ctx.globalCompositeOperation = 'source-over';
    }
  };
}
