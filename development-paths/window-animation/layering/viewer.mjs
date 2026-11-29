import {WindowTouchModel, bindWindowTouch} from '../touch.mjs';
import {loadLayerRig, createLayerRenderer, neutralOffsets, extremeOffsets} from './layer-renderer.mjs';

const el = id => document.getElementById(id);
const zones = {head:'头顶', left:'屏幕左脸', right:'屏幕右脸'};
const directions = {up:'↑ 上', left:'← 左', press:'按住', right:'右 →', reset:'回中', down:'↓ 下'};
const names = {background:'黑底', backHair:'后发', body:'身体', face:'脸底',
  cheekLeft:'左脸颊', cheekRight:'右脸颊', eyeWhiteLeft:'左眼白', irisLeft:'左虹膜', lashLeft:'左睫毛',
  eyeWhiteRight:'右眼白', irisRight:'右虹膜', lashRight:'右睫毛', frontHair:'前发', copperFringe:'铜色刘海',
  starClip:'星形发夹', sill:'窗沿', fingersLeft:'左手指', fingersRight:'右手指'};
const svgNS = 'http://www.w3.org/2000/svg';

function svg(type, attributes) {
  const node = document.createElementNS(svgNS,type);
  for (const [key,value] of Object.entries(attributes)) node.setAttribute(key,value);
  return node;
}

function button(label, handler) {
  const element = document.createElement('button');
  element.type='button';
  element.textContent=label;
  element.addEventListener('click',handler);
  return element;
}

function checkbox(id, label, handler) {
  const row = document.createElement('label'), input = document.createElement('input');
  row.className='checkbox';
  input.type='checkbox';
  input.checked=true;
  input.dataset.id=id;
  input.addEventListener('change',()=>handler(id,input.checked));
  row.append(input,document.createTextNode(label));
  return row;
}

