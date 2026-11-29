// Run from this directory with node face-check.mjs [--write].
import {createHash} from 'node:crypto';
import {readFile, readdir, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {parseArgs} from 'node:util';

const {values}=parseArgs({options:{write:{type:'boolean'}}});
const here=new URL('./',import.meta.url);
const project=new URL('../',here);
const {chromium}=createRequire(import.meta.url)(process.env.LUIS_PLAYWRIGHT_MODULE || 'playwright');
const browser=await chromium.launch({executablePath:process.env.LUIS_CHROME_PATH||undefined});
try {
  const page=await browser.newPage();
  await page.route('http://face-check.test/**',async route=>{
    const pathname=new URL(route.request().url()).pathname;
    if (pathname==='/') return route.fulfill({contentType:'text/html',body:'<!doctype html><canvas></canvas>'});
    if (!/^\/(?:skeletal-player|examples\/apricot)\/[\w./-]+$/.test(pathname)) return route.abort();
    const file=new URL(pathname.slice(1),project);
    if (!file.href.startsWith(project.href)) return route.abort();
    const ext=pathname.split('.').pop();
    await route.fulfill({contentType:{mjs:'text/javascript',png:'image/png',json:'application/json'}[ext],body:await readFile(file)});
  });
  await page.goto('http://face-check.test/');
  const report=await page.evaluate(async()=>{
    const {createSkeletalRenderer}=await import('/skeletal-player/renderer.mjs');
    const canvas=document.querySelector('canvas'), driver=await createSkeletalRenderer(canvas);
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    const read=()=>ctx.getImageData(0,0,canvas.width,canvas.height).data;
    const index=(x,y)=>(y*canvas.width+x)*4;
    const round=n=>Number(n.toFixed(3));
    const eyes={left:[210,214,218,222,226,230],right:[344,348,352,356,360,364]};
    const corners={left:[276,280],right:[298,302]};
    const iris={left:[218,273,236,291],right:[342,273,360,291]};
    const sides=Object.keys(eyes);
    function lashBorder(pixels,x) {
      // Upper skin to upper lash: interpolate the falling green-channel crossing.
      for (let y=241;y<=267;y++) {
        const g0=pixels[index(x,y-1)+1],g1=pixels[index(x,y)+1];
        if (g0>=105 && g1<105) return y-1+(g0-105)/(g0-g1);
      }
      throw Error('No upper-lid edge at x='+x);
    }
    function median(numbers) {
      const sorted=[...numbers].sort((a,b)=>a-b);
      return (sorted[Math.floor((sorted.length-1)/2)]+sorted[Math.floor(sorted.length/2)])/2;
    }
    function cornerY(pixels,[left,right]) {
      // Track the gravity centre of the red mouth stroke against its lighter skin.
      let sum=0,moment=0;
      for(let y=335;y<=350;y++) for(let x=left;x<=right;x++){
        const w=Math.max(0,203-pixels[index(x,y)+1]);
        sum+=w; moment+=y*w;
      }
      if (sum<200) throw Error('Mouth corner lacks measurable contrast');
      return moment/sum;
    }
    function changed(old,updated,[x0,y0,x1,y1]) {
      let count=0;
      for(let y=y0;y<=y1;y++) for(let x=x0;x<=x1;x++){
        const i=index(x,y);
        if(old[i]!==updated[i] || old[i+1]!==updated[i+1] || old[i+2]!==updated[i+2] || old[i+3]!==updated[i+3]) count++;
      }
      return count;
    }
    const body=Object.fromEntries(['head','left','right'].map(z=>[z,{x:0,y:0}]));
    const neutralFile=new Image();
    neutralFile.src='/skeletal-player/reference-skin/neutral.png'; await neutralFile.decode();
    const verifyNeutral=document.createElement('canvas');
    verifyNeutral.width=canvas.width; verifyNeutral.height=canvas.height;
    const sourceContext=verifyNeutral.getContext('2d',{willReadFrequently:true});
    sourceContext.drawImage(neutralFile,0,0);
    const neutral=sourceContext.getImageData(0,0,canvas.width,canvas.height).data;
    const full=[0,0,canvas.width-1,canvas.height-1], cases={};
    for(const z of ['head','left','right']) {
      const pose=driver.draw({}, {body,pressure:{[z]:1}});
      const img=read(), lid={},lip={},pupil={};
      for(const side of sides) {
        lid[side]=round(median(eyes[side].map(x=>lashBorder(img,x)-lashBorder(neutral,x))));
        lip[side]=round(cornerY(neutral,corners[side])-cornerY(img,corners[side]));
        pupil[side]=changed(neutral,img,iris[side]);
      }
      const moved=round(Math.max(...pose.bones.map(b=>Math.hypot(b.point[0]-b.rest[0],b.point[1]-b.rest[1]))));
      driver.draw({}, {body,pressure:{}});
      const residual=changed(neutral,read(),full);
      const far=z==='left'?'right':'left';
      const presented=sides.every(s=>lid[s]>.35 && lip[s]>.12 && pupil[s]===0);
      const directional=z==='head'
        ? Math.min(lid.left,lid.right)>2 && Math.min(lip.left,lip.right)>.75
        : lid[z]>lid[far]+1 && lip[z]>lip[far]+.5;
      cases[z]={upperLidDownPx:lid,mouthCornerUpPx:lip,middleLowerIrisChangedPixels:pupil,
        maxBoneShiftPx:moved,releasedFrameChangedPixels:residual,passed:presented && directional && moved===0 && residual===0};
    }
    return {method:'Full renderer RGBA; pressure=1 on one zone, all displacement/body channels zero. Positive lid values move down. Positive mouth values move up.',
      eyeScanX:eyes,eyeGreenLevel:105,mouthCornerX:corners,mouthScanY:[335,350],mouthWeight:'max(0,203-G)',
      irisInclusiveROI:iris,cases,passed:Object.values(cases).every(c=>c.passed)};
  });
  const sha=async name=>createHash('sha256').update(await readFile(new URL(name,here))).digest('hex');
  const plateSha256={};
  for (const filename of (await readdir(new URL('reference-skin/',here))).sort()) {
    if (/^hair-[a-z]+\.png$/.test(filename)) plateSha256[filename]=await sha('reference-skin/'+filename);
  }
  const result={browser:browser.version(),expressionSHA256:await sha('expression.mjs'),neutralSHA256:await sha('reference-skin/neutral.png'),plateSha256,...report};
  console.log(JSON.stringify(report.cases,null,2));
  if(values.write) await writeFile(new URL('face-results.json',here),JSON.stringify(result,null,2)+'\n');
  if(!report.passed) process.exitCode=1;
} finally { await browser.close(); }
