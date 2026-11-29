import { bindWindowTouch } from '../touch.mjs';
import { CharacterTouchModel, directAreas, durationMs, sampleClip, zones } from './gesture.mjs';

const get = (id) => document.getElementById(id);
const stage = get('stage'),
  character = get('character'),
  art = get('art'),
  status = get('status');
const time = get('time'),
  timeline = get('timeline'),
  play = get('play'),
  reset = get('reset');
const boneSwitch = get('bones'),
  zoneSwitch = get('zones'),
  boneLayer = get('bone-shapes'),
  zoneLayer = get('zone-shapes');
const buttons = [...document.querySelectorAll('button[data-clip]')];
const names = { full: '完整动作', head: '摸摸头', left: '揉左脸', right: '揉右脸' };
const short = { head: '头顶', left: '左颊', right: '右颊' };
const svgNS = 'http://www.w3.org/2000/svg';
function shape(name, attrs, parent) {
  const element = document.createElementNS(svgNS, name);
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, String(value));
  parent.append(element);
  return element;
}

function buildZones(items) {
  for (const {
    id,
    rect: [l, t, r, b],
  } of items) {
    shape(
      'rect',
      { class: 'area', x: l * 570, y: t * 475, width: (r - l) * 570, height: (b - t) * 475 },
      zoneLayer,
    );
    const ellipse = directAreas[id];
    shape('ellipse', { class: 'direct', ...ellipse }, zoneLayer);
    shape('text', { x: ellipse.cx, y: ellipse.cy + 4 }, zoneLayer).textContent = short[id];
  }
}

const links = new Map(),
  joints = new Map();
function drawBones(bones) {
  const byId = new Map(bones.map((b) => [b.id, b]));
  for (const b of bones) {
    const [x, y] = b.point,
      parent = byId.get(b.parent);
    const state = b.locked ? ' locked' : '';
    if (parent) {
      const [px, py] = parent.point;
      const dx = x - px,
        dy = y - py,
        len = Math.hypot(dx, dy) || 1;
      const radius = b.locked ? 1.9 : 3.5;
      const ax = px + dx * 0.19,
        ay = py + dy * 0.19;
      const nx = (-dy / len) * radius,
        ny = (dx / len) * radius;
      let link = links.get(b.id);
      if (!link) {
        link = shape('polygon', { class: 'bone' + state }, boneLayer);
        boneLayer.prepend(link);
        links.set(b.id, link);
      }
      link.setAttribute(
        'points',
        [
          [px, py],
          [ax + nx, ay + ny],
          [x, y],
          [ax - nx, ay - ny],
        ]
          .map((p) => p.join(','))
          .join(' '),
      );
    }
    let joint = joints.get(b.id);
    if (!joint) {
      joint = shape('circle', { class: 'joint' + state, r: b.locked ? 2.6 : 3.4 }, boneLayer);
      shape('title', {}, joint).textContent = b.id;
      joints.set(b.id, joint);
    }
    joint.setAttribute('cx', x);
    joint.setAttribute('cy', y);
  }
}

