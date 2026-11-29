import {buildTrace as windowTrace} from '../../motion-benchmark/trace.mjs';

// The original edge-only player starts its last stroke at (120,90).
// That point overlaps the skeletal player's additional direct hair region.
// Move that start down by 13 CSS px, tapering to the original cheek destination.
export function buildTrace(hz=30) {
  const trace=windowTrace(hz);
  for (const frame of trace.frames) {
    if (frame.scenario!=='outside' || !frame.events.length) continue;
    const progress=Math.max(0,Math.min(1,(frame.tMs-7300)/200));
    frame.events=frame.events.map(e=>({...e,y:e.y+13*(1-progress)}));
  }
  return trace;
}
