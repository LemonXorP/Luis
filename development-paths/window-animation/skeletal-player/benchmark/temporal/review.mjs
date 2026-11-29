const byId = id => document.getElementById(id);
const selector = byId('cases');
const slider = byId('frame');
const heatmap = byId('heatmap');
const verdictLabels = { clear: '通过', alert: '检出异常', review: '待复核' };
const number = new Intl.NumberFormat('zh-CN', { maximumSignificantDigits: 4 });
let report, sample, frame;

function element(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}

function color(ratio) {
  if (!Number.isFinite(ratio)) return '#bdc2c9';
  if (ratio > 2) return '#963d29';
  if (ratio > 1) return '#bf5432';
  if (ratio >= 0.75) return '#509a87';
  if (ratio >= 0.40) return '#9cc5b5';
  return '#d9e6dd';
}

function display(value) {
  return Number.isFinite(value) ? number.format(value) : '不可测';
}

function ms(value) {
  return Number(value.toFixed(1)) + ' ms';
}

const preview = byId('triptych');
const previewStatus = byId('preview-status');
const atlasImages = new Map();
let manifestPromise;
let previewVersion = 0;

function scrubManifest() {
  if (!manifestPromise) {
    manifestPromise = fetch('./results/scrub/index.json').then(response => {
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return response.json();
    }).catch(error => { manifestPromise = undefined; throw error; });
  }
  return manifestPromise;
}

function loadPage(page) {
  if (!atlasImages.has(page.file)) {
    const image = new Image();
    image.src = './results/scrub/' + page.file + '?v=' + page.sha256.slice(0,12);
    const load = image.decode().then(() => image).catch(error => {
      atlasImages.delete(page.file);
      throw error;
    });
    atlasImages.set(page.file, load);
  }
  return atlasImages.get(page.file);
}

async function thumbnail(region, ref) {
  const page = region.pages[Math.floor(ref / region.capacity)];
  const cell = ref % region.capacity;
  const [width, height] = region.cellSize;
  return {image: await loadPage(page), x: (cell % page.columns) * width,
    y: Math.floor(cell / page.columns) * height};
}

async function drawPreview(selected, i) {
  const version = ++previewVersion;
  preview.dataset.frame = '';
  previewStatus.textContent = '载入当前帧…';
  previewStatus.hidden = false;
  byId('prev-caption').textContent = i ? '上一帧 · ' + ms(selected.times[i-1]) : '无上一帧';
  byId('curr-caption').textContent = '本帧 · ' + ms(selected.times[i]);
  byId('diff-caption').textContent = i ? '绝对差分 ×4' : '无帧差';
  try {
    const manifest = await scrubManifest();
    const take = manifest.cases[selected.id];
    if (manifest.version !== 1 || manifest.clip !== report.clip || manifest.fps !== report.fps ||
      !take || take.frames.length !== selected.times.length) throw new Error('预览数据不匹配');
    if (version !== previewVersion) return;
    const region = manifest.regions[take.region];
    const [w, h] = region.cellSize;
    const [current, previous] = await Promise.all([
      thumbnail(region, take.frames[i]), i ? thumbnail(region, take.frames[i-1]) : null
    ]);
    if (version !== previewVersion) return;
    if (preview.width !== 3*w || preview.height !== h) {
      preview.width = 3*w;
      preview.height = h;
    }
    const ctx = preview.getContext('2d', {willReadFrequently:true});
    ctx.fillStyle = '#e1e6df';
    ctx.fillRect(0, 0, 3*w, h);
    ctx.drawImage(current.image, current.x, current.y, w, h, w, 0, w, h);
    if (previous) {
      ctx.drawImage(previous.image, previous.x, previous.y, w, h, 0, 0, w, h);
      const last = ctx.getImageData(0, 0, w, h).data;
      const delta = ctx.getImageData(w, 0, w, h);
      // Uint8ClampedArray saturates the absolute RGB difference at 255.
      for (let n = 0; n < last.length; n += 4) {
        for (let ch = 0; ch < 3; ch++) delta.data[n+ch] = 4 * Math.abs(delta.data[n+ch] - last[n+ch]);
      }
      ctx.putImageData(delta, w*2, 0);
    }
    preview.dataset.frame = String(i);
    preview.dataset.case = selected.id;
    preview.setAttribute('aria-label', selected.label + '，' + ms(selected.times[i]) +
      (i ? ' 的上一帧、本帧和绝对差分四倍' : '，首帧，无上一帧差分'));
    previewStatus.hidden = true;
  } catch (error) {
    if (version === previewVersion) previewStatus.textContent = '预览载入失败（' + error.message + '）。可查看下方的固定示例原图。';
  }
}