async function start() {
  const params = new URLSearchParams(location.search);
  const manifestURL = new URL(params.get('bundle') || '../examples/apricot/layers/manifest.json',location.href);
  async function loadCharacter() {
    const explicit = params.get('character');
    const paths = explicit ? [explicit] : ['../character.json', '../manifest.json'];
    for (const path of paths) {
      const url = new URL(path, manifestURL);
      const response = await fetch(url);
      if (response.status === 404 && path !== paths.at(-1)) continue;
      if (!response.ok) throw Error('角色清单读取失败 · HTTP ' + response.status);
      const character = await response.json();
      if (character.schema !== 'luis.window-animation.v1') throw Error('角色清单版本不支持');
      return [character, url];
    }
  }
  const [rig,[character,characterURL]] = await Promise.all([loadLayerRig(manifestURL),loadCharacter()]);
  const canvas = el('actor'), draw = createLayerRenderer(canvas,rig);
  const {manifest,width,height} = rig;
  const layerIDs=rig.layers.map(layer=>layer.id), fillIDs=Array.from(rig.fillById.keys());
  const overlay = el('zone-overlay');
  overlay.setAttribute('viewBox','0 0 '+width+' '+height);
  el('window-wrap').style.aspectRatio=width+' / '+height;
  el('touch-link').href='../demo.html?'+new URLSearchParams({manifest:characterURL.href});
  const colors={head:'#ffcb60',left:'#61d5fb',right:'#ff84aa'};
  const touchZones=character.touchZones.map(zone=>{
    const [ax,ay]=manifest.anchors[zone.id], [l,t,r,b]=zone.rect, color=colors[zone.id];
    overlay.append(svg('rect',{x:l*width,y:t*height,width:(r-l)*width,height:(b-t)*height,
      fill:color,'fill-opacity':.19,stroke:color}));
    overlay.append(svg('circle',{cx:ax,cy:ay,r:5,fill:color}));
    return {...zone,anchor:[ax/width,ay/height]};
  });
  const model=new WindowTouchModel(touchZones,{touchReturnMs:character.interruptRules?.touchReturnMs??180,
    reducedMotion:matchMedia('(prefers-reduced-motion: reduce)').matches});
  let activeZone='head', activeDirection='reset', frame=0, gesture=false;
  let state={view:'composite',selected:layerIDs[0],offsets:neutralOffsets(),hiddenLayers:[],disabledFills:[]};
  const labelsFor=id=>names[id]??id;

  function report(message) {
    const text = message+' · '+(state.view==='composite' ?
      '显示 '+(layerIDs.length-state.hiddenLayers.length)+' / '+layerIDs.length+' 层' : (zones[state.selected]||labelsFor(state.selected)));
    if(el('caption').textContent!==text) el('caption').textContent=text;
  }

  function syncControls() {
    el('view').value=state.view;
    el('selection-row').hidden=state.view==='composite';
    const optionIds=state.view==='weight'?Object.keys(zones):state.view.startsWith('fill')?fillIDs:layerIDs;
    const options=el('selected');
    if(options.dataset.kind!==state.view){
      options.replaceChildren(...optionIds.map(id=>new Option(state.view==='weight'?zones[id]:labelsFor(id),id)));
      options.dataset.kind=state.view;
    }
    if(!optionIds.includes(state.selected)) state.selected=optionIds[0];
    options.value=state.selected;
    const fillMode=state.view==='fill'||state.view==='fill-mask';
    el('fill-row').hidden=!fillMode;
    if(fillMode){
      const list=el('fill-mask');
      const fields=rig.fillById.get(state.selected)??[];
      if(list.dataset.layer!==state.selected){
        list.replaceChildren(new Option('该层全部补底',''),...fields.map(f=>new Option(labelsFor(f.occluder)+' 下方',f.filename)));
        list.dataset.layer=state.selected;
      }
      if(!fields.some(f=>f.filename===state.fillMask)) state.fillMask='';
      list.value=state.fillMask;
    }
    for(const b of el('zones').children) b.setAttribute('aria-pressed',String(b.dataset.zone===activeZone));
    for(const b of el('pose-buttons').children) b.setAttribute('aria-pressed',String(b.dataset.direction===activeDirection));
    for(const input of el('layer-list').querySelectorAll('input')) input.checked=!state.hiddenLayers.includes(input.dataset.id);
    for(const input of el('fill-list').querySelectorAll('input')) input.checked=!state.disabledFills.includes(input.dataset.id);
    el('peel').setAttribute('aria-pressed',String(['frontHair','copperFringe','starClip'].every(id=>state.hiddenLayers.includes(id))));
  }
  function redraw(message) {
    syncControls();
    draw(state);
    report(message);
  }
  function stopGesture() {
    cancelAnimationFrame(frame);
    model.reset();
    gesture=false;
  }
  function pose(zone,direction) {
    stopGesture();
    activeZone=zone;
    activeDirection=direction;
    state.offsets=direction==='reset'?neutralOffsets():extremeOffsets(zone,direction);
    redraw(direction==='reset'?'已回中':zones[zone]+' · '+directions[direction]);
    return structuredClone(state.offsets);
  }
  function reset() {
    stopGesture();
    activeDirection='reset';
    state={view:'composite',selected:layerIDs[0],offsets:neutralOffsets(),hiddenLayers:[],disabledFills:[]};
    redraw('静息');
  }
  function setVisible(key,id,show) {
    const changed = new Set(state[key]);
    if(show) changed.delete(id);
    else changed.add(id);
    state[key]=[...changed];
    redraw('已更新可见部件');
  }
  function touchFrame() {
    const sample=model.sample(performance.now());
    if(!sample.contact&&!gesture&&!sample.transitioning) return;
    gesture=Boolean(sample.contact||sample.transitioning);
    if(sample.contact?.zone) activeZone=sample.contact.zone;
    activeDirection=sample.phase==='idle'?'reset':'';
    state.offsets=Object.fromEntries(Object.entries(sample.offsets).map(([id,p])=>[id,[p.x*width,p.y*height]]));
    draw(state);
    const label={idle:'静息',outside:'起点在空区',release:'回弹',press:'按住',drag:'滑动'}[sample.phase];
    report((sample.zone?zones[sample.zone]+' · ':'')+label);
    for(const b of el('pose-buttons').children) b.setAttribute('aria-pressed',String(b.dataset.direction===activeDirection));
    for(const b of el('zones').children) b.setAttribute('aria-pressed',String(b.dataset.zone===activeZone));
    cancelAnimationFrame(frame);
    if(sample.transitioning) frame=requestAnimationFrame(touchFrame);
  }
  bindWindowTouch(canvas,model,touchFrame);
  for(const [id,label] of Object.entries(zones)){
    const b=button(label,()=>pose(id,'press')); b.dataset.zone=id;el('zones').append(b);
  }
  for(const [id,label] of Object.entries(directions)){
    const b=button(label,()=>pose(activeZone,id)); b.dataset.direction=id;el('pose-buttons').append(b);
  }
  for(const id of layerIDs.toReversed()) el('layer-list').append(checkbox(id,labelsFor(id),(id,show)=>setVisible('hiddenLayers',id,show)));
  for(const id of fillIDs) el('fill-list').append(checkbox(id,labelsFor(id),(id,show)=>setVisible('disabledFills',id,show)));
  el('view').addEventListener('change',()=>{state.view=el('view').value;redraw(el('view').selectedOptions[0].text);});
  el('selected').addEventListener('change',()=>{state.selected=el('selected').value;redraw('素材检查');});
  el('fill-mask').addEventListener('change',()=>{state.fillMask=el('fill-mask').value;redraw('查看指定遮挡下的补底');});
  el('zones-visible').addEventListener('change',()=>{overlay.toggleAttribute('hidden',!el('zones-visible').checked);});
  el('peel').addEventListener('click',()=>{
    const veil=['frontHair','copperFringe','starClip'].filter(id=>layerIDs.includes(id));
    const hidden=new Set(state.hiddenLayers), replace=veil.every(id=>hidden.has(id));
    for(const id of veil) {if(replace) hidden.delete(id);else hidden.add(id);}
    state.hiddenLayers=[...hidden];state.view='composite';
    redraw(replace?'已盖回前发与发夹':'已剥开前发与发夹');
  });
  el('restore').addEventListener('click',reset);
  el('actions').disabled=false;
  el('inspection').disabled=false;
  reset();
  // Allows the acceptance runner to use the same compositor, poses and asset
  // toggles that the artist uses in this page, then read the clean canvas.
  window.layerViewer=Object.freeze({
    manifest, pose, reset,
    get offsets(){return structuredClone(state.offsets);},
    render({view='composite',selected=layerIDs[0],offsets={},hiddenLayers=[],disabledFills=[],fillMask=''}={}){
      stopGesture();
      activeDirection='';
      state={view,selected,fillMask,offsets:{...neutralOffsets(),...structuredClone(offsets)},
        hiddenLayers:[...new Set(hiddenLayers)],disabledFills:[...new Set(disabledFills)]};
      redraw('检验姿势');
      return structuredClone(state.offsets);
    },
  });
}
start().catch(error=>{el('caption').textContent='分层预览未载入 · '+error.message;});
