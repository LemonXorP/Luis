import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {bindWindowTouch} from '../touch.mjs';
import {CharacterTouchModel, sampleClip} from './gesture.mjs';

const {touchZones}=JSON.parse(readFileSync(new URL('../examples/apricot/character.json',import.meta.url)));
const rect={left:0,top:0,width:240,height:200};
const model=options=>new CharacterTouchModel(touchZones,options);
const local=(frame,id,axis)=>frame.offsets[id][axis]*(axis==='x'?570:475);
const close=(a,b,tolerance=1e-8)=>assert.ok(Math.abs(a-b)<tolerance,`${a} vs ${b}`);

test('contact spreads to crown, body, then hair tip, with a stable held pose',()=>{
  const m=model(); m.down(1,120,24,rect,100);
  const start=m.sample(100), rising=m.sample(136), end=m.sample(300);
  assert.equal(start.phase,'press'); close(local(start,'head','y'),0);
  assert.equal(start.dynamics.pressure.head,0);
  close(rising.dynamics.pressure.head,.5);
  const top=local(rising,'head','y'), neck=rising.dynamics.body.head.y*475, tip=local(rising,'fringe','y');
  assert.ok(top>neck && neck>tip && tip>0);
  close(local(end,'head','y'),9); close(local(end,'fringe','y'),9);
  assert.equal(end.dynamics.pressure.head,1);
  assert.deepEqual(m.sample(1000),end);
  m.up(1,1000);
  const released=m.sample(1090);
  const topRemaining=local(released,'head','y'), bodyRemaining=released.dynamics.body.head.y*475;
  const tipRemaining=local(released,'fringe','y');
  assert.ok(topRemaining<bodyRemaining && bodyRemaining<tipRemaining && tipRemaining<9);
  assert.equal(m.sample(1180).phase,'idle');
});

test('reversals and retouch preserve the current position and finite launch velocity',()=>{
  const m=model(); m.down(1,30,130,rect,0); m.move(1,62,130,200);
  const eps=.001;
  const before=local(m.sample(235-eps),'left','x'), at=local(m.sample(235),'left','x');
  m.up(1,235);
  close(local(m.sample(235),'left','x'),at);
  close((local(m.sample(235+eps),'left','x')-at)/eps,(at-before)/eps,.0003);
  const left=local(m.sample(260),'left','x');
  m.down(2,210,130,rect,260);
  close(local(m.sample(260),'left','x'),left);
  close(local(m.sample(260),'right','x'),0);
  m.move(2,179,130,310);
  m.move(2,220,130,350);
  assert.equal(m.sample(350).dynamics.pressure.right,1);
  m.up(2,390);
  const neutral=m.sample(570);
  assert.equal(neutral.phase,'idle');
  assert.equal(neutral.transitioning,false);
  for(const p of Object.values(neutral.offsets)) assert.deepEqual(p,{x:0,y:0});
});

test('reading extra frames cannot change a timestamped manual trajectory',()=>{
  function run(hz) {
    const m=model();
    const events=[[100,'down',30,130],[230,'move',54,129],[270,'move',60,123],[295,'move',46,128],[310,'up']];
    const common=[]; let next=0;
    for(let i=0;i<=hz/2;i++){
      const t=i*1000/hz;
      while(next<events.length && events[next][0]<=t){
        const [at,kind,x,y]=events[next++];
        if(kind==='down') m.down(1,x,y,rect,at);
        else if(kind==='up') m.up(1,at);
        else m.move(1,x,y,at);
      }
      const f=m.sample(t);
      if(i%(hz/30)===0) common.push([f.offsets,f.dynamics]);
    }
    return common;
  }
  assert.deepEqual(run(30),run(60));
  assert.deepEqual(run(30),run(120));
});

test('seeking a clip backwards matches sequential playback and manual interruption inherits its pose',()=>{
  const input=structuredClone(touchZones);
  const initial=sampleClip('full',3431,input);
  for(let t=3900;t<7000;t+=83) sampleClip('full',t,input);
  const after=sampleClip('full',3431,input);
  assert.deepEqual(initial.offsets,after.offsets); assert.deepEqual(initial.dynamics,after.dynamics);
  const m=model(); m.adopt(after); m.down(1,120,23,rect,12000);
  for(const z of ['head','left','right','fringe']){
    close(m.sample(12000).offsets[z].x,after.offsets[z].x);
    close(m.sample(12000).offsets[z].y,after.offsets[z].y);
  }
  close(m.sample(12000).dynamics.pressure.left,after.dynamics.pressure.left);
  assert.ok(m.sample(12080).dynamics.pressure.head>.99);
});

test('reduced motion skips lag and returns immediately; outside contact stays neutral',()=>{
  const m=model({reducedMotion:true}); m.down(1,30,130,rect,0);
  close(local(m.sample(0),'left','x'),10); assert.equal(m.sample(0).dynamics.pressure.left,1);
  m.up(1,12); assert.equal(m.sample(12).phase,'idle');
  m.reducedMotion=false; m.down(2,120,103,rect,150);
  m.move(2,35,125,210);
  const outside=m.sample(250);
  assert.equal(outside.phase,'outside'); assert.ok(Object.values(outside.dynamics.pressure).every(v=>v===0));
});

test('direct hit areas preserve dimensions from DOMRect prototype accessors',()=>{
  const proto = Object.create(null);
  for (const key of ['left','top','width','height']) {
    Object.defineProperty(proto,key,{get:()=>rect[key]});
  }
  const bounds = Object.create(proto);
  assert.deepEqual({...bounds},{});
  for(const [zone,x,y] of [['head',274,145],['left',221,326],['right',357,326]]) {
    const m=model();
    m.down(1,x*rect.width/570,y*rect.height/475,bounds,100);
    assert.equal(m.sample(100).zone,zone);
    assert.equal(m.contact.threshold,7);
  }
});

