// node run.mjs [--write] [--hz 30|60]   (uses the repo's normal Playwright env overrides)
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {buildTrace} from './trace.mjs';
import {score} from './score.mjs';

const {values}=parseArgs({options:{hz:{type:'string',default:'30'},write:{type:'boolean'}}});
const trace=buildTrace(Number(values.hz));
const root=new URL('../',import.meta.url), repo=fileURLToPath(new URL('../../',root));
const prefix='development-paths/window-animation/', variantBase='examples/apricot/layers/';
const baseline='c91327a413d8cd03a38fcfbd0cf3517a43f914a7';
const sha=buf=>createHash('sha256').update(buf).digest('hex');
const historical=path=>execFileSync('git',['show',baseline+':'+prefix+path],{cwd:repo,maxBuffer:8*1024*1024});
const current=path=>readFile(new URL(path,root));
const rig=JSON.parse(await current(variantBase+'manifest.json'));
const labels=JSON.parse(await current('layering/tests/evidence.json')).sourceAnnotations;
const character=JSON.parse(await current('examples/apricot/character.json'));
const artFiles=['reference.png','master.png','idle.png',...rig.layers.map(l=>'layers/'+l.file),...rig.fills.map(f=>'layers/'+f.mask)].sort();
const artHash=createHash('sha256');
for (const file of artFiles) {
  const path='examples/apricot/'+file, bytes=await current(path);
  if (!historical(path).equals(bytes)) throw Error('This experiment requires identical old and new artwork: '+file);
  artHash.update(file+'\0').update(bytes);
}
const {chromium}=createRequire(import.meta.url)(process.env.LUIS_PLAYWRIGHT_MODULE || 'playwright');
const browser=await chromium.launch({executablePath:process.env.LUIS_CHROME_PATH||undefined});
const mime={html:'text/html',js:'text/javascript',mjs:'text/javascript',png:'image/png',json:'application/json',css:'text/css'};
const report={schema:'luis.window.motion-stability.v1',character:character.characterId,rigVersion:character.version,
  renderer:'Canvas 2D • demo.html / bindWindowTouch / WindowTouchModel / createLayerRenderer',browser:browser.version(),
  recorded:'Synthetic DOM PointerEvents with virtual performance.now() and rAF. Each sampled actual demo frame and phase is checked against the shared trace using the production compositor.',
  hz:trace.hz,durationMs:trace.frames.at(-1).tMs,framesPerVariant:trace.frames.length,
  canvasDesignPx:character.canvas,windowCssPx:[trace.width,trace.height],traceSha256:sha(JSON.stringify(trace)),
  legacyWeightCommit:baseline,artFilesCompared:artFiles.length,identicalArtSha256:artHash.digest('hex'),
  thresholds:{
    geometry:'Two inverse-map triangles per design-pixel square. Test nonconstant gradients whose three posed driver-opacity contributions are each >=0.10. Reject det<=0 or positive singular-value ratio>=3.',
    fixed:'Any RGBA difference from idle in the labelled eyes, clip interior, fingers, sill, background or inactive cheek. Interior foreground alpha falling from >=250 to <250 is a hole.',
    response:'In each zone a press changes >8 local ROI pixels by >2 intensity units at its input sample. At least two sweep samples change >8 local pixels from the previous frame, and the peak frame changes >8 from idle.',
    temporal:'Steady sampled holds are byte-exact; up, cancel and a down during release have zero instantaneous displacement. Uninterrupted release reaches model idle and exact idle RGBA on the first sampling opportunity at or after 180 ms (one sample of tolerance).',
    path:'Per move the driver vector step is bounded by max(axis gain per CSS px) times input step, from the production tanh controller. This synthetic path limits discontinuity, not perceived comfort.',
  },roiSource:'layering/tests/evidence.json#/sourceAnnotations',variants:{}};
