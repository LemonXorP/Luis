import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dragThreshold, hitZone, validateTouchZones, WindowTouchModel} from './touch.mjs';

const {touchZones:zones} = JSON.parse(readFileSync(new URL('./example/character.json',import.meta.url)));
const rect = {left:0, top:0, width:200, height:200};
const neutral = {head:{x:0,y:0},left:{x:0,y:0},right:{x:0,y:0}};

test('示例三区包含边线，空区不命中，两个闭区间不能共用一条边', () => {
  for (const [u,v,id] of [[.16,0,'head'],[.84,.30,'head'],[0,.47,'left'],[.27,.84,'left'],
    [.73,.47,'right'],[1,.84,'right'],[.271,.84,null],[.5,.7,null],[.2,.90,null]]) {
    assert.equal(hitZone(zones,u,v),id);
  }
  const invalid=structuredClone(zones);
  invalid.find(z=>z.id==='left').rect[1]=.30;
  assert.throws(()=>validateTouchZones(invalid),/重叠/);
});

test('位移阈值使用 CSS 短边；短点或长按均可直接变滑动', () => {
  assert.equal(dragThreshold(80,90),5);
  assert.equal(dragThreshold(570,475),12);
  assert.equal(dragThreshold(200,200),7);
  for (const hold of [0,30000]) {
    const m=new WindowTouchModel(zones);
    m.down('finger',26,135,rect,0);
    assert.equal(m.sample(hold).phase,'press');
    m.move('finger',32.99,135);
    assert.equal(m.sample(hold).phase,'press');
    m.move('finger',33,135);
    assert.equal(m.sample(hold).phase,'drag');
    m.move('finger',25,135);
    assert.equal(m.sample(hold+1000).phase,'drag');
  }
});

test('起点锁区，第二指不能接管，越界或跨到另一脸继续处理首指', () => {
  const m=new WindowTouchModel(zones);
  assert.equal(m.down(1,23,130,rect,0),true);
  assert.equal(m.down(2,177,130,rect,1),false);
  assert.equal(m.move(2,190,130),false);
  assert.equal(m.up(2,2),false);
  m.move(1,230,126);
  const drag=m.sample(10);
  assert.equal(drag.zone,'left');
  assert.equal(drag.phase,'drag');
  assert.deepEqual(drag.offsets.right,neutral.right);
  m.up(1,20);
  m.down(3,100,140,rect,220);
  m.move(3,176,140);
  assert.equal(m.sample(230).phase,'outside');
  assert.deepEqual(m.sample(230).offsets,neutral);
});

test('回弹中换侧从当前姿势接续，旧释放不会盖掉新动作', () => {
  const m=new WindowTouchModel(zones);
  m.down(1,22,130,rect,0);
  m.move(1,48,131);
  m.up(1,20);
  const midway=m.sample(50);
  assert.equal(midway.phase,'release');
  assert.ok(midway.offsets.left.x>0);
  m.down(2,174,130,rect,50);
  assert.deepEqual(m.sample(50).offsets,midway.offsets);
  const handed=m.sample(140);
  assert.equal(handed.phase,'press');
  assert.equal(handed.zone,'right');
  assert.deepEqual(handed.offsets.left,neutral.left);
  assert.ok(handed.offsets.right.x<0);
  assert.equal(m.sample(240).phase,'press');
  m.up(2,260);
  assert.equal(m.sample(439).phase,'release');
  assert.equal(m.sample(440).phase,'idle');
  assert.deepEqual(m.sample(440).offsets,neutral);
});

test('减少动态效果立即回位；角色包也可以设置回位时长', () => {
  const m=new WindowTouchModel(zones,{reducedMotion:true});
  m.down(1,95,26,rect,0);
  m.up(1,15);
  assert.deepEqual(m.sample(15).offsets,neutral);
  assert.equal(m.sample(15).phase,'idle');
  const custom=new WindowTouchModel(zones,{touchReturnMs:60});
  custom.down(1,95,26,rect,0);
  custom.up(1,15);
  assert.equal(custom.sample(74).phase,'release');
  assert.equal(custom.sample(75).phase,'idle');
});
