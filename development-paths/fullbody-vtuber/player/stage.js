(() => {
  'use strict';
  const stage=document.querySelector('#stage'), status=document.querySelector('#status');
  const subtitle=document.querySelector('#subtitle'), notice=document.querySelector('#notice');
  const speak=document.querySelector('#act-mouth'), speakLabel=document.querySelector('#speak-label');
  const upload=document.querySelector('#audio-file');
  const reduced=window.matchMedia('(prefers-reduced-motion: reduce)');
  const actionLabel={idle:'待机',nod:'点头中',bow:'鞠躬中',blink:'眨眼中'};
  const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));
  let renderer, animation, clockStart=performance.now(), previous=clockStart;
  let action='idle', actionStart=0, lookX=0, lookY=0, targetX=0, targetY=0;
  let speech=null, revision=0, context=null, greetingBuffer=null, frozen=null;
  function message(text='') {
    notice.textContent=text; notice.hidden=!text;
  }
  function updateLabels() {
    stage.dataset.action=action;
    stage.dataset.voice=speech?.mode || 'off';
    const label=action!=='idle' ? actionLabel[action] : speech?.label || actionLabel.idle;
    if(status.textContent!==label) status.textContent=label;
    speak.classList.toggle('playing',!!speech);
    speakLabel.textContent=speech?'停止':'口型示范';
  }
  function stopSpeech() {
    revision++;
    const active=speech;
    speech=null;
    if(active?.source) {
      active.source.onended=null;
      try { active.source.stop(); } catch {}
      active.source.disconnect();
      active.analyser.disconnect();
    }
    if(active?.audio) {
      active.audio.onended=null; active.audio.onerror=null;
      active.audio.pause(); active.audio.removeAttribute('src'); active.audio.load();
    }
    subtitle.textContent=''; subtitle.hidden=true;
    updateLabels();
  }
  function prepareSpeech(text) {
    stopSpeech(); frozen=null; message();
    speech={mode:'loading',label:'准备播放',mouth:0};
    subtitle.textContent=text; subtitle.hidden=!text;
    updateLabels();
    return revision;
  }
  function audioContext() {
    if(!context) {
      const Audio=window.AudioContext || window.webkitAudioContext;
      if(!Audio) throw Error('当前浏览器无法分析音频');
      context=new Audio();
    }
    return context;
  }
  function startBuffer(buffer,id) {
    const source=context.createBufferSource();
    const analyser=context.createAnalyser();
    analyser.fftSize=1024; source.buffer=buffer;
    source.connect(analyser); analyser.connect(context.destination);
    const samples=new Float32Array(analyser.fftSize);
    source.onended=()=>{ if(revision===id) stopSpeech(); };
    speech={mode:'audio-rms',label:'说话中',analyser,source,samples,mouth:0};
    source.start(); updateLabels();
  }
  // HTML audio and its own playback clock also work when a local file cannot be fetched.
  async function playElement(path,id) {
    const audio=new Audio(path);
    audio.preload='auto';
    speech={mode:'audio-envelope',label:'准备播放',audio,mouth:0};
    audio.onended=()=>{if(revision===id) stopSpeech();};
    audio.onerror=()=>{if(revision===id){stopSpeech();message('语音加载失败，可以重新试播。');}};
    await audio.play();
    if(revision!==id) return;
    speech.label='说话中'; updateLabels();
  }
  async function playGreeting(path,id) {
    try {
      if(location.protocol==='file:') { await playElement(path,id); return; }
      const ctx=audioContext();
      await ctx.resume();
      if(revision!==id) return;
      if(!greetingBuffer) {
        const response=await fetch(path);
        if(!response.ok) throw Error('语音加载失败');
        greetingBuffer=await ctx.decodeAudioData(await response.arrayBuffer());
      }
      if(revision===id) startBuffer(greetingBuffer,id);
    } catch {
      if(revision!==id) return;
      try { await playElement(path,id); }
      catch { if(revision===id){stopSpeech(); message('声音未能播放，请再点一次口型示范。');} }
    }
  }
  function receiveSpeech(event) {
    if(!renderer) return;
    const {text,durationMs,localAudio}=event.detail;
    const id=prepareSpeech(text);
    if(localAudio) { void playGreeting(localAudio,id); return; }
    speech={mode:'timed',label:'字幕口型',start:performance.now(),duration:durationMs,mouth:0};
    updateLabels();
  }
  async function playFile(file) {
    const id=prepareSpeech('');
    try {
      const ctx=audioContext();
      await ctx.resume();
      const buffer=await ctx.decodeAudioData(await file.arrayBuffer());
      if(revision===id) startBuffer(buffer,id);
    } catch {
      if(revision===id) { stopSpeech(); message('无法解码这段声音，请选择设备支持的音频。'); }
    }
  }
  function mouthAt(now,dt) {
    if(!speech) return 0;
    let level=0;
    if(speech.mode==='audio-rms') {
      speech.analyser.getFloatTimeDomainData(speech.samples);
      let sum=0;
      for(const value of speech.samples) sum+=value*value;
      level=clamp((Math.sqrt(sum/speech.samples.length)-.006)*24,0,1);
    } else if(speech.mode==='audio-envelope') {
      const position=Math.floor(speech.audio.currentTime*40);
      level=(window.greetingEnvelope[position] || 0)/255;
    } else if(speech.mode==='timed') {
      const t=now-speech.start;
      if(t>=speech.duration) {stopSpeech(); return 0;}
      const syllable=.5-.5*Math.cos(t*.031);
      const gap=.68+.32*Math.cos(t*.0094);
      level=syllable*gap;
    }
    speech.mouth+=(level-speech.mouth)*(1-Math.exp(-dt/(level>speech.mouth?18:45)));
    return speech.mouth;
  }
  function draw(now) {
    const dt=clamp(now-previous,0,100);
    previous=now;
    if(frozen) { renderer.draw(frozen); return; }
    const elapsed=now-actionStart;
    if(action!=='idle' && elapsed>=WhaleAvatar.lengths[action]) { action='idle'; updateLabels(); }
    const response=1-Math.exp(-dt/125);
    lookX+=(targetX-lookX)*response; lookY+=(targetY-lookY)*response;
    const p=WhaleAvatar.pose({timeMs:now-clockStart,action,actionMs:elapsed,lookX,lookY,mouth:mouthAt(now,dt),reduced:reduced.matches});
    renderer.draw(p);
    stage.dataset.renderer=renderer.name;
    stage.dataset.mouth=p.mouth.toFixed(3);
  }
  function tick(now) { draw(now); animation=requestAnimationFrame(tick); }
  function trigger(name) {
    if(!renderer) return;
    action=name; actionStart=performance.now(); frozen=null; updateLabels();
  }
  for(const name of ['nod','bow','blink']) document.querySelector('#act-'+name).onclick=()=>trigger(name);
  speak.onclick=()=>{if(speech) stopSpeech(); else window.ZerolanSpeech.replay();};
  document.querySelector('#choose-audio').onclick=()=>upload.click();
  upload.onchange=()=>{ if(upload.files[0]) void playFile(upload.files[0]); upload.value=''; };
  window.addEventListener('zerolan:speech',receiveSpeech);
  function follow(event) {
    const bounds=stage.getBoundingClientRect();
    targetX=clamp((event.clientX-bounds.left)/bounds.width*2-1,-1,1);
    targetY=clamp((event.clientY-bounds.top)/bounds.height*2-1,-1,1);
  }
  function center(){targetX=0;targetY=0;}
  stage.addEventListener('pointerdown',follow);
  stage.addEventListener('pointermove',e=>{if(e.pointerType==='mouse'||e.buttons)follow(e);});
  for(const name of ['pointerup','pointerleave','pointercancel']) stage.addEventListener(name,center);
  document.addEventListener('visibilitychange',()=>{
    cancelAnimationFrame(animation);
    if(document.hidden){stopSpeech();center();}
    else if(renderer){previous=performance.now();animation=requestAnimationFrame(tick);}
  });
  window.addEventListener('pagehide',stopSpeech);
  WhaleAvatar.load().then(loaded=>{
    renderer=loaded;
    // Fixed poses share the normal renderer and rig and can be sampled in any order.
    window.fullbodyVTuber={
      seek(input) {
        stopSpeech(); action='idle'; updateLabels();
        frozen=WhaleAvatar.pose(input);
        draw(performance.now());
        return {...frozen,renderer:renderer.name};
      },
      resume(){frozen=null;center();clockStart=performance.now();}
    };
    for(const button of document.querySelectorAll('button')) button.disabled=false;
    updateLabels(); stage.dataset.ready='true'; draw(performance.now());
    animation=requestAnimationFrame(tick);
  }).catch(error=>{status.textContent='加载失败';message(error.message);});
})();