const measured={};
try {
  for (const variant of ['legacy','current']) {
    const weights=new Map();
    for (const f of Object.values(rig.weights)) {
      const path=variantBase+f;
      weights.set(path,variant==='legacy'?historical(path):await current(path));
    }
    const page=await browser.newPage({viewport:{width:920,height:700},reducedMotion:'no-preference'});
    await page.route('**/*',async route=>{
      const url=new URL(route.request().url()), path=url.pathname.slice(1), file=new URL(path,root);
      if (url.origin!=='http://localhost'||!file.href.startsWith(root.href)) return route.abort();
      await route.fulfill({body:weights.get(path)??await readFile(file),contentType:mime[path.split('.').at(-1)]});
    });
    await page.addInitScript(()=>{
      let sequence=0;
      const callbacks=new Map();
      const clock=window.fixtureClock={now:0,flush(){
        const batch=[...callbacks.keys()];
        for(const id of batch) {
          const fn=callbacks.get(id);
          if (fn) {callbacks.delete(id);fn(clock.now);}
        }
      }};
      Object.defineProperty(performance,'now',{value:()=>clock.now});
      window.requestAnimationFrame=fn=>{callbacks.set(++sequence,fn);return sequence;};
      window.cancelAnimationFrame=id=>callbacks.delete(id);
    });
    await page.goto('http://localhost/demo.html?manifest=./examples/apricot/character.json');
    await page.waitForFunction(()=>document.querySelector('#surface')?.dataset.ready==='true',null,{polling:30});
    await page.addStyleTag({content:'#surface{position:fixed!important;left:0!important;top:0!important;width:240px!important;height:200px!important}'});
    const {rows,roiSizes}=await page.evaluate(async args=>{
      const {measure}=await import('./motion-benchmark/measure-browser.mjs');
      return measure(args.trace,args.marks);
    },{trace,marks:labels.shapes});
    measured[variant]=rows;
    report.roiSizes=roiSizes;
    report.variants[variant]={weightsSha256:Object.fromEntries([...weights].map(([p,b])=>[p.split('/').at(-1),sha(b)])),...score(trace,rows)};
    await page.close();
  }
} finally {await browser.close();}

const rows=[['variant','index','t_ms','scenario','segment','events','pointer_x_css','pointer_y_css','phase','zone',
  'head_dx','head_dy','left_dx','left_dy','right_dx','right_dy','changed_vs_idle_px','changed_vs_previous_px',
  'head_roi_changed_gt2','left_roi_changed_gt2','right_roi_changed_gt2','fixed_peak_changed_px','interior_alpha_holes',
  'folded_triangles','stretched_triangles','min_det','max_positive_ratio']];
for (const [variant,results] of Object.entries(measured)) {
  for (const f of trace.frames) {
    const r=results[f.index],e=f.events[0];
    rows.push([variant,f.index,+f.tMs.toFixed(4),f.scenario,f.segment,e?.type??'',e?.x.toFixed(4)??'',e?.y.toFixed(4)??'',f.phase,f.zone??'',
      ...['head','left','right'].flatMap(z=>f.offsets[z].map(v=>+v.toFixed(5))),r.neutralChanged,r.changedSincePrevious,
      r.local.head,r.local.left,r.local.right,Math.max(...Object.values(r.fixed)),r.holes,r.folded,r.stretched,
      +r.minDet.toFixed(6),+r.maxRatio.toFixed(6)]);
  }
}
if (values.write) {
  const names=h=>new URL(h+'-'+trace.hz+'hz.'+(h==='results'?'json':'csv'),import.meta.url);
  await writeFile(names('results'),JSON.stringify(report,null,2)+'\n');
  await writeFile(names('trajectory'),rows.map(row=>row.join(',')).join('\n')+'\n');
}
for (const [key,s] of Object.entries(report.variants)) {
  console.log(key,JSON.stringify({pass:s.pass,foldedFrames:s.foldedFrames,stretchedFrames:s.stretchedFrames,
    peakFolded:s.peakFoldedTriangles,peakStretched:s.peakStretchedTriangles,minimumDeterminant:s.minimumDeterminant,
    failed:Object.keys(s.checks).filter(k=>!s.checks[k].pass)}));
}
if (!report.variants.current.pass || report.variants.legacy.checks.noMeshFold.pass) process.exitCode=1;