async function boot() {
  const url = new URL('../examples/apricot/character.json', import.meta.url);
  const [data, rendererModule] = await Promise.all([
    fetch(url).then((r) => {
      if (!r.ok) throw Error('无法读取角色清单 (' + r.status + ')');
      return r.json();
    }),
    import('./renderer.mjs'),
  ]);
  const renderer = await rendererModule.createSkeletalRenderer(character);
  const touchZones = data.touchZones;
  buildZones(touchZones);
  const motionSettings = matchMedia('(prefers-reduced-motion: reduce)');
  const touch = new CharacterTouchModel(touchZones, {
    touchReturnMs: data.interruptRules.touchReturnMs,
    reducedMotion: motionSettings.matches,
  });
  motionSettings.addEventListener('change', (event) => {
    touch.reducedMotion = event.matches;
    schedule();
  });
  let mode = 'manual',
    clip = 'full',
    position = 0,
    origin = 0,
    queued = 0,
    lastOffsets = null,
    handoff = null,
    lastBonePose;
  function length() {
    return clip === 'full' ? durationMs * zones.length : durationMs;
  }
  function poseKey(offsets) {
    return zones.map((z) => offsets[z].x + ',' + offsets[z].y).join('|');
  }
  let lastPoseKey, lastBonePoseKey, releaseZone;
  function schedule() {
    if (!queued) queued = requestAnimationFrame(paint);
  }

  function paint(now) {
    queued = 0;
    let frame;
    if (mode === 'manual') {
      frame = touch.sample(now);
      if (handoff) {
        const progress = Math.min(1, Math.max(0, (now - handoff.start) / 90));
        if (progress >= 1 || touch.reducedMotion) handoff = null;
        else {
          const f = progress * progress * (3 - 2 * progress);
          frame.offsets = Object.fromEntries(
            zones.map((z) => [
              z,
              Object.fromEntries(
                ['x', 'y'].map((axis) => [
                  axis,
                  handoff.from[z][axis] + (frame.offsets[z][axis] - handoff.from[z][axis]) * f,
                ]),
              ),
            ]),
          );
        }
      }
      if (frame.contact?.zone) {
        const rect = art.getBoundingClientRect();
        frame.pointer = [
          ((frame.contact.x - rect.left) * 570) / rect.width,
          ((frame.contact.y - rect.top) * 475) / rect.height,
        ];
      }
    } else {
      if (mode === 'playing') {
        position = Math.min(length(), Math.max(0, now - origin));
        if (position >= length()) mode = 'paused';
      }
      frame = sampleClip(clip, position, touchZones);
    }
    const key = poseKey(frame.offsets);
    if (key !== lastPoseKey) {
      lastBonePose = renderer.draw(frame.offsets);
      lastPoseKey = key;
    }
    lastOffsets = frame.offsets;
    if (boneSwitch.checked && lastBonePoseKey !== key) {
      drawBones(lastBonePose.bones);
      lastBonePoseKey = key;
    }
    boneLayer.toggleAttribute('hidden', !boneSwitch.checked);
    zoneLayer.toggleAttribute('hidden', !zoneSwitch.checked);
    get('bone-key').hidden = !boneSwitch.checked;
    const pointer = get('pointer'),
      hasPointer = Boolean(frame.pointer);
    pointer.toggleAttribute('hidden', !hasPointer);
    if (hasPointer) pointer.setAttribute('transform', 'translate(' + frame.pointer.join(' ') + ')');
    if (frame.zone) releaseZone = frame.zone;
    const zone = frame.zone || (frame.phase === 'release' ? frame.clipZone || releaseZone : null);
    Object.assign(stage.dataset, { mode, phase: frame.phase, zone: zone || '' });
    const label =
      frame.phase === 'press'
        ? '按住' + short[zone]
        : frame.phase === 'drag'
          ? names[zone]
          : frame.phase === 'release'
            ? '回位中'
            : frame.phase === 'outside'
              ? '触区外'
              : '静息';
    const message = mode === 'paused' && position < length() ? '已暂停 · ' + label : label;
    if (status.value !== message) status.value = message;
    play.dataset.playing = mode === 'playing';
    play.setAttribute('aria-label', mode === 'playing' ? '暂停' : '播放');
    play.title = play.getAttribute('aria-label');
    timeline.value = String(Math.round(position));
    timeline.style.setProperty('--played', (100 * position) / length() + '%');
    timeline.setAttribute('aria-valuetext', (position / 1000).toFixed(2) + ' 秒');
    time.value = (position / 1000).toFixed(2);
    if (mode === 'playing' || (mode === 'manual' && (frame.transitioning || handoff))) schedule();
  }
  // Mouse/touch input always owns the stage immediately. Transition from the
  // currently displayed skeleton if a pointer interrupts a playing/frozen clip.
  const stageModel = {
    down(id, x, y, _stageRect, now) {
      const accepted = touch.down(id, x, y, art.getBoundingClientRect(), now);
      if (accepted && mode !== 'manual') {
        if (
          !touch.reducedMotion &&
          lastOffsets &&
          zones.some((z) => lastOffsets[z].x || lastOffsets[z].y)
        ) {
          handoff = { start: now, from: lastOffsets };
        }
        mode = 'manual';
        position = 0;
      }
      return accepted;
    },
    move: (...args) => touch.move(...args),
    up: (...args) => touch.up(...args),
    reset: () => {
      touch.reset();
      handoff = null;
    },
  };
  let unbind = bindWindowTouch(stage, stageModel, schedule);
  function clearManualInput() {
    if (touch.contact) {
      unbind();
      unbind = bindWindowTouch(stage, stageModel, schedule);
    }
    touch.reset();
    handoff = null;
  }
  function setClip(id) {
    clip = id;
    position = 0;
    clearManualInput();
    for (const b of buttons) b.setAttribute('aria-pressed', String(b.dataset.clip === clip));
    get('clip-label').textContent = names[clip];
    get('duration').textContent = (length() / 1000).toFixed(2);
    timeline.max = String(length());
    mode = 'playing';
    origin = performance.now();
    schedule();
  }
  for (const b of buttons) b.addEventListener('click', () => setClip(b.dataset.clip));
  play.addEventListener('click', () => {
    if (mode === 'playing') {
      position = Math.min(length(), performance.now() - origin);
      mode = 'paused';
    } else {
      if (position >= length() || mode === 'manual') position = 0;
      clearManualInput();
      mode = 'playing';
      origin = performance.now() - position;
    }
    schedule();
  });
  timeline.addEventListener('input', () => {
    clearManualInput();
    mode = 'paused';
    position = Number(timeline.value);
    schedule();
  });
  reset.addEventListener('click', () => {
    clearManualInput();
    mode = 'manual';
    position = 0;
    schedule();
  });
  for (const control of [boneSwitch, zoneSwitch]) control.addEventListener('change', schedule);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && mode === 'playing') {
      position = Math.min(length(), performance.now() - origin);
      mode = 'paused';
      schedule();
    }
  });
  paint(performance.now());
  for (const control of [play, reset, timeline, boneSwitch, zoneSwitch, ...buttons])
    control.disabled = false;
  get('loading').hidden = true;
  stage.dataset.ready = 'true';
}

boot().catch((error) => {
  console.error(error);
  stage.dataset.ready = 'error';
  status.value = '加载失败';
  const loading = get('loading');
  loading.replaceChildren(document.createTextNode('骨骼或图层未能载入。' + (error.message || '')));
  const retry = document.createElement('a');
  retry.href = location.href;
  retry.textContent = '重新加载';
  loading.append(retry);
});
