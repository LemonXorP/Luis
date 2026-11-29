import { WindowTouchModel, bindWindowTouch, createCharacterTouchRenderer } from './touch.mjs';

const surface = document.querySelector('#surface');
const canvas = document.querySelector('#actor');
const guides = document.querySelector('#guides');
const zonesLayer = document.querySelector('#zones');
const trace = document.querySelector('#trace');
const state = document.querySelector('#state');
const metrics = document.querySelector('#metrics');
const choices = document.querySelector('#choices');
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const labels = {
  head: {name:'头顶', press:'手按在头上', drag:'摸摸头', color:'#50d9c3'},
  left: {name:'左脸', press:'戳住左脸', drag:'揉揉左脸', color:'#ffae73'},
  right: {name:'右脸', press:'戳住右脸', drag:'揉揉右脸', color:'#b5a7ff'},
};

function graphic(tag, attrs) {
  const el = document.createElementNS('http://www.w3.org/2000/svg',tag);
  for (const [k,v] of Object.entries(attrs)) el.setAttribute(k,v);
  return el;
}

async function main() {
  const param = new URLSearchParams(location.search).get('manifest');
  const manifestUrl = new URL(param || './example/character.json',location.href);
  if (param) document.querySelector('#continuation-link').href='./continuation.html?'+new URLSearchParams({manifest:param});
  const response = await fetch(manifestUrl);
  if (!response.ok) throw new Error('无法载入角色清单');
  const config = await response.json();
  const {width:w, height:h} = config.canvas ?? {};
  if (config.schema !== 'luis.window-animation.v1' || !Number.isSafeInteger(w) || w < 1 ||
      !Number.isSafeInteger(h) || h < 1 || typeof config.portrait !== 'string') throw new Error('角色清单格式无效');
  const model = new WindowTouchModel(config.touchZones, {
    reducedMotion:reduced.matches, touchReturnMs:config.interruptRules?.touchReturnMs,
  });
  const image = new Image();
  image.crossOrigin = 'anonymous';
  image.src = new URL(config.portrait,response.url).href;
  await image.decode();
  canvas.width=w; canvas.height=h; surface.style.aspectRatio=w+'/'+h;
  // SVG labels stay legible when an equivalent role ships at a higher resolution.
  const vh=570*h/w;
  guides.setAttribute('viewBox','0 0 570 '+vh);
  const draw=await createCharacterTouchRenderer(canvas,image,config,response.url);
  const ordered=['head','left','right'].map(id=>model.zones.find(zone=>zone.id===id));
  let selected=ordered[0], frame=0, sequence=0, traceOwner=null, trail=[];
  const keyOwner='keyboard';
  function select(zone) {
    selected=zone;
    for (const b of choices.children) b.setAttribute('aria-pressed',String(b.dataset.id===zone.id));
  }
  for (const [index,zone] of ordered.entries()) {
    const {name,color}=labels[zone.id], [l,t,r,b]=zone.rect, [u,v]=zone.anchor;
    const g=graphic('g', {'data-zone':zone.id,style:'--accent:'+color});
    const mx=(l+r)/2, my=(t+b)/2;
    g.append(graphic('rect',{class:'area',x:l*570,y:t*vh,width:(r-l)*570,height:(b-t)*vh}));
    g.append(graphic('line',{class:'leader',x1:(mx*.45+u*.55)*570,y1:(my*.45+v*.55)*vh,x2:u*570,y2:v*vh}));
    g.append(graphic('circle',{class:'target',cx:u*570,cy:v*vh,r:5.5}));
    const label=graphic('text',{x:mx*570,y:(t+.28*(b-t))*vh,'text-anchor':'middle'});
    label.textContent=name; g.append(label); zonesLayer.append(g);
    const button=document.createElement('button');
    button.type='button'; button.dataset.id=zone.id; button.textContent=(index+1)+' · '+name;
    button.addEventListener('click',()=>{if(!model.contact){select(zone);surface.focus({preventScroll:true});}});
    choices.append(button);
  }
  select(selected);
  document.querySelector('#guides-toggle').addEventListener('click',e=>{
    const shown=e.currentTarget.getAttribute('aria-pressed')!=='true';
    e.currentTarget.setAttribute('aria-pressed',String(shown));zonesLayer.toggleAttribute('hidden',!shown);
  });

  function drawTrace(c) {
    if (!c?.zone) { trace.setAttribute('hidden',''); traceOwner=null; trail=[]; return; }
    if (traceOwner!==c) {traceOwner=c; trail=[];}
    const u=c.u+(c.x-c.originX)/c.width, v=c.v+(c.y-c.originY)/c.height;
    const x=Math.max(0,Math.min(1,u))*570,y=Math.max(0,Math.min(1,v))*vh;
    const last=trail.at(-1);
    if (!last || x!==last[0]||y!==last[1]) trail.push([x,y]);
    if(trail.length>80)trail.splice(1,1);
    trace.querySelector('path').setAttribute('d',trail.map(([a,b],i)=>(i?'L':'M')+a+' '+b).join(' '));
    const dot=trace.querySelector('circle');dot.setAttribute('cx',x);dot.setAttribute('cy',y);
    trace.removeAttribute('hidden');
  }
  function render() {
    cancelAnimationFrame(frame);
    const now=performance.now();
    const sample=model.sample(now), c=sample.contact;
    const changed=draw(sample.offsets);
    const fallback={idle:'静息',outside:'空区 · 本次接触无动作',release:'松开 · 回位'};
    const message=labels[sample.zone]?.[sample.phase] ?? fallback[sample.phase];
    if (state.textContent!==message) state.textContent=message;
    surface.dataset.phase=sample.phase;
    surface.dataset.zone=sample.zone||'';
    metrics.textContent=c?'起点 ('+c.u.toFixed(3)+', '+c.v.toFixed(3)+') · 位移 '+c.distance.toFixed(1)+' / '+c.threshold.toFixed(1)+' CSS px'
      : sample.phase==='release'?'约 '+model.touchReturnMs+' ms 回到静息姿势':'等待触点';
    for(const g of zonesLayer.children)g.dataset.active=String(g.dataset.zone===sample.zone);
    drawTrace(c);
    // Consumers can copy the clean actor canvas synchronously after this event.
    // The timestamp marks the application draw, not physical display scanout.
    if (changed) canvas.dispatchEvent(new CustomEvent('window-animation:drawn',
      {detail:{sequence:++sequence,drawnAtMs:performance.now(),phase:sample.phase,zone:sample.zone}}));
    frame=sample.transitioning?requestAnimationFrame(render):0;
  }
  bindWindowTouch(surface,model,render);
  reduced.addEventListener('change',()=>{model.reducedMotion=reduced.matches;render();});
  const arrows={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};
  surface.addEventListener('keydown',e=>{
    if (/^[123]$/.test(e.key) && !model.contact) { e.preventDefault();select(ordered[Number(e.key)-1]);return; }
    if (e.code==='Space') {
      e.preventDefault();if(e.repeat||model.contact)return;
      const rect=surface.getBoundingClientRect(),[l,t,r,b]=selected.rect;
      model.down(keyOwner,rect.left+rect.width*(l+r)/2,rect.top+rect.height*(t+b)/2,rect,performance.now());
      render();return;
    }
    const c=model.contact;
    if(c?.id===keyOwner && arrows[e.key]){
      e.preventDefault();const [dx,dy]=arrows[e.key];
      model.move(keyOwner,c.x+dx*(c.threshold+3),c.y+dy*(c.threshold+3));render();
    }
  });
  function releaseKey(){if(model.up(keyOwner,performance.now()))render();}
  window.addEventListener('keyup',e=>{if(e.code==='Space'&&model.contact?.id===keyOwner){e.preventDefault();releaseKey();}});
  surface.addEventListener('blur',releaseKey);
  render();surface.dataset.ready='true';
}
main().catch(error=>{ state.textContent='角色载入失败';metrics.textContent=error.message; });
