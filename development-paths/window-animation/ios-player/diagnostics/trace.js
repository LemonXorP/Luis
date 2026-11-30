// Included only in an isolated diagnostic build. The marker is outside the artwork.
function createFrameTrace(pixels) {
  const marker = document.createElement('canvas');
  marker.width = 18 * 8;
  marker.height = 8;
  Object.assign(marker.style, {position:'fixed', left:'8px', top:'4px', width:'144px', height:'8px',
    zIndex:'2147483647', pointerEvents:'none', imageRendering:'pixelated'});
  document.body.append(marker);
  const pen = marker.getContext('2d', {alpha:false});
  const output = document.createElement('span');
  output.setAttribute('role','img');
  Object.assign(output.style,{position:'fixed',width:'1px',height:'1px',clipPath:'inset(50%)'});
  document.body.append(output);
  const label = text => output.setAttribute('aria-label','trace-'+text);
  const box = node => {const r=node.getBoundingClientRect();return [r.x,r.y,r.width,r.height];};
  const files = [], frames = [], events = [];
  const copy = document.createElement('canvas');
  copy.width=570; copy.height=475;
  const context = pixels ? copy.getContext('2d',{willReadFrequently:true}) : null;
  let sourceId = 0, upCount = 0, flushing = false;
  function mark(id) {
    pen.fillStyle='black'; pen.fillRect(0,0,144,8);
    const bits=Array.from({length:12},(_,i)=>(id>>i)&1);
    const cells = [1,0,1,0,...bits,bits.reduce((a,b)=>a^b,0),1];
    pen.fillStyle='white';
    cells.forEach((b,i)=>{if(b)pen.fillRect(i*8,0,8,8);});
  }
  const send = m => window.webkit.messageHandlers.traceFile.postMessage(m);
  async function flush() {
    if (flushing) return;
    flushing = true;
    const art = document.querySelector('#art'), character=document.querySelector('#character');
    const trace = {version:1, pixels, renderer:window.traceRendererInfo, vtuber:document.querySelector('#vtuber')?.checked??null, backend:character.dataset.renderer??"canvas2d", fallbackReason:character.dataset.fallbackReason??null, timeOrigin:performance.timeOrigin, frames, events, dispatches:traceDispatch,
      marker:{rect:box(marker),cells:18,description:'1010, 12-bit ID LSB first, XOR parity, 1'},
      viewport:{width:innerWidth,height:innerHeight,dpr:devicePixelRatio,art:box(art),character:box(character)}};
    try {
      for (const {id,rgba} of files) {
        context.putImageData(rgba,0,0);
        await send({name:'frames/'+String(id).padStart(5,'0')+'.png', base64:copy.toDataURL('image/png').split(',')[1]});
      }
      await send({name:'trace.json', json:trace});
      label('complete');
    } catch (error) {label('error '+error);}
  }
  for (const type of ['pointerdown','pointermove','pointerup','pointercancel']) {
    document.addEventListener(type,e=>{
      if(flushing || !document.querySelector('#stage')?.contains(e.target))return;
      const samples=e.getCoalescedEvents?.() ?? [];
      events.push({type,tMs:performance.now(),eventMs:e.timeStamp,x:e.clientX,y:e.clientY,pointerId:e.pointerId,
        coalesced:samples.map(v=>[v.timeStamp,v.clientX,v.clientY])});
      if(type==='pointerup'||type==='pointercancel') {
        upCount++;
        if(upCount===3)setTimeout(flush,900);
      }
    },{capture:true,passive:true});
  }
  return function record({now, start, drawStart, drawEnd, changed, frame, view, pose, zone, character}) {
    if(flushing)return;
    const id=frames.length+1;
    const beforeCapture = performance.now();
    if(changed) {
      sourceId = id;
      if(pixels) {
        context.clearRect(0,0,570,475);
        context.drawImage(character,0,0);
        files.push({id,rgba:context.getImageData(0,0,570,475)});
      }
    }
    const afterCapture = performance.now();
    mark(id);
    frames.push({id,sourceId,rafMs:now,startMs:start,drawStartMs:drawStart,drawEndMs:drawEnd,
      phase:frame.phase,zone:zone||null,changed,view,offsets:frame.offsets,dynamics:frame.dynamics,
      pointer:frame.pointer??null, skull:pose.byId.get('skull').skin,
      captureMs:afterCapture-beforeCapture,endMs:performance.now(),
      png:pixels?'frames/'+String(sourceId).padStart(5,'0')+'.png':null});
    if(id===1)label('ready');
  };
}
