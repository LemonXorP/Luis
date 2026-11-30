// A passive observer for native XCTest. Input comes from the iOS event system.
// The Debug host installs this file only when launched with -gesture-probe.
(() => {
  const stage = document.querySelector('#stage');
  const portrait = document.querySelector('#character');
  const fullBody = document.querySelector('#avatar');
  if (!stage || (!portrait && !fullBody)) return;
  const output = document.createElement('span');
  output.setAttribute('role', 'img');
  Object.assign(output.style, {
    position: 'fixed', left: '0', top: '0', height: '1px',
    width: '1px', overflow: 'hidden', clipPath: 'inset(50%)'
  });
  document.body.append(output);
  if (fullBody) {
    let voiced = false;
    const readMouth = () => {
      const { voice, mouth, renderer } = stage.dataset;
      if (voice === 'audio-rms' && Number(mouth) > 0.12 && !voiced) {
        voiced = true;
        output.setAttribute('aria-label', 'fullbody-probe ' + renderer + ' rms-open');
      }
      if (voiced && voice === 'off' && Number(mouth) === 0) {
        output.setAttribute('aria-label', 'fullbody-probe ' + renderer + ' rms-open closed');
        observer.disconnect();
      }
    };
    const observer = new MutationObserver(readMouth);
    observer.observe(stage, { attributes: true, attributeFilter: ['data-mouth', 'data-voice'] });
    return;
  }
  const preview = document.createElement('canvas');
  preview.width = 96;
  preview.height = 76;
  const ctx = preview.getContext('2d', {willReadFrequently: true});
  const seen = new Set();
  let neutral, lastZone, label = '';
  function signature() {
    ctx.clearRect(0, 0, preview.width, preview.height);
    ctx.drawImage(portrait, 24, 15, 537, 415, 0, 0, preview.width, preview.height);
    const pixels = ctx.getImageData(0, 0, preview.width, preview.height).data;
    let hash = 2166136261;
    for (const value of pixels) hash = Math.imul(hash ^ value, 16777619);
    return hash;
  }
  function update() {
    const {ready, mode, phase, zone, view} = stage.dataset;
    if (ready !== 'true' || mode !== 'manual' || view !== 'composite') return;
    if (phase === 'idle') {
      if (neutral === undefined) neutral = signature();
      if (lastZone && signature() === neutral) {
        seen.add(lastZone + '-restored');
        lastZone = null;
      }
    } else if (zone && (phase === 'press' || phase === 'drag')) {
      lastZone = zone;
      const state = zone + '-' + phase;
      if (!seen.has(state) && signature() !== neutral) seen.add(state);
    }
    const next = 'apricot-probe ready ' + [...seen].join(' ');
    if (label !== next) output.setAttribute('aria-label', label = next);
  }
  new MutationObserver(update).observe(stage, {attributes: true});
  const movie = document.querySelector('#comparison video');
  movie?.addEventListener('timeupdate', () => {
    if (movie.currentTime > 0.25 && movie.videoWidth > 0 && !seen.has('movie-decoded')) {
      seen.add('movie-decoded');
      update();
    }
  });
  update();
})();
