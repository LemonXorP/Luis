import { ContinuationPlayer } from './continuation.mjs';
import { WindowTouchModel, bindWindowTouch, createCharacterTouchRenderer } from './touch.mjs';

const el = id => document.getElementById(id);
const canvas = el('actor-window');
const buttons = [el('shake'), el('voice')];
const names = {'motion.shake':'晃动', 'voice.start':'开口'};
const config = new URLSearchParams(location.search).get('manifest');
const manifestUrl = new URL(config || './example/character.json', location.href);
if (config) el('touch-link').href = './demo.html?' + new URLSearchParams({manifest:config});
const log = message => {
  const item = document.createElement('li');
  item.textContent = message;
  el('log').prepend(item);
  if (el('log').children.length > 16) el('log').lastElementChild.remove();
};

function surface(w,h) {
  const c=document.createElement('canvas'); c.width=w; c.height=h;
  return c;
}

async function sha256(image) {
  const digest=await crypto.subtle.digest('SHA-256', image.data);
  return Array.from(new Uint8Array(digest), byte=>byte.toString(16).padStart(2,'0')).join('');
}

// Raw decodes differ from a lossless PNG. Measure both the whole RGB image and
// the worst 32-pixel tile, so a small hand or hair ornament cannot be averaged away.
function compare(a,b) {
  let sum=0, worst=0;
  for(let top=0;top<a.height;top+=32) for(let left=0;left<a.width;left+=32) {
    let tile=0,count=0;
    const endY=Math.min(a.height,top+32), endX=Math.min(a.width,left+32);
    for(let y=top; y<endY; y++) for(let x=left; x<endX; x++) {
      const i=4*(y*a.width+x);
      tile+=Math.abs(a.data[i]-b.data[i])+Math.abs(a.data[i+1]-b.data[i+1])+Math.abs(a.data[i+2]-b.data[i+2]);
      count+=3;
    }
    sum+=tile; worst=Math.max(worst,tile/count);
  }
  return {mean:sum/(a.width*a.height*3), worst};
}

function onMedia(video, type, start) {
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>done(new Error('等待视频 '+type+' 超时')),12000);
    function done(error) {
      clearTimeout(timer);
      video.removeEventListener(type,success); video.removeEventListener('error',failure);
      if(error) reject(error); else resolve();
    }
    function success(){ done(); }
    function failure(){ done(new Error('浏览器无法解码短片')); }
    video.addEventListener(type,success,{once:true}); video.addEventListener('error',failure,{once:true});
    try { start(); } catch(error) { done(error); }
  });
}

async function decode(m, width, height) {
  if (!Number.isSafeInteger(m.frames)||m.frames<2||!Number.isFinite(m.fps)||m.fps<=0 ||
      !Number.isInteger(m.firstNovelFrame)||m.firstNovelFrame<1||m.firstNovelFrame>=m.frames) {
    throw Error('片段缺少有效帧数、帧率或起播位置');
  }
  const video=document.createElement('video'); video.muted=true; video.playsInline=true; video.preload='auto';
  const scratch=surface(width,height).getContext('2d',{willReadFrequently:true});
  try {
    await onMedia(video,'loadeddata',()=>{video.src=assetURL(m.clip);video.load();});
    const fits=(encoded,visible)=>encoded===visible||encoded===Math.ceil(visible/2)*2;
    if(!fits(video.videoWidth,width)||!fits(video.videoHeight,height)) throw Error('视频尺寸不匹配');
    if(Math.abs(video.duration-m.frames/m.fps)>.51/m.fps) throw Error('视频时长不匹配');
    if(typeof video.requestVideoFrameCallback!=='function') throw Error('浏览器未提供已解码帧的呈现时间');
    const frames=Array(m.frames).fill(null);
    // Paused-video seeked can fire before drawImage observes the new frame.
    // Decode at reduced speed and key every captured frame by its actual media PTS.
    video.playbackRate=.5;
    await new Promise((resolve,reject)=>{
      let handle=0;
      const timer=setTimeout(()=>done(new Error('读取逐帧 PTS 超时')),Math.max(6000,video.duration*4000+3000));
      function done(error){
        clearTimeout(timer);video.cancelVideoFrameCallback(handle);
        video.removeEventListener('ended',end);video.removeEventListener('error',failed);
        if(error) reject(error);else resolve();
      }
      function failed(){done(Error('短片解码中断'));}
      function end(){done();}
      function grab(_,meta){
        const i=Math.round(meta.mediaTime*m.fps);
        if(i>=0&&i<m.frames && Math.abs(meta.mediaTime-i/m.fps)<.002 && !frames[i]){
          scratch.drawImage(video,0,0,width,height,0,0,width,height);
          const image=scratch.getImageData(0,0,width,height);
          frames[i]={image,pts:meta.mediaTime};
        }
        handle=video.requestVideoFrameCallback(grab);
      }
      // loadeddata provides frame zero before the first play(). Subsequent
      // frames are accepted only when the compositor identifies their PTS.
      scratch.drawImage(video,0,0,width,height,0,0,width,height);
      frames[0]={image:scratch.getImageData(0,0,width,height),pts:0};
      video.addEventListener('ended',end,{once:true});video.addEventListener('error',failed,{once:true});
      handle=video.requestVideoFrameCallback(grab);video.play().catch(done);
    });
    for(let i=0;i<frames.length;i++) {
      if(!frames[i]) throw Error('解码未取得 G'+i+' 的呈现回执');
      frames[i].hash=await sha256(frames[i].image);
    }
    return {...m,frames};
  } finally {video.removeAttribute('src');video.load();}
}

