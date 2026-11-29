// Measure sampling geometry of the shipped rig. Read the same canvas layers the user sees.
import {createHash} from 'node:crypto';
import {readFile, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {WindowTouchModel} from '../../../touch.mjs';
import {extremeOffsets} from '../../../layering/layer-renderer.mjs';

const {chromium} = createRequire(import.meta.url)(process.env.LUIS_PLAYWRIGHT_MODULE || 'playwright');
const root = new URL('../../../', import.meta.url);
const bundle = new URL('examples/apricot/layers/manifest.json',root);
const character = JSON.parse(await readFile(new URL('examples/apricot/character.json',root)));
const rig = JSON.parse(await readFile(bundle));
const cssBox = {left:0,top:0,width:240,height:200};
const poses = [];
for (const {id:zone,rect} of character.touchZones) {
  const [l,t,r,b] = rect;
  const x = (l+r)*cssBox.width/2, y = (t+b)*cssBox.height/2;
  const direction = zone === 'right' ? -1 : 1;
  const model = new WindowTouchModel(character.touchZones);
  model.down(1,x,y,cssBox,0);
  poses.push({zone,name:'neutral',offset:[0,0]});
  for (const drag of [0,15,30]) {
    model.move(1,x+direction*drag,y);
    const {offsets} = model.sample(1);
    poses.push({zone,name:drag ? 'drag-'+drag : 'press',offset:[offsets[zone].x*rig.canvas.width,offsets[zone].y*rig.canvas.height]});
  }
  for (const name of ['left','right','up','down','left-up','left-down','right-up','right-down']) {
    const [h,v] = name.split('-');
    const offset = extremeOffsets(zone,h)[zone];
    if (v) offset[1] = extremeOffsets(zone,v)[zone][1];
    poses.push({zone,name:'limit-'+name,offset});
  }
}

const browser = await chromium.launch({executablePath:process.env.LUIS_CHROME_PATH || undefined});
const sampleRoot = 'http://localhost/';
const mime = {html:'text/html',js:'text/javascript',mjs:'text/javascript',json:'application/json',png:'image/png',css:'text/css'};
const browserVersion=browser.version();
let result;
try {
  const page = await browser.newPage();
  // No listening server or external network needed. Serve the unmodified production entry point.
  await page.route('**/*',async route=>{
    const url = new URL(route.request().url());
    if (url.origin !== new URL(sampleRoot).origin) return route.abort();
    const resource = new URL(url.pathname.slice(1),root);
    if (!resource.href.startsWith(root.href)) return route.abort();
    await route.fulfill({path:fileURLToPath(resource),contentType:mime[resource.pathname.split('.').at(-1)]});
  });
  await page.goto(sampleRoot+'layering/index.html');
  await page.waitForFunction(()=>Boolean(window.layerViewer));
  result = await page.evaluate(async ({poses})=>{
    const viewer=window.layerViewer, rig=viewer.manifest;
    const {width,height}=rig.canvas;
    const canvas=document.querySelector('#actor');
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    const pixels=()=>ctx.getImageData(0,0,width,height).data;
    const zones=['head','left','right'];
    function channel(options,c) {
      viewer.render(options);
      const data=pixels(), result=new Uint8Array(width*height);
      for (let p=0;p<result.length;p++) result[p]=data[4*p+c];
      return result;
    }
    const weights=Object.fromEntries(zones.map(zone=>[zone,channel({view:'weight',selected:zone},0)]));
    const restingAlpha=rig.layers.map(layer=>channel({view:'layer',selected:layer.id},3));
    function coverage(zone,offsets) {
      const out=new Float32Array(width*height);
      for (const [i,layer] of rig.layers.entries()) {
        const moving=layer.driver===zone;
        const alpha=moving ? channel({view:'layer',selected:layer.id,offsets},3) : restingAlpha[i];
        for (let p=0;p<out.length;p++) {
          const a=alpha[p]/255;
          out[p]=out[p]*(1-a)+(moving?a:0);
        }
      }
      return out;
    }
    const sheet=document.createElement('canvas');
    sheet.width=750; sheet.height=446;
    const pen=sheet.getContext('2d');
    pen.fillStyle='#f5f3ec';pen.fillRect(0,0,sheet.width,sheet.height);
    pen.fillStyle='#2c3232';pen.font='17px sans-serif';
    pen.fillText('左颊 · 在 240 × 200 CSS px 的窗口向面心拖动 30 CSS px',12,27);
    pen.fillText('右颊 · 相同窗口与相同拖程',12,245);
    function crop(col,title,zone) {
      const x=12+col*245, row=zone==='left'?0:218;
      pen.drawImage(canvas,zone==='left'?164:302,283,106,77,x,40+row,224,163);
      pen.fillStyle='#2c3232'; pen.font='15px sans-serif'; pen.fillText(title,x,222+row);
    }
    const rows=[], dragDigests={};
    for (const {zone,name,offset} of poses) {
      const mass=coverage(zone,{[zone]:offset}), map=weights[zone];
      const [dx,dy]=offset;
      let measured=0, folded=0, elongated=0, min=Infinity;
      const mask=new Uint8Array(width*height);
      // The difference vectors of each screen-space unit triangle map back to the
      // source via J = I - [dx,dy]^T [dw/dx,dw/dy]. A pixel square yields two triangles.
      function inspect(i,j,k,wx,wy) {
        if (mass[i]<.10 || mass[j]<.10 || mass[k]<.10 || !(map[i]||map[j]||map[k])) return 0;
        measured++;
        const det=1-dx*wx-dy*wy;
        min=Math.min(min,det);
        if (det<=0) {folded++;return 2;}
        const aa=1-dx*wx, ab=-dx*wy, ba=-dy*wx, bb=1-dy*wy;
        const sum=aa*aa+ab*ab+ba*ba+bb*bb;
        const largestSq=(sum+Math.sqrt(Math.max(0,sum*sum-4*det*det)))/2;
        if (largestSq/det>=3) {elongated++;return 1;}
        return 0;
      }
      for (let y=0;y<height-1;y++) for (let x=0;x<width-1;x++) {
        const a=y*width+x, b=a+1, c=a+width, d=c+1;
        const upper=inspect(a,b,c,(map[b]-map[a])/255,(map[c]-map[a])/255);
        const lower=inspect(d,c,b,(map[d]-map[c])/255,(map[d]-map[b])/255);
        mask[a]=Math.max(upper,lower);
      }
      if (!measured) throw Error('Empty visible support: '+zone+'/'+name);
      rows.push({zone,pose:name,offset:offset.map(n=>+n.toFixed(3)),triangles:measured,
        reversedOrCollapsed:folded,positiveAnisotropyAtLeast3:elongated,minDeterminant:+min.toFixed(4)});
      if (name==='drag-30') {
        viewer.render({offsets:{[zone]:offset}});
        const digest=await crypto.subtle.digest('SHA-256',pixels());
        dragDigests[zone]=Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('');
      }
      if (zone!=='head' && (name==='neutral' || name==='drag-30')) {
        viewer.render({offsets:{[zone]:offset}});
        if (name==='neutral') crop(0,'静息母版',zone);
        else {
          crop(1,'实际合成',zone);
          const image=ctx.getImageData(0,0,width,height);
          for(let p=0;p<mask.length;p++) {
            if (!mask[p]) continue;
            const color=mask[p]===2 ? [220,18,73] : [255,193,37];
            for (let c=0;c<3;c++) image.data[4*p+c]=Math.round(image.data[4*p+c]*.20+color[c]*.80);
          }
          ctx.putImageData(image,0,0);crop(2,'红＝折叠或退化   黄＝各向异性 ≥ 3',zone);
        }
      }
    }
    return {rows,dragDigests,sheet:sheet.toDataURL('image/png').split(',')[1]};
  },{poses});

  // Verify that the diagnostic's ordinary poses really are the images reached
  // by dragging the production demo. The canvas backing store stays 570 × 475.
  await page.goto(sampleRoot+'demo.html?manifest=./examples/apricot/character.json');
  await page.locator('#surface[data-ready=true]').waitFor();
  await page.addStyleTag({content:'#surface{box-sizing:border-box;width:240px!important;height:200px!important}'});
  const surface=page.locator('#surface'), box=await surface.boundingBox();
  if (box.width!==cssBox.width || box.height!==cssBox.height) throw Error('Demo viewport differs from the declared gesture fixture');
  for(const {id:zone,rect:[l,t,r,b]} of character.touchZones) {
    const x=Math.round(box.x+box.width*(l+r)/2),y=Math.round(box.y+box.height*(t+b)/2);
    await page.mouse.move(x,y);await page.mouse.down();
    await page.mouse.move(x+(zone==='right'?-30:30),y);
    const digest=await page.locator('#actor').evaluate(async canvas=>{
      const rgba=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
      const hash=await crypto.subtle.digest('SHA-256',rgba);
      return Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('');
    });
    if (digest!==result.dragDigests[zone]) throw Error('Measured frame differs from a real demo drag: '+zone);
    await page.mouse.up();
    await page.locator('#surface[data-phase=idle]').waitFor();
  }
} finally {
  await browser.close();
}

const inputs = [new URL('examples/apricot/character.json',root),bundle,new URL(rig.source,bundle),
  ...Object.values(rig.weights).map(file=>new URL(file,bundle)),...rig.layers.map(layer=>new URL(layer.file,bundle)),
  new URL('touch.mjs',root),new URL('layering/layer-renderer.mjs',root),new URL('layering/viewer.mjs',root)];
const hash=createHash('sha256');
for (const file of inputs) hash.update(file.href.slice(root.href.length)+'\0').update(await readFile(file));
const report={schema:'luis.window.rig-distortion.v1',character:rig.characterId,canvas:rig.canvas,
  role:'downstream-only',browserVersion,inputSHA256:hash.digest('hex'),cssBox:[cssBox.width,cssBox.height],
  demo30CssDragMatchesRGBA256:result.dragDigests,
  ordinaryPath:'One horizontal pointer sweep, 0→15→30 CSS px from rest; head and left sweep right, right sweeps left.',
  grid:'Two unit triangles per 1x1 design-pixel square. Measure only when each posed vertex has driver opacity contribution >=0.10 and at least one vertex has nonzero weight.',
  gate:'det(J) <= 0 shows nonpositive sampled area. Positive singular value ratio >=3 flags local stretch or shear for review. Visibility floor and stretch threshold are provisional.',
  rows:result.rows};
if (process.argv.includes('--write')) {
  await writeFile(new URL('apricot-warp.json',import.meta.url),JSON.stringify(report,null,2)+'\n');
  await writeFile(new URL('apricot-warp.png',import.meta.url),Buffer.from(result.sheet,'base64'));
}
console.table(report.rows.map(({zone,pose,reversedOrCollapsed,minDeterminant,positiveAnisotropyAtLeast3})=>
  ({zone,pose,reversedOrCollapsed,minDeterminant,positiveAnisotropyAtLeast3})));
