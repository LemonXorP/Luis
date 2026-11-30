// Performance channels use an actor clock, independent of input sampling or display rate.
// Blink key times are authored on a repeating, irregular phrase. All units here are ms.
const phrase = 14300;
const blinks = [1450, 5410, 9820, 10180];
const smooth = x => { const t=Math.max(0,Math.min(1,x)); return t*t*(3-2*t); };

function blinkAt(time) {
  const t=time%phrase;
  for (const start of blinks) {
    const age=t-start;
    if (age>=0 && age<218) {
      if (age<68) return smooth(age/68);
      return 1-smooth((age-80)/138);
    }
  }
  return 0;
}

export function composeVtuberFrame(frame,timeMs,{enabled=true,reducedMotion=false}={}) {
  if (!enabled || reducedMotion) return frame;
  const time=Math.max(0,timeMs);
  const envelope=smooth(time/520);
  // A slightly shorter inhale and slower exhale, with a lagging forelock.
  const phase=2*Math.PI*time/3680;
  const wave=p=>Math.sin(p+.16*Math.sin(p));
  const breath=envelope*wave(phase);
  const hair=envelope*wave(phase-.29);
  const {head=0,left=0,right=0}=frame.dynamics.pressure??{};
  const performance={
    breath,hair,blink:blinkAt(time),
    gazeX:2.6*(right-left),
    gazeY:-1.8*head+.65*(left+right),
  };
  return {...frame,dynamics:{...frame.dynamics,performance}};
}
