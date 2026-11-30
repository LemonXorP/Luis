import { hitZone, WindowTouchModel } from '../touch.mjs';
import { ContactResponse } from './motion-response.mjs';

export const zones = ['head', 'left', 'right'];
export const durationMs = 2400;
export const directAreas = {
  head: { cx: 274, cy: 145, rx: 109, ry: 70 },
  left: { cx: 221, cy: 326, rx: 34, ry: 22 },
  right: { cx: 357, cy: 326, rx: 34, ry: 22 },
};

export function zoneAt(touchZones, u, v) {
  const edge = hitZone(touchZones, u, v);
  if (edge) return edge;
  return (
    zones.find((id) => {
      const { cx, cy, rx, ry } = directAreas[id];
      return ((570 * u - cx) / rx) ** 2 + ((475 * v - cy) / ry) ** 2 <= 1;
    }) ?? null
  );
}

// A deliberate slow stroke after a settled press can travel several design
// pixels before the normal edge-gesture threshold. Require fresh directional
// evidence; repeated coordinates, a resting finger and reversals cannot arm it.
function heldStrokeThreshold(contact, x, y, now) {
  if (!contact?.zone || now - contact.pressedAt < 180 || (contact.dragging && !contact.slowStroke)) {
    return contact?.threshold;
  }
  const dx = x - contact.x, dy = y - contact.y;
  const distance = Math.hypot(x - contact.originX, y - contact.originY);
  if (!contact.slowStroke && (dx || dy)) {
    let run = contact.motionEvidence;
    const length = Math.hypot(dx, dy);
    if (!run || now-run.lastAt > 100 || dx*run.ux + dy*run.uy < .6*length) {
      run = {x:contact.x, y:contact.y, since:now, lastAt:now, ux:dx/length, uy:dy/length};
      contact.motionEvidence = run;
    } else {
      run.lastAt = now;
      if (now-run.since >= 24 && distance >= 2.5 && Math.hypot(x-run.x,y-run.y) >= 2.5) {
        contact.slowStroke = true;
      }
    }
  }
  if (!contact.slowStroke) return contact.threshold;

  // Effective travel has a continuous slope. At 3*(normalThreshold-2)
  // beyond the 2px dead zone, it rejoins the normal large-stroke response.
  const travel = Math.max(0, distance-2);
  const u = travel / (3*(contact.threshold-2));
  return u >= 1 ? contact.threshold : Math.max(2, distance-travel*(.5+u*u/6));
}

// The shared window controller owns hit testing, pointer capture and drag limits.
// Its instantaneous target feeds a separate time-domain character response.
export class CharacterTouchModel {
  constructor(zones, {touchReturnMs = 180, reducedMotion = false} = {}) {
    this.input = new WindowTouchModel(zones, {touchReturnMs, reducedMotion:true});
    this.zones = this.input.zones;
    this.touchReturnMs = touchReturnMs;
    this.reduce = reducedMotion;
    this.reset();
  }

  get contact() { return this.input.contact; }
  get reducedMotion() { return this.reduce; }
  set reducedMotion(value) {
    this.reduce = value;
    if (value) this.update(this.lastEvent, true);
  }

  reset() {
    this.input.reset();
    this.response = new ContactResponse();
    this.lastEvent = 0;
  }

  adopt(frame) {
    this.response.adopt(frame);
  }

  update(now, restart, releaseMs) {
    this.lastEvent = Math.max(now, this.lastEvent);
    const raw = this.input.sample(this.lastEvent);
    this.response.command(raw.offsets, raw.zone, this.lastEvent, restart, releaseMs, this.reduce);
  }

  down(id, x, y, rect, now) {
    if (this.contact || rect.width <= 0 || rect.height <= 0) return false;
    const u = (x - rect.left) / rect.width, v = (y - rect.top) / rect.height;
    const zone = zoneAt(this.zones, u, v);
    let inputRect = rect;
    if (zone && !hitZone(this.zones, u, v)) {
      const [l, t, r, b] = this.zones.find(item => item.id === zone).rect;
      // DOMRect dimensions are inherited accessors, so object spread would drop them.
      inputRect = {
        left: x - (l + r) * rect.width / 2,
        top: y - (t + b) * rect.height / 2,
        width: rect.width,
        height: rect.height,
      };
    }
    if (!this.input.down(id,x,y,inputRect,now)) return false;
    Object.assign(this.contact,{u,v,pressedAt:now});
    this.update(now,true);
    return true;
  }

