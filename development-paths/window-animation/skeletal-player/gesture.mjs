import { hitZone, WindowTouchModel } from '../touch.mjs';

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

// Keep the product's pointer ownership, CSS threshold and release curve. Also
// admit a press directly on the illustrated hair or cheek, using the same driver.
export class CharacterTouchModel extends WindowTouchModel {
  down(id, x, y, rect, now) {
    const u = (x - rect.left) / rect.width,
      v = (y - rect.top) / rect.height;
    const zone = zoneAt(this.zones, u, v);
    let inputRect = rect;
    if (zone && !hitZone(this.zones, u, v)) {
      const [l, t, r, b] = this.zones.find((item) => item.id === zone).rect;
      inputRect = {
        ...rect,
        width: rect.width,
        height: rect.height,
        left: x - ((l + r) * rect.width) / 2,
        top: y - ((t + b) * rect.height) / 2,
      };
    }
    const accepted = super.down(id, x, y, inputRect, now);
    if (accepted) Object.assign(this.contact, { u, v });
    return accepted;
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

// A clip is an authored pointer trajectory. Random access rebuilds the same
// press/drag/release state, including a latched threshold after a reversal.
export function sampleClip(id, time, touchZones) {
  const total = id === 'full' ? durationMs * zones.length : durationMs;
  const t = Math.max(0, Math.min(total, time));
  const part = id === 'full' ? Math.min(zones.length - 1, Math.floor(t / durationMs)) : 0;
  const zone = id === 'full' ? zones[part] : id;
  const localTime = t - part * durationMs;
  const rect = { left: 0, top: 0, width: 240, height: 200 };
  const area = directAreas[zone];
  const ox = (area.cx * rect.width) / 570,
    oy = (area.cy * rect.height) / 475;
  const model = new CharacterTouchModel(touchZones);
  const keys = path[zone];
  if (localTime >= keys[0][0]) {
    model.down(1, ox, oy, rect, keys[0][0]);
    for (let i = 1; i < keys.length; i++) {
      const [to, x1, y1] = keys[i];
      const [from, x0, y0] = keys[i - 1];
      const fraction = Math.min(1, (localTime - from) / (to - from));
      if (fraction < 0) break;
      const blend = fraction * fraction * (3 - 2 * fraction);
      model.move(1, ox + x0 + (x1 - x0) * blend, oy + y0 + (y1 - y0) * blend);
      if (fraction < 1) break;
    }
    if (localTime >= keys.at(-1)[0]) model.up(1, keys.at(-1)[0]);
  }
  const frame = model.sample(localTime);
  const pointer = frame.contact
    ? [(frame.contact.x / rect.width) * 570, (frame.contact.y / rect.height) * 475]
    : null;
  return { ...frame, pointer, clipZone: zone };
}
