// Limits of WindowTouchModel.move() in its 570 × 475 design space.
// Signs always refer to the screen, including the right cheek.
const inputs = [
  ['head','x',-23,23], ['head','y',-6,24],
  ['left','x',-6,26], ['left','y',-8.2,11.8],
  ['right','x',-26,6], ['right','y',-8.2,11.8],
];
export const channelKeys = inputs.map(([zone, axis]) => zone + '.' + axis);

export function validateChannels(channels) {
  if (!channels || Object.keys(channels).length !== inputs.length) throw Error('需要六个触摸通道');
  const ids = new Set();
  for (const key of channelKeys) {
    const channel = channels[key];
    if (!channel || typeof channel.id !== 'string' || !channel.id || ids.has(channel.id)) {
      throw Error('缺少独立的参数 ID · ' + key);
    }
    ids.add(channel.id);
    const {min, neutral, max} = channel;
    if (![min,neutral,max].every(Number.isFinite) || !(min < neutral && neutral < max)) {
      throw Error('触摸参数范围无效 · ' + key);
    }
  }
  return channels;
}

export function bindCubismTouch(model, channels) {
  validateChannels(channels);
  const present = new Map();
  // CubismModel.getParameterIndex may allocate a surrogate for a missing ID.
  // Enumerate real parameters before binding anything to the touch surface.
  for (let index = 0; index < model.getParameterCount(); index++) {
    const handle = model.getParameterId(index).getString();
    present.set(typeof handle === 'string' ? handle : handle.s, index);
  }
  const bindings = inputs.map(([zone, axis, low, high]) => {
    const {id, min, neutral, max} = channels[zone + '.' + axis];
    const index = present.get(id);
    if (index === undefined) throw Error('导出模型缺少物理参数 · ' + id);
    const declared = [model.getParameterMinimumValue(index), model.getParameterDefaultValue(index), model.getParameterMaximumValue(index)];
    if (!declared.every(Number.isFinite) || min < declared[0] || max > declared[2] || Math.abs(neutral - declared[1]) > 1e-6) {
      throw Error('导出参数的界限或静息值与绑定不符 · ' + id);
    }
    return {zone, axis, low, high, min, neutral, max, index};
  });
  return function applyOffsets(offsets) {
    const values = bindings.map(({zone, axis, low, high, min, neutral, max}) => {
      const n = offsets?.[zone]?.[axis];
      if (!Number.isFinite(n)) throw Error('触摸采样缺少有效数值 · ' + zone + '.' + axis);
      const pixels = n * (axis === 'x' ? 570 : 475);
      const fraction = Math.min(1, Math.abs(pixels / (pixels < 0 ? low : high)));
      return neutral + fraction * ((pixels < 0 ? min : max) - neutral);
    });
    bindings.forEach(({index}, i) => model.setParameterValueByIndex(index, values[i], 1));
    return values;
  };
}
