import { composeVtuberFrame } from './vtuber-motion.mjs';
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
const layerInputs = [...document.querySelectorAll('input[name="layer-view"]')];
const layerLabels = {
  composite: '杏栗趴在窗沿，双手扶住窗沿',
  hair: '杏栗的头发图层',
  face: '杏栗的脸部和五官图层',
};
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
  const requestedView = new URLSearchParams(location.search).get('layer');
  let view = layerInputs.find(input => input.value === requestedView)?.value ?? 'composite';
  function selectView(input) {
    view = input.value;
    input.checked = true;
    stage.dataset.view = view;
    character.setAttribute('aria-label', layerLabels[view]);
  }
  selectView(layerInputs.find(input => input.value === view));
  for (const input of layerInputs) input.addEventListener('change', () => {
    selectView(input);
    schedule();
  });
  const touchZones = data.touchZones;
  buildZones(touchZones);
  const vtuber = get('vtuber');
  let vtuberRequested = new URLSearchParams(location.search).get('vtuber') === 'on';
  const motionSettings = matchMedia('(prefers-reduced-motion: reduce)');
  const touch = new CharacterTouchModel(touchZones, {
    touchReturnMs: data.interruptRules.touchReturnMs,
    reducedMotion: motionSettings.matches,
  });
  function applyMotionSetting() {
    vtuber.disabled = motionSettings.matches;
    vtuber.checked = vtuberRequested && !vtuber.disabled;
    stage.dataset.vtuber = vtuber.checked ? 'on' : 'off';
  }
  vtuber.addEventListener('change', () => {
    vtuberRequested = vtuber.checked;
    applyMotionSetting();
    if (mode !== 'paused') blendFromDisplay();
    else blend = undefined;
    schedule();
  });
  applyMotionSetting();
  motionSettings.addEventListener('change', (event) => {
    touch.reducedMotion = event.matches;
    applyMotionSetting();
    if (vtuber.checked && mode !== 'paused') blendFromDisplay();
    else blend = undefined;
    schedule();
  });
  let mode = 'manual',
    clip = 'full',
    position = 0,
    origin = 0,
    queued = 0,
    lastFrame,
    lastBonePose;
  function length() {
    return clip === 'full' ? durationMs * zones.length : durationMs;
  }
  let lastPoseKey, lastBonePoseKey, releaseZone;
  let manualOrigin = performance.now();
  let hiddenSince = document.hidden ? manualOrigin : undefined;
  let lastActorTime = 0, lastPaintAt = manualOrigin, blend;
  // Only UI transitions cross-fade. Paused timeline samples stay exactly reproducible.
  const blendMs = 84;
  function blendFromDisplay() {
    const from = lastFrame?.dynamics.performance;
    blend = !touch.reducedMotion && (vtuber.checked || from)
      ? {from, start:performance.now()} : undefined;
  }
  function schedule() {
    if (!document.hidden && !queued) queued = requestAnimationFrame(paint);
  }

  function paint(now) {
    queued = 0;
    let frame;
    if (mode === 'manual') {
      frame = touch.sample(now);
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
      frame = sampleClip(clip, position, touchZones, {reducedMotion:touch.reducedMotion});
    }
    lastActorTime = mode === 'manual' ? now-manualOrigin : position;
    frame = composeVtuberFrame(frame, lastActorTime, {
      enabled:vtuber.checked, reducedMotion:touch.reducedMotion,
    });
    if (mode !== 'paused') lastPaintAt = now;
    if (blend) {
      const t = Math.max(0, (lastPaintAt-blend.start)/blendMs);
      if (t >= 1) blend = undefined;
      else {
        const weight = t*t*(3-2*t);
        const mixed = {};
        for (const key of ['breath','hair','blink','gazeX','gazeY']) {
          const from = blend.from?.[key] ?? 0;
          const to = frame.dynamics.performance?.[key] ?? 0;
          mixed[key] = from+(to-from)*weight;
        }
        frame = {...frame, dynamics:{...frame.dynamics,performance:mixed}};
      }
    }
    const key = JSON.stringify([frame.offsets,frame.dynamics,view]);
    if (key !== lastPoseKey) {
      lastBonePose = renderer.draw(frame.offsets,frame.dynamics,view);
      lastPoseKey = key;
    }
    lastFrame = frame;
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
    if (mode === 'playing' || (mode === 'manual' && frame.transitioning)) schedule();
    else if (mode === 'manual' && (vtuber.checked || blend)) schedule();
  }
  // Mouse/touch input always owns the stage immediately. Transition from the
  // currently displayed skeleton if a pointer interrupts a playing/frozen clip.
  const stageModel = {
    down(id, x, y, _stageRect, now) {
      if (mode !== 'manual' && lastFrame) touch.adopt(lastFrame);
      const accepted = touch.down(id, x, y, art.getBoundingClientRect(), now);
      if (accepted && mode !== 'manual') {
        if (blend && mode === 'paused') blendFromDisplay();
        manualOrigin = now-lastActorTime;
        mode = 'manual';
        position = 0;
      }
      return accepted;
    },
    move: (id,x,y,at) => touch.move(id,x,y,at),
    up: (...args) => touch.up(...args),
    reset: () => {
      touch.reset();
    },
  };
  let unbind = bindWindowTouch(stage, stageModel, schedule);
  function clearManualInput() {
    if (touch.contact) {
      unbind();
      unbind = bindWindowTouch(stage, stageModel, schedule);
    }
    touch.reset();
  }
  function setClip(id) {
    blendFromDisplay();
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
      mode = 'paused';
    } else {
      if (mode === 'manual' || position >= length() || blend) blendFromDisplay();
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
    blend = undefined;
    position = Number(timeline.value);
    schedule();
  });
  reset.addEventListener('click', () => {
    clearManualInput();
    blendFromDisplay();
    manualOrigin=performance.now();
    mode = 'manual';
    position = 0;
    schedule();
  });
  for (const control of [boneSwitch, zoneSwitch]) control.addEventListener('change', schedule);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      hiddenSince=performance.now();
      cancelAnimationFrame(queued);
      queued=0;
    } else {
      if (hiddenSince!=null && mode === 'manual') {
        const now = performance.now();
        manualOrigin = now-lastActorTime;
        if (blend) blend.start += now-lastPaintAt;
      }
      hiddenSince=null;
      schedule();
    }
    // position is the last submitted preview frame. Time since that frame was never displayed.
    if (document.hidden && mode === 'playing') mode = 'paused';
  });
  paint(performance.now());
  for (const control of [play, reset, timeline, boneSwitch, zoneSwitch, ...buttons, ...layerInputs])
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
