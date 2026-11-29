import {execFile as execFileCallback} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFile, writeFile, mkdtemp, rm, copyFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {buildTrace} from '../trace.mjs';

const execFile = promisify(execFileCallback);
const filmDir = new URL('./', import.meta.url);
const root = new URL('../../', filmDir);
const trace = buildTrace(30);
const {chromium} = createRequire(import.meta.url)(process.env.LUIS_PLAYWRIGHT_MODULE || 'playwright');
const zones = ['head', 'left', 'right'];
const titles = {head:'摸头', left:'揉屏左脸颊', right:'揉屏右脸颊', handoff:'松手后快速换侧', outside:'从触区外滑入脸颊'};
const steps = {
  idle:'静息', press:'按下', hold:'持续按住', sweep:'向前滑动', 'peak-hold':'停在最大拖程',
  reverse:'反向滑动', 'end-hold':'保持', release:'松手回位', settled:'静息',
  'left-press':'按下左侧', 'left-sweep':'左侧滑动', 'left-hold':'左侧保持',
  'interrupted-release':'左侧开始回位', handoff:'接触右侧', 'right-hold':'右侧按住',
  'right-sweep':'右侧滑动', 'right-peak-hold':'右侧保持', 'right-reverse':'右侧反向滑动',
  'right-end-hold':'右侧保持', 'cancel-release':'触点取消后回位', 'cross-into-cheek':'跟踪触点，角色静息'
};
const repoPrefix = 'development-paths/window-animation/';
const mime = {mjs:'text/javascript',png:'image/png',json:'application/json'};
const legacy = new Map();
for (const zone of zones) {
  const path = 'examples/apricot/layers/weight-' + zone + '.png';
  const committed = async ref => (await execFile('git', ['show', ref + ':' + repoPrefix + path],
    {cwd: fileURLToPath(root), encoding:'buffer'})).stdout;
  legacy.set('/' + path, await committed('c91327a'));
  const current = await readFile(new URL(path, root));
  if (!current.equals(await committed('719a58b'))) throw Error(zone + ' 当前权重与影片的 0.1.1 定义不同');
}
const temp = await mkdtemp(join(tmpdir(), 'apricot-film-'));
const browser = await chromium.launch({executablePath: process.env.LUIS_CHROME_PATH || undefined});
try {
  const page = await browser.newPage();
  await page.route('http://replay.invalid/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({contentType:'text/html', body:'<!doctype html><meta charset="utf-8">'});
    const local = path.replace(/^\/(candidate|legacy)\//, '/');
    if (!/^\/(?:layering\/layer-renderer\.mjs|motion-benchmark\/film\/comparison\.mjs|examples\/apricot\/layers\/[\w.-]+)$/.test(local)) return route.abort();
    const old = path.startsWith('/legacy/') && legacy.get(local);
    await route.fulfill({contentType:mime[local.split('.').pop()], body:old || await readFile(new URL(local.slice(1), root))});
  });
  await page.goto('http://replay.invalid/');
  await page.evaluate(async () => {
    const {setupFilm} = await import('/motion-benchmark/film/comparison.mjs');
    window.drawFilm = await setupFilm();
  });
  const meta = {width:trace.width, height:trace.height};
  const maxDiff = {head:0, left:0, right:0};
  let contact = null, zone = 'head', posterIndex = -1;
  for (const frame of trace.frames) {
    for (const event of frame.events) {
      if (event.type === 'down' || event.type === 'move') contact = {x:event.x,y:event.y};
      else contact = null;
    }
    if (zones.includes(frame.scenario)) zone = frame.scenario;
    if (frame.zone) zone = frame.zone;
    const action = titles[frame.scenario] + '   /   ' + steps[frame.segment];
    if (!titles[frame.scenario] || !steps[frame.segment]) throw Error('影片缺少动作标签 ' + frame.segment);
    const {jpeg, cropDifference} = await page.evaluate(
      args => window.drawFilm(...args), [frame, meta, contact, zone, action]);
    const idle = Object.values(frame.offsets).every(pair => pair.every(value => value === 0));
    if (idle && cropDifference !== 0) throw Error('两版在静息姿态下存在像素差异');
    if (frame.scenario === zone && frame.phase === 'drag' && cropDifference > maxDiff[zone]) {
      maxDiff[zone] = cropDifference;
      if (zone === 'left') posterIndex = frame.index;
    }
    await writeFile(join(temp,String(frame.index).padStart(4,'0') + '.jpg'), Buffer.from(jpeg,'base64'));
  }
  if (posterIndex < 0 || zones.some(zone => !maxDiff[zone])) throw Error('逐帧对照缺少动作样本');
  const movie = join(temp, 'touch-comparison.mp4');
  await execFile('ffmpeg', ['-loglevel','error','-y','-framerate','30','-i',join(temp,'%04d.jpg'),
    '-vf','scale=in_range=full:out_range=limited,format=yuv420p','-color_range','tv',
    '-c:v','libx264','-preset','slow','-crf','17','-movflags','+faststart',movie]);
  const {stdout} = await execFile('ffprobe', ['-v','error','-count_frames','-show_entries',
    'stream=codec_name,width,height,r_frame_rate,nb_read_frames:format=duration','-of','json',movie]);
  const probe = JSON.parse(stdout);
  const [stream] = probe.streams;
  if (stream.nb_read_frames != trace.frames.length || stream.width !== 960 || stream.height !== 720 ||
      stream.codec_name !== 'h264' || stream.r_frame_rate !== '30/1') throw Error('影片帧或编码与回放不符');
  const mp4 = await readFile(movie);
  const decoded = await page.evaluate(async b64 => {
    const video = document.createElement('video');
    video.muted = true;
    const next = type => new Promise((resolve, reject) => {
      video.addEventListener(type, resolve, {once:true});
      video.addEventListener('error', reject, {once:true});
    });
    const ready = next('loadeddata');
    video.src = 'data:video/mp4;base64,' + b64;
    await ready;
    const canvas = document.createElement('canvas');
    canvas.width = 32; canvas.height = 24;
    const ctx = canvas.getContext('2d');
    const fingerprints = [];
    for (const t of [0.2, 2.7, 7.6]) {
      const seek = next('seeked');
      video.currentTime = t;
      await seek;
      ctx.drawImage(video,0,0,32,24);
      fingerprints.push(canvas.toDataURL());
    }
    if (new Set(fingerprints).size !== fingerprints.length) throw Error('浏览器未解出不同画面');
    return {width:video.videoWidth,height:video.videoHeight,duration:video.duration};
  }, mp4.toString('base64'));
  await copyFile(movie, new URL('touch-comparison.mp4', filmDir));
  await copyFile(join(temp,String(posterIndex).padStart(4,'0') + '.jpg'), new URL('poster.jpg',filmDir));
  console.log(JSON.stringify({browser:browser.version(), decoded, frames:trace.frames.length, posterMs:trace.frames[posterIndex].tMs,
    sha256:createHash('sha256').update(mp4).digest('hex')},null,2));
} finally {
  await browser.close();
  await rm(temp,{recursive:true,force:true});
}