function assetURL(path) {
  if(typeof path!=='string'||!path.length) throw Error('清单缺少资源路径');
  const url=new URL(path,manifestUrl);
  if(url.origin!==location.origin) throw Error('示例只接受同源资源');
  return url.href;
}

async function readImage(path) {
  const image = new Image(); image.src=assetURL(path); await image.decode(); return image;
}

function makePacketLink(receipt) {
  const link=el('order');
  if(link.href.startsWith('blob:')) URL.revokeObjectURL(link.href);
  link.hidden=true;
  if(!receipt.workOrder||!receipt.parent?.image) return;
  const {image}=receipt.parent, encoded=surface(image.width,image.height);
  encoded.getContext('2d').putImageData(image,0,0);
  const data={...receipt.workOrder, parentMedia:receipt.parent.media, result:{state:receipt.state,reason:receipt.reason},
    parentImage:{encoding:'image/png',width:image.width,height:image.height,hashScheme:'SHA-256 of row-major unpremultiplied RGBA8',dataURL:encoded.toDataURL('image/png')}};
  link.href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
  link.download=receipt.id+'.json'; link.hidden=false;
}

function qcSummary(q) {
  const fmt=m=>m.mean.toFixed(2)+' / '+m.worst.toFixed(2);
  return '入口 '+fmt(q.entry)+'，出口 '+fmt(q.exit)+'（RGB 平均绝对差 / 最差 32px 小块均差，0–255，建议线 6 / 24）。相邻帧变化 '+q.next.mean.toFixed(2)+'、'+q.prev.mean.toFixed(2)+'；仍需人工审动作。';
}