test('the pointer binder preserves timing across a coalesced reversal and bounds invalid samples',()=>{
  // Use a browser-shaped event target with an independently offset event clock.
  const win = new EventTarget(), surface = new EventTarget();
  surface.getBoundingClientRect = () => rect;
  const prior = new Map();
  let now = 100;
  const globals = {window:win, document:new EventTarget(), performance:{now:()=>now}, cancelAnimationFrame:()=>{}};
  for (const [name,value] of Object.entries(globals)) {
    prior.set(name,Object.getOwnPropertyDescriptor(globalThis,name));
    Object.defineProperty(globalThis,name,{configurable:true,value});
  }
  const emit=(target,type,extra)=>{
    const event=new Event(type,{cancelable:true});
    for(const [key,value] of Object.entries({pointerId:1,pointerType:'mouse',isPrimary:true,button:0,...extra})) {
      Object.defineProperty(event,key,{value});
    }
    target.dispatchEvent(event);
  };
  const m=model(), input=[];
  const stage = {
    down:(...args)=>m.down(...args),
    move:(id,x,y,at)=>{input.push([x,at]);return m.move(id,x,y,at);},
    up:(...args)=>m.up(...args), reset:()=>m.reset(),
  };
  let unbind;
  try {
    unbind=bindWindowTouch(surface,stage,()=>{});
    emit(surface,'pointerdown',{clientX:30,clientY:130,timeStamp:100100});
    now=160;
    const samples=[[30,99900],[54,100125],[60,100140],[45,100132],[40,NaN],[36,100201]];
    emit(win,'pointermove',{clientX:30,clientY:130,timeStamp:100160,
      getCoalescedEvents:()=>samples.map(([clientX,timeStamp])=>({clientX,timeStamp,clientY:130}))});
    assert.deepEqual(input,[[30,100],[54,125],[60,140],[45,140],[40,140],[36,140],[30,160]]);
    const scalar=model(); scalar.down(1,30,130,rect,100);
    for(const [x,at] of input) scalar.move(1,x,130,at);
    assert.deepEqual(m.sample(165).offsets,scalar.sample(165).offsets);
    assert.equal(m.sample(165).phase,'drag');
    now=174;
    emit(win,'pointermove',{clientX:29,clientY:130,timeStamp:100174});
    assert.deepEqual(input.at(-1),[29,174]);
  } finally {
    unbind?.();
    for(const [name,descriptor] of prior) {
      if (descriptor) Object.defineProperty(globalThis,name,descriptor);
      else delete globalThis[name];
    }
  }
});

test('a settled slow stroke starts at small travel and keeps the original limit',()=>{
  for(const [zone,x,y,sign] of [['head',120,52,1],['left',92,136,1],['right',151,136,-1]]) {
    const m=model(); m.down(1,x,y,rect,0);
    const held=m.sample(400);
    const base=local(held,zone,'x');
    m.move(1,x+sign*.8,y,500);
    m.move(1,x+sign*1.6,y,516);
    assert.equal(m.sample(516).phase,'press');
    m.move(1,x+sign*2.6,y,533);
    assert.equal(m.sample(533).phase,'drag');
    close(local(m.sample(533),zone,'x'),base);
    assert.ok((local(m.sample(650),zone,'x')-base)*sign>0);
    assert.ok(Math.abs(local(m.sample(650),zone,'x')-base)<.6);
    m.move(1,x+sign*38,y,700);
    const immediate=model();immediate.down(1,x,y,rect,0);immediate.move(1,x+sign*38,y,10);
    close(local(m.sample(890),zone,'x'),local(immediate.sample(890),zone,'x'));
    m.move(1,x-sign*28,y,900);
    close(local(m.sample(900),zone,'x'),local(m.sample(899.99),zone,'x'),.01);
    m.up(1,930);
    assert.equal(m.sample(1110).phase,'idle');
    close(local(m.sample(1110),zone,'x'),0);
  }
});

test('rest, jitter, duplicate events, and a stalled direction do not promote a held press',()=>{
  const m=model();m.down(1,92,136,rect,0);
  const base=local(m.sample(400),'left','x');
  for(let t=410;t<=1210;t+=10) {
    const d=t%20===0?1:-1;
    m.move(1,92+d,136-d,t);
    assert.equal(m.sample(t).phase,'press');
    close(local(m.sample(t),'left','x'),base);
  }
  m.move(1,95.1,136,1500);
  for(let t=1510;t<=2000;t+=10)m.move(1,95.1,136,t);
  assert.equal(m.sample(2000).phase,'press');
  m.move(1,95.2,136,2002);
  assert.equal(m.sample(2110).phase,'press');
  m.up(1,2110);
  assert.equal(m.sample(2290).phase,'idle');
});

test('only the character opts into early slow travel; shared window retains threshold with event timestamps',async()=>{
  const {WindowTouchModel}=await import('../touch.mjs');
  const m=new WindowTouchModel(touchZones,{reducedMotion:true});
  m.down(1,30,130,rect,0);
  for(let i=1;i<=6;i++)m.move(1,30+i,130,400+i*32);
  assert.equal(m.sample(680).phase,'press');
  m.move(1,38,130,710);
  assert.equal(m.sample(710).phase,'drag');
  const quick=model();quick.down(1,30,130,rect,0);
  for(let i=1;i<=3;i++)quick.move(1,30+i,130,20*i);
  assert.equal(quick.sample(80).phase,'press');
});
