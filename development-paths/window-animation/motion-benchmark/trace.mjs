import {readFileSync} from 'node:fs';
import {WindowTouchModel} from '../touch.mjs';

const character = JSON.parse(readFileSync(new URL('../examples/apricot/character.json', import.meta.url)));
const surface = {left: 0, top: 0, width: 240, height: 200};
const centers = Object.fromEntries(character.touchZones.map(({id, rect: [l,t,r,b]}) =>
  [id, [Math.round((l+r)*surface.width/2), Math.round((t+b)*surface.height/2)]]));

// All key times are multiples of 100 ms on both sampling grids.
// Coordinates are relative to the top-left of the 240 × 200 CSS pixel surface.
function commands(t) {
  const events = [];
  const emit = (type, id, xy) => events.push({type, id, x: xy[0], y: xy[1]});
  function sweep(id, a, b, start, end) {
    if (t <= start || t > end) return;
    const f = (t-start)/(end-start);
    emit('move', id, a.map((v,i) => v + (b[i]-v)*f));
  }
  const offset = (a, dx, dy = 0) => [a[0]+dx, a[1]+dy];
  if (t < 5400) {
    const n = Math.floor(t/1800), base = n*1800, u = t-base;
    const zone = ['head','left','right'][n], center = centers[zone], sign = zone === 'right' ? -1 : 1;
    const turn = offset(center,30*sign), end = offset(center,-12*sign,zone === 'head' ? 8 : -6);
    const id = n+1;
    if (u === 200) emit('down',id,center);
    sweep(id,center,turn,base+600,base+900);
    sweep(id,turn,end,base+1100,base+1400);
    if (u === 1500) emit('up',id,end);
    const segment = u < 200 ? 'idle' : u === 200 ? 'press' : u <= 600 ? 'hold'
      : u <= 900 ? 'sweep' : u <= 1100 ? 'peak-hold' : u <= 1400 ? 'reverse'
      : u < 1500 ? 'end-hold' : u < 1700 ? 'release' : 'settled';
    return {scenario:zone,segment,events};
  }
  const left=centers.left, right=centers.right, leftEnd=offset(left,30), rightPeak=offset(right,-30);
  const rightEnd=offset(right,-12,10);
  if (t === 5500) emit('down',4,left);
  sweep(4,left,leftEnd,5600,5800);
  if (t === 5900) emit('up',4,leftEnd);
  if (t === 6000) emit('down',5,right);
  sweep(5,right,rightPeak,6200,6500);
  sweep(5,rightPeak,rightEnd,6600,6800);
  if (t === 6900) emit('cancel',5,rightEnd);
  if (t < 7300) {
    const segment = t < 5500 ? 'idle' : t <= 5600 ? 'left-press' : t <= 5800 ? 'left-sweep'
      : t < 5900 ? 'left-hold' : t < 6000 ? 'interrupted-release' : t < 6100 ? 'handoff'
      : t <= 6200 ? 'right-hold' : t <= 6500 ? 'right-sweep' : t <= 6600 ? 'right-peak-hold'
      : t <= 6800 ? 'right-reverse' : t < 6900 ? 'right-end-hold' : t < 7100 ? 'cancel-release' : 'settled';
    return {scenario:'handoff',segment,events};
  }
  // An owner starting in the empty center must stay outside if it enters a cheek.
  const outside=[120,90];
  if (t === 7300) emit('down',6,outside);
  sweep(6,outside,right,7300,7500);
  if (t === 7600) emit('up',6,right);
  return {scenario:'outside',segment:t < 7600 ? 'cross-into-cheek' : 'settled',events};
}

export function buildTrace(hz = 30) {
  if (![30,60].includes(hz)) throw Error('Supported sampling grids: 30 or 60 Hz');
  const model = new WindowTouchModel(character.touchZones,{touchReturnMs:character.interruptRules.touchReturnMs});
  const frames=[];
  for (let index=0; index <= 7700*hz/1000; index++) {
    const tMs=index*1000/hz;
    const {scenario,segment,events}=commands(tMs);
    const before=model.sample(tMs).offsets;
    for (const {type,id,x,y} of events) {
      if (type==='down') model.down(id,x,y,surface,tMs);
      else if (type==='move') model.move(id,x,y);
      else {
        if (type==='up') model.move(id,x,y);
        model.up(id,tMs); // bindWindowTouch finishes pointercancel at its last accepted point.
      }
    }
    const {phase,zone,offsets:normalized}=model.sample(tMs);
    const offsets=Object.fromEntries(Object.entries(normalized).map(([key,{x,y}]) =>
      [key,[x*character.canvas.width,y*character.canvas.height]]));
    const edgeStepDesignPx=Math.max(...Object.entries(offsets).map(([key,[x,y]]) =>
      Math.hypot(x-before[key].x*character.canvas.width,y-before[key].y*character.canvas.height)));
    frames.push({index,tMs,scenario,segment,events,phase,zone,offsets,edgeStepDesignPx});
  }
  return {width:surface.width,height:surface.height,hz,frames};
}