async function start() {
  if(!window.crypto?.subtle) throw Error('SHA-256 需要 HTTPS 或 localhost');
  if(manifestUrl.origin!==location.origin) throw Error('只接受同源角色清单');
  const response=await fetch(manifestUrl); if(!response.ok) throw Error('角色包 HTTP '+response.status);
  const pack=await response.json(), {width:w,height:h}=pack.canvas;
  if(pack.schema!=='luis.window-animation.v1'||!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||w<1||h<1) throw Error('角色包画布无效');
  canvas.width=w; canvas.height=h;
  const ctx=canvas.getContext('2d'), touchSurface=surface(w,h);
  const portrait=await readImage(pack.portrait);
  const model=new WindowTouchModel(pack.touchZones,{
    reducedMotion:matchMedia('(prefers-reduced-motion: reduce)').matches,
    touchReturnMs:pack.interruptRules?.touchReturnMs??180,
  });
  const renderTouch=await createCharacterTouchRenderer(touchSurface,portrait,pack,response.url);
  const touchCtx=touchSurface.getContext('2d',{willReadFrequently:true});
  const neutral=touchCtx.getImageData(0,0,w,h);
  const anchor={image:neutral,hash:await sha256(neutral),motion:'still'};
  const cache=new Map(), quality=new Map(), clips=new Map();
  const now=()=>performance.now();
  let current, playback=null, latestEvent='', post=0, animation=0, localDraw=0, orderNo=0, pending='';
  function record(frame, sourceId, pts, motion, endOfClip=false, media={asset:pack.portrait, kind:'local-composite'}) {
    ctx.putImageData(frame.image,0,0);
    current=player.recordPresented({hash:frame.hash,image:frame.image,sourceId,pts,motion,clean:true,presentedAt:now(),endOfClip,media});
  }
  function check(clip,parent) {
    const frames=clip.frames;
    const entry=compare(frames[0].image,parent.image),exit=compare(frames.at(-1).image,neutral);
    const next=compare(frames[0].image,frames[1].image),prev=compare(frames.at(-2).image,frames.at(-1).image);
    const ok=m=>m.mean<=6&&m.worst<=24;
    return {entry,exit,next,prev,entryOK:ok(entry),exitOK:ok(exit)};
  }
  const player=new ContinuationPlayer({instanceId:'local-preview/'+pack.characterId,packageVersion:pack.characterId+'@'+pack.version,
    modelVersion:'unconfigured',recipeVersion:'local-reference.v1',outputProfile:w+'x'+h+'-rgba8',
    cache,historySize:12,exitAnchor:{hash:anchor.hash,motion:'still'},
    verifyClip(clip,{id,parent}){
      const qc=check(clip,parent);quality.set(id,qc);
      if(quality.size>32) quality.delete(quality.keys().next().value);
      return qc;
    }});
  record(anchor,'local-idle',0,'still');
  el('screen-status').textContent='静息母版已就绪 · 正在预解码清单中的短片……';

  function refreshTouch(){
    if(playback||document.hidden) return;
    const sample=model.sample(now());
    const touching=Boolean(sample.contact?.zone);
    player.setTouching(touching);
    if(renderTouch(sample.offsets)){
      const turn=++post;
      const image=touchCtx.getImageData(0,0,w,h);
      if(sample.phase==='idle'||sample.phase==='outside'){
        record(anchor,'local-idle',0,'still');
      }else{
        sha256(image).then(hash=>{
          if(turn!==post||playback||document.hidden) return;
          record({image,hash},'local-touch',now()/1000,sample.phase);
        });
      }
    } else if(!touching&&sample.phase==='idle'&&current?.sourceId!=='local-idle'){
      ++post;
      record(anchor,'local-idle',0,'still');
    }
    const info={idle:'静息 · 可摸头和揉脸',outside:'空区 · 静息',press:'接触 · 持续按压',drag:'接触 · 跟随滑动',release:'回弹 · 正在恢复待机'};
    el('screen-status').textContent=info[sample.phase];
    cancelAnimationFrame(localDraw);
    if(sample.transitioning) localDraw=requestAnimationFrame(refreshTouch);
  }
  bindWindowTouch(canvas,{
    down:(...args)=>!playback&&model.down(...args),move:(...args)=>model.move(...args),
    up:(...args)=>model.up(...args),reset:()=>model.reset(),
  },refreshTouch);
  async function loadClip(m) {
    if(m.entry!==pack.portrait||m.exit!==pack.portrait||m.entryMotion!=='still'){
      throw Error('该演示的离线片需使用清单静息图作为两端及静止入口');
    }
    const clip=await decode(m,w,h);
    cache.set(player.keyFor(anchor,m.event),clip);clips.set(m.event,clip);
  }
  await Promise.all((pack.motions||[]).filter(m=>Object.hasOwn(names,m.event)).map(async m=>{
    try { await loadClip(m); }
    catch(e) { log(names[m.event]+'样片未载入：'+e.message); }
  }));
  refreshTouch();
  if(clips.size<2) log('当前可用离线样片 '+clips.size+' / 2；其余事件留下工单。');
  buttons.forEach(b=>b.disabled=false);
  function stopPending(){
    if(!pending) return;
    player.invalidate('cancelled');
    pending=''; el('cancel').disabled=true;
  }
  el('cancel').addEventListener('click',stopPending);
  function display(receipt) {
    if(receipt.id!==latestEvent) return;
    const reasonText={'no-provider':'入口未命中；模型尚未配置','touch-active':'正在触摸，保留手指控制','entry-rejected':'实际解码入口超差',
      'exit-rejected':'实际解码出口超差',timeout:'超过事件有效期',cancelled:'用户取消',superseded:'新事件已替代',background:'已切至后台','no-parent-frame':'无可确认的已呈现父帧'};
    const stateText={ready:'已命中候选',playing:'正在播放缓存片',idle:'已从出口回到静息',skipped:'这次事件未播放','waiting-entry':'等待入口姿态',pending:'正在核对'};
    el('state').textContent=stateText[receipt.state]||receipt.state;
    el('reason').textContent=reasonText[receipt.reason]||receipt.reason||(receipt.source==='cache'?'来源：角色包内 MP4':'');
    el('parent').textContent=receipt.parent?receipt.parent.sourceId+' / '+receipt.parent.media.asset+' · PTS '+receipt.parent.pts.toFixed(4)+' s · 呈现序号 '+receipt.parent.seq:'无';
    el('hash').textContent=receipt.parent?.hash||'无';
    el('quality').textContent=quality.has(receipt.id)?qcSummary(quality.get(receipt.id)):'本次无解码候选。';
    makePacketLink(receipt);
  }
  function play(id,clip){
    ++post;cancelAnimationFrame(localDraw);
    playback={id,clip,started:now()};
    const currentPlay=playback;
    function paint(){
      if(playback!==currentPlay||document.hidden) return;
      const elapsed=now()-currentPlay.started;
      const target=Math.min(clip.frames.length-1,clip.firstNovelFrame+Math.floor(elapsed*clip.fps/1000));
      if(target!==currentPlay.presented){
        const frame=clip.frames[target];
        record(frame,id,frame.pts,'clip:'+target,false,{asset:clip.clip,kind:'decoded-video',frameIndex:target});
        currentPlay.presented=target;
        if(target===clip.frames.length-1) currentPlay.terminalAt=now();
        el('screen-status').textContent=names[clip.event]+'样片 · G'+target+' / G'+(clip.frames.length-1)+' · PTS '+frame.pts.toFixed(4)+' s';
      }
      if(target===clip.frames.length-1 && now()-currentPlay.terminalAt>=1000/clip.fps){
        record(anchor,id,clip.frames.length/clip.fps,'still',true,{asset:pack.portrait,kind:'approved-exit'});
        const end=player.finish(id);
        log(names[clip.event]+'样片已显示解码末帧及无损出口 · '+end.state);
        playback=null;display(end);
        localDraw=requestAnimationFrame(refreshTouch);
      }else{animation=requestAnimationFrame(paint);}
    }
    paint();
  }
  async function trigger(action){
    if(document.hidden||buttons[0].disabled) return;
    const id='event-'+(++orderNo)+'-'+action;
    latestEvent=id; pending=id; el('cancel').disabled=false;
    const receivedAt=now();
    const job=await player.request({id,action,occurredAt:receivedAt,receivedAt,ttlMs:pack.interruptRules?.eventTtlMs??1500});
    if(job.state!=='ready'){
      if(pending===id){pending='';el('cancel').disabled=true;}
      display(job);log(names[action]+' · '+(job.reason||job.state)+' · '+(job.parent?.sourceId||'无父帧'));return;
    }
    function attempt(){
      if(latestEvent!==id) return;
      const r=player.takeReady(id);
      if(!r){return;}
      if(r.state==='waiting-entry'||r.state==='pending'){requestAnimationFrame(attempt);return;}
      if(pending===id){pending='';el('cancel').disabled=true;}
      display(r);log(names[action]+' · '+(r.reason||r.state)+' · '+(r.parent?.sourceId||'无父帧'));
      if(r.state==='playing') play(id,r.clip);
    }
    // Keep ready and take separate presentation turns so cancellation / new input
    // can invalidate a result before it owns the screen.
    requestAnimationFrame(attempt);
  }
  buttons[0].onclick=()=>trigger('motion.shake');buttons[1].onclick=()=>trigger('voice.start');
  document.addEventListener('keydown',e=>{
    if(e.repeat||e.ctrlKey||e.altKey||e.metaKey) return;
    if(e.key.toLowerCase()==='s') trigger('motion.shake');
    if(e.key.toLowerCase()==='v') trigger('voice.start');
  });
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden){
      player.invalidate('background',{clearFrames:true});++post;playback=null;pending='';
      cancelAnimationFrame(animation);cancelAnimationFrame(localDraw);el('cancel').disabled=true;
      if(latestEvent){el('state').textContent='已切至后台';el('reason').textContent='回到页面后从静息开始';}
    }else{
      model.reset();player.setTouching(false);record(anchor,'local-idle',0,'still');refreshTouch();
    }
  });
}
start().catch(error=>{el('screen-status').textContent='无法载入 · '+error.message;el('state').textContent='载入失败';});