function setFrame(index) {
  const length = sample.times.length;
  frame = Math.max(0, Math.min(length - 1, index));
  slider.value = frame;
  drawPreview(sample, frame);
  const timestamp = ms(sample.times[frame]);
  slider.setAttribute('aria-valuetext', '第 ' + (frame + 1) + ' 帧，' + timestamp);
  byId('readout').textContent = (frame + 1) + ' / ' + length + ' 帧 · ' + timestamp;
  heatmap.style.setProperty('--position', ((frame + 0.5) / length * 100) + '%');
  byId('prev').disabled = frame === 0;
  byId('next').disabled = frame === length - 1;

  let over = 0;
  let measured = 0;
  const rows = report.metrics.map((metric, m) => {
    const ratio = sample.ratios[m][frame];
    const row = element('tr');
    if (Number.isFinite(ratio)) {
      measured++;
      if (ratio > 1) { row.className = 'over'; over++; }
    }
    const name = element('th', '', metric.label);
    name.scope = 'row';
    name.append(element('span', 'unit', metric.unit));
    const factor = Number.isFinite(ratio) ? display(ratio) + '×' : '不可测';
    row.append(name, element('td', '', display(sample.values[m][frame])),
      element('td', '', display(sample.thresholds[m])), element('td', '', factor));
    return row;
  });
  byId('values').replaceChildren(...rows);
  const valid = sample.valid?.[frame] === 0 ? ' · 局部跟踪不足' : '';
  const missing = measured === rows.length ? '' : ' · ' + (rows.length - measured) + ' 项不可测';
  byId('count').textContent = over + ' / ' + measured + ' 个可测项超阈' + missing + valid;
}

function timeRow(label, interval = false) {
  const row = element('div', interval ? 'heat-row interval-row' : 'heat-row');
  const strip = element('div', 'strip');
  row.append(element('span', 'row-name', label), strip);
  heatmap.append(row);

  function pick(event) {
    const box = strip.getBoundingClientRect();
    setFrame(Math.floor((event.clientX - box.left) / box.width * sample.times.length));
  }
  strip.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    strip.setPointerCapture(event.pointerId);
    pick(event);
  });
  strip.addEventListener('pointermove', event => {
    if (strip.hasPointerCapture(event.pointerId)) pick(event);
  });
  return strip;
}

function drawMatrix() {
  heatmap.replaceChildren();
  for (const [i, metric] of report.metrics.entries()) {
    const cells = sample.ratios[i];
    const strip = timeRow(metric.label);
    const canvas = element('canvas');
    canvas.width = cells.length;
    canvas.height = 1;
    const ctx = canvas.getContext('2d');
    cells.forEach((ratio, col) => {
      ctx.fillStyle = color(ratio);
      ctx.fillRect(col, 0, 1, 1);
    });
    strip.append(canvas);
  }
  const intervalTitle = sample.kind === 'exposure' ? '亮度变化区间' : sample.kind === 'clean' ? '无故障注入' : '故障注入区间';
  const interval = timeRow(intervalTitle, true);
  if (sample.kind !== 'clean') {
    // The export rounds interval endpoints to 0.001 ms. Compare at the same precision.
    const marked = sample.times.map(t => Math.round(t * 1000)).map(t =>
      t >= Math.round(sample.startMs * 1000) && t < Math.round(sample.endMs * 1000));
    const first = marked.indexOf(true), last = marked.lastIndexOf(true);
    if (first >= 0) {
      const band = element('span', 'interval-band');
      band.style.left = (first / marked.length * 100) + '%';
      band.style.width = ((last - first + 1) / marked.length * 100) + '%';
      interval.append(band);
    }
  }
  const axis = element('div', 'time-axis');
  const duration = sample.times[sample.times.length - 1];
  [0, duration / 2, duration].forEach(t => axis.append(element('span', '', Number((t / 1000).toFixed(2)) + ' s')));
  heatmap.append(axis);
}

function nearestFocus() {
  let nearest = 0;
  for (const [i,t] of sample.times.entries()) {
    if (Math.abs(t - sample.focusMs) < Math.abs(sample.times[nearest] - sample.focusMs)) nearest = i;
  }
  return nearest;
}

function showCase(id) {
  sample = report.cases.find(c => c.id === id) || report.cases[0];
  selector.value = sample.id;
  byId('take').textContent = report.clip + ' · ' + report.fps + ' Hz';
  const verdict = byId('verdict');
  verdict.textContent = '片段判定 · ' + (verdictLabels[sample.verdict] || sample.verdict);
  verdict.className = sample.verdict;
  byId('image-link').href = sample.image;
  byId('image-link').textContent = '查看 ' + ms(sample.focusMs) + ' 原尺寸三联图 ↗';
  slider.max = sample.times.length - 1;
  drawMatrix();
  setFrame(nearestFocus());
}

selector.addEventListener('change', () => showCase(selector.value));
slider.addEventListener('input', () => setFrame(Number(slider.value)));
byId('prev').addEventListener('click', () => setFrame(frame - 1));
byId('next').addEventListener('click', () => setFrame(frame + 1));
byId('focus').addEventListener('click', () => setFrame(nearestFocus()));

try {
  const response = await fetch('./results/review.json');
  if (!response.ok) throw new Error('HTTP ' + response.status);
  report = await response.json();
  if (report.version !== 1 || !report.metrics?.length || !report.cases?.length) throw new Error('缺少逐帧样本');
  for (const sample of report.cases) selector.add(new Option(sample.label, sample.id));
  showCase(new URLSearchParams(location.search).get('case'));
  byId('status').hidden = true;
  byId('evidence').hidden = false;
} catch (error) {
  byId('status').textContent = '逐帧数据载入失败（' + error.message + '）。可从页底打开完整评测报告。';
}
