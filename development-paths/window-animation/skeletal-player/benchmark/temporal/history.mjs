// Usage: node history.mjs --out /tmp/history.json [--python /path/to/python].
// Takes the step and reversal packets from the pre-existing contactResponse probe.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {extname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs, promisify} from 'node:util';

const {values} = parseArgs({options: {out:{type:'string'}, python:{type:'string'}}});
if (!values.out) throw Error('Provide --out for the paired historical JSON report.');
const here = fileURLToPath(new URL('./', import.meta.url));
const root = 'development-paths/window-animation/';
const commits = {
  previous:'be66d6703c00b345f01b16223e7655960b7d6dd4',
  current:'d7606c066bddcb05f5f2b9e48014ae0d2f5b0fe0'
};
const exec = promisify(execFile);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const mime = {'.png':'image/png', '.mjs':'text/javascript', '.json':'application/json'};

async function gitFile(commit, path) {
  const result = await exec('git',['show',commit+':'+root+path],
    {cwd:here,encoding:'buffer',maxBuffer:8*1024*1024});
  return result.stdout;
}

// The same local harness dispatches the same packets to each checkout. Its
// renderer, assets, gesture controller and base touch model come from Git.
const sources = new Map();
const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url,'http://localhost').pathname;
    if (path === '/') {
      res.writeHead(200,{'Content-Type':'text/html'});
      res.end('<!doctype html><title>Historical replay</title>');
      return;
    }
    const [,version,...parts] = path.split('/');
    const file = parts.join('/');
    if (!Object.hasOwn(commits,version) || !/^[a-zA-Z0-9_.\/-]+$/.test(file) || !mime[extname(file)]) {
      throw Error('Unknown resource');
    }
    const bytes = await gitFile(commits[version],file);
    sources.set(path,sha(bytes));
    res.writeHead(200,{'Content-Type':mime[extname(file)]});
    res.end(bytes);
  } catch {
    res.writeHead(404);
    res.end();
  }
});

function contactPackets(zone) {
  const [ox,oy] = {head:[120,24],left:[28,125],right:[212,125]}[zone];
  const sign = zone==='right' ? -1 : 1;
  const packet = (tick,type,dx) => ({tick,type,id:1,x:ox+dx*sign,y:oy});
  const events = [packet(12,'down',0)];
  for (let tick=37;tick<=54;tick++) events.push(packet(tick,'move',(tick-36)*30/18));
  events.push(packet(66,'move',22),packet(84,'up',22));
  return events;
}

const cache = await mkdtemp(join(tmpdir(),'luis-history-'));
const {chromium} = createRequire(import.meta.url)(process.env.LUIS_PLAYWRIGHT_MODULE || 'playwright');
let browser;
try {
  await new Promise((ok,fail) => {server.once('error',fail);server.listen(0,'127.0.0.1',ok);});
  browser = await chromium.launch({executablePath:process.env.LUIS_CHROME_PATH || undefined});
  const manifest = {commits,browser:browser.version(),fps:60,clips:[],neutralSha256:{}};
  manifest.sourceTraceSha256 = sha(await gitFile(commits.current,'skeletal-player/benchmark/response.mjs'));
  const written = new Set();
  await mkdir(join(cache,'frames'));
  for (const [version,commit] of Object.entries(commits)) {
    const neutral = await gitFile(commit,'skeletal-player/reference-skin/neutral.png');
    manifest.neutralSha256[version] = sha(neutral);
    await writeFile(join(cache,version+'-neutral.png'),neutral);
    for (const zone of ['head','left','right']) {
      const events = contactPackets(zone);
      const page = await browser.newPage();
      await page.goto('http://127.0.0.1:'+server.address().port+'/');
      // replay.mjs from the pinned current revision is only an input dispatcher.
      await page.evaluate(async ({version,events})=>{
        const {createReplay} = await import('/current/skeletal-player/benchmark/replay.mjs');
        const {controls,dispatch} = await createReplay('/'+version);
        const {createSkeletalRenderer} = await import('/'+version+'/skeletal-player/renderer.mjs');
        const canvas = document.createElement('canvas');
        const renderer = await createSkeletalRenderer(canvas);
        const ctx = canvas.getContext('2d');
        window.frame = async tick => {
          const ms = tick*1000/60;
          const packet = events.find(e => e.tick===tick);
          if (packet) dispatch(packet,ms);
          const state = controls.sample(ms);
          renderer.draw(state.offsets,state.dynamics);
          const rgb = ctx.getImageData(0,0,canvas.width,canvas.height).data;
          const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',rgb));
          return {hash:[...digest].map(n=>n.toString(16).padStart(2,'0')).join(''),
            zone:state.zone || null};
        };
        window.png = ()=>canvas.toDataURL('image/png').split(',')[1];
      },{version,events});
      const frames = [];
      for (let tick=0;tick<=100;tick++) {
        const {hash,zone:active} = await page.evaluate(t=>window.frame(t),tick);
        if (tick===18 || tick===54 || tick===66) assert.equal(active,zone);
        if (!written.has(hash)) {
          const png = await page.evaluate(()=>window.png());
          await writeFile(join(cache,'frames',hash+'.png'),Buffer.from(png,'base64'));
          written.add(hash);
        }
        frames.push(hash);
      }
      await page.close();
      assert.equal(frames[0],frames.at(-1),version+' '+zone+' failed to return to neutral');
      assert(new Set(frames).size>1,version+' '+zone+' produced a frozen clip');
      manifest.clips.push({version,zone,events,frames});
      console.log(version,zone,frames.length,'frames,',new Set(frames).size,'distinct');
    }
  }
  assert.equal(manifest.neutralSha256.previous,manifest.neutralSha256.current);
  assert.equal(manifest.clips[0].frames[0],manifest.clips.at(-1).frames[0]);
  manifest.sourcesSha256 = Object.fromEntries([...sources].sort(([a],[b])=>a.localeCompare(b)));
  await writeFile(join(cache,'manifest.json'),JSON.stringify(manifest));
  await exec(values.python || 'python3',[join(here,'history_score.py'),cache,resolve(values.out)],{cwd:here});
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise(done=>server.close(done));
  await rm(cache,{recursive:true,force:true});
}