  move(id, x, y, now = performance.now()) {
    if (!this.contact || this.contact.id !== id) return false;
    const threshold = heldStrokeThreshold(this.contact,x,y,now);
    this.input.moveWithThreshold(id,x,y,threshold);
    this.update(now,false);
    return true;
  }

  up(id, now) {
    if (!this.input.up(id,now)) return false;
    this.update(now,true,this.touchReturnMs);
    return true;
  }

  sample(time) {
    const now = Math.max(time, this.lastEvent);
    const raw = this.input.sample(now);
    const frame = this.response.read(now);
    return {...raw, ...frame, phase:!raw.contact && frame.transitioning ? 'release' : raw.phase};
  }
}

const path = {
  head: [
    [180, 0, 0],
    [570, 0, 0],
    [1080, 37, 8],
    [1330, 37, 8],
    [1800, -23, 2],
    [2010, -23, 2],
  ],
  left: [
    [180, 0, 0],
    [570, 0, 0],
    [1050, 32, -4],
    [1280, 32, -4],
    [1740, -10, 8],
    [2010, -10, 8],
  ],
  right: [
    [180, 0, 0],
    [570, 0, 0],
    [1050, -32, -4],
    [1280, -32, -4],
    [1740, 10, 8],
    [2010, 10, 8],
  ],
};

// Fixed authored pointer events are independent of rendering and seeking.
// The final event at every knot is exact; repeated calls replay the same inputs.
const clipCache = new WeakMap();
const clipRect = {left:0, top:0, width:240, height:200};
function compileClip(zone, touchZones, reducedMotion) {
  const area = directAreas[zone], keys = path[zone];
  const ox = area.cx * clipRect.width / 570, oy = area.cy * clipRect.height / 475;
  const events = [{at:keys[0][0], type:'down', x:ox, y:oy}];
  for (let i = 1; i < keys.length; i++) {
    const [from, x0, y0] = keys[i-1], [to, x1, y1] = keys[i];
    if (x0 === x1 && y0 === y1) continue;
    const count = Math.ceil((to - from) * 120 / 1000);
    for (let k = 1; k <= count; k++) {
      const u = k / count, blend = u*u*(3-2*u);
      events.push({at:from+(to-from)*u, type:'move', x:ox+x0+(x1-x0)*blend, y:oy+y0+(y1-y0)*blend});
    }
  }
  events.push({at:keys.at(-1)[0],type:'up'});
  return {model:new CharacterTouchModel(touchZones,{reducedMotion}), events, next:0, time:-1};
}

export function sampleClip(id, time, touchZones, {reducedMotion = false} = {}) {
  const total = id === 'full' ? durationMs * zones.length : durationMs;
  const t = Math.max(0,Math.min(total,time));
  const part = id === 'full' ? Math.min(zones.length-1,Math.floor(t/durationMs)) : 0;
  const zone = id === 'full' ? zones[part] : id;
  const localTime = t - part*durationMs;
  if (!clipCache.has(touchZones)) clipCache.set(touchZones,new Map());
  const clips = clipCache.get(touchZones), key = zone + '/' + reducedMotion;
  if (!clips.has(key)) clips.set(key,compileClip(zone,touchZones,reducedMotion));
  const clip = clips.get(key), model = clip.model;
  if (localTime < clip.time) { model.reset(); clip.next = 0; }
  while (clip.next < clip.events.length && clip.events[clip.next].at <= localTime) {
    const e = clip.events[clip.next++];
    if (e.type === 'down') model.down(1,e.x,e.y,clipRect,e.at);
    else if (e.type === 'move') model.move(1,e.x,e.y,e.at);
    else model.up(1,e.at);
  }
  clip.time = localTime;
  const frame = model.sample(localTime);
  const pointer = frame.contact ? [frame.contact.x*570/clipRect.width,frame.contact.y*475/clipRect.height] : null;
  return {...frame, pointer, clipZone:zone};
}
