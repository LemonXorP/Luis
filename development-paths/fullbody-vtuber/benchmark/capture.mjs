// Run with Node, Playwright Chromium, FFmpeg and ffprobe. The server only binds loopback.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, link, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)(process.env.LUIS_PLAYWRIGHT_MODULE || 'playwright');
const player = fileURLToPath(new URL('../player/', import.meta.url));
const output = fileURLToPath(new URL('./', import.meta.url));
const work = await mkdtemp(join(tmpdir(), 'fullbody-vtuber-demo-'));
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.wav': 'audio/wav' };
const server = createServer(async (req, res) => {
  try {
    const relative = decodeURIComponent(new URL(req.url, 'http://localhost').pathname.slice(1));
    const path = resolve(player, relative || 'index.html');
    if (!path.startsWith(resolve(player) + sep)) throw Error('Unknown path');
    const bytes = await readFile(path);
    res.writeHead(200, { 'content-type': mime[extname(path)] });
    res.end(bytes);
  } catch { res.writeHead(404); res.end(); }
});
let browser;
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  browser = await chromium.launch({ executablePath: process.env.LUIS_CHROME_PATH, args: ['--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, reducedMotion: 'no-preference' });
  // Observe the real audio start and the output-clock mapping. Playback still goes through the app.
  await page.addInitScript(() => {
    const trace = window.demoTrace = { actions: [], clockOffsets: [], peakMouth: 0 };
    const original = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      const ctx = this.context;
      const sourceTime = Math.max(args[0] || 0, ctx.currentTime);
      const result = original.apply(this, args);
      trace.audioDuration = this.buffer.duration;
      trace.audioStartCall = performance.timeOrigin + performance.now();
      for (const delay of [300, 500, 700, 900, 1100]) {
        setTimeout(() => {
          const stamp = ctx.getOutputTimestamp();
          if (stamp.contextTime > 0 && stamp.performanceTime > 0) {
            trace.clockOffsets.push(performance.timeOrigin + stamp.performanceTime + (sourceTime - stamp.contextTime) * 1000);
          }
        }, delay);
      }
      return result;
    };
    document.addEventListener('click', event => {
      const button = event.target.closest('button');
      if (button) trace.actions.push({ id: button.id, epoch: performance.timeOrigin + performance.now() });
    }, true);
    function sample() {
      const stage = document.getElementById('stage');
      if (stage?.dataset.voice === 'audio-rms') trace.peakMouth = Math.max(trace.peakMouth, Number(stage.dataset.mouth) || 0);
      requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForSelector('#stage[data-ready="true"]');
  await page.screenshot({ type: 'jpeg', quality: 93, path: join(work, 'stage.jpg') });
  const cdp = await page.context().newCDPSession(page);
  const frames = [];
  cdp.on('Page.screencastFrame', frame => {
    frames.push({ epoch: frame.metadata.timestamp * 1000, bytes: Buffer.from(frame.data, 'base64') });
    void cdp.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => {});
  });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, everyNthFrame: 1 });
  for (let tries = 0; !frames.length && tries < 100; tries++) await wait(20);
  assert.ok(frames.length, 'Chrome produced no frames');
  await wait(950);
  await page.click('#act-bow');
  await page.waitForSelector('#stage[data-action="bow"]');
  await page.waitForSelector('#stage[data-action="idle"]');
  await wait(350);
  await page.click('#act-mouth');
  await page.waitForSelector('#stage[data-voice="audio-rms"]');
  await page.waitForSelector('#stage[data-voice="off"]');
  await wait(300);
  await page.click('#act-blink');
  await page.waitForSelector('#stage[data-action="idle"]');
  await wait(350);
  await page.click('#act-nod');
  await page.waitForSelector('#stage[data-action="idle"]');
  await wait(500);
  await cdp.send('Page.stopScreencast');
  const trace = await page.evaluate(() => window.demoTrace);
  const renderer = await page.locator('#stage').getAttribute('data-renderer');
  assert.equal(trace.clockOffsets.length, 5, 'Missing Web Audio output-clock samples');
  assert.ok(trace.peakMouth > 0.15, 'No speaking motion during audio');
  frames.sort((a, b) => a.epoch - b.epoch);
  const start = frames[0].epoch;
  const offsets = trace.clockOffsets.slice().sort((a, b) => a - b);
  const voiceAtMs = offsets[2] - start;
  const fps = 30;
  const count = Math.floor((frames.at(-1).epoch - start) * fps / 1000) + 1;
  const duration = count / fps;
  assert.ok(voiceAtMs > 0 && voiceAtMs / 1000 + trace.audioDuration < duration);
  for (const { id, epoch } of trace.actions) {
    assert.ok(frames.some(frame => frame.epoch >= epoch && frame.epoch < epoch + 280), `No action frame for ${id}`);
  }
  // Sample compositor frames on a constant timeline, holding the last presented frame between updates.
  let source = 0, written = -1, previous;
  for (let i = 0; i < count; i++) {
    const t = start + 1000 * i / fps;
    while (source + 1 < frames.length && frames[source + 1].epoch <= t) source++;
    const dest = join(work, `frame-${String(i).padStart(4, '0')}.jpg`);
    if (source !== written) await writeFile(dest, frames[source].bytes);
    else await link(previous, dest);
    written = source; previous = dest;
  }
  const wav = join(player, 'assets/greeting.wav');
  const audioRate = Number(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=sample_rate', '-of', 'csv=p=0', wav], { encoding: 'utf8' }).trim());
  const delay = Math.round(voiceAtMs / 1000 * audioRate);
  const mp4 = join(work, 'demo.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-framerate', String(fps), '-i', join(work, 'frame-%04d.jpg'), '-i', wav,
    '-filter_complex', `[1:a]adelay=${delay}S:all=1,apad[a]`, '-map', '0:v:0', '-map', '[a]', '-t', String(duration),
    '-c:v', 'libx264', '-crf', '19', '-preset', 'fast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '112k', '-movflags', '+faststart', mp4]);
  const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,width,height,r_frame_rate,sample_rate,channels,duration,nb_frames:format=duration,size', '-of', 'json', mp4], { encoding: 'utf8' }));
  assert.ok(probe.streams.some(s => s.codec_name === 'h264' && Number(s.nb_frames) === count));
  assert.ok(probe.streams.some(s => s.codec_name === 'aac' && Number(s.duration) >= voiceAtMs / 1000 + trace.audioDuration));
  function decodeMono(path) {
    const pcm = execFileSync('ffmpeg', ['-v', 'error', '-i', path, '-map', '0:a:0', '-f', 'f32le', '-ac', '1', '-ar', String(audioRate), '-'], { maxBuffer: 16000000 });
    return new Float32Array(pcm.buffer, pcm.byteOffset, pcm.length / 4);
  }
  // Confirm the encoded soundtrack still contains the same waveform at the specified sample.
  const original = decodeMono(wav), encoded = decodeMono(mp4);
  let originalPower = 0, encodedPower = 0, product = 0;
  for (let i = 0; i < original.length; i++) {
    const x = original[i], y = encoded[delay + i];
    originalPower += x * x;
    encodedPower += y * y;
    product += x * y;
  }
  const waveformCorrelation = product / Math.sqrt(originalPower * encodedPower);
  assert.ok(waveformCorrelation > 0.99, 'Encoded voice differs from the source at the observed browser audio offset');
  const playerInputs = ['index.html', 'stage.css', 'avatar.js', 'stage.js', 'zerolan.js', 'greeting-envelope.js', 'assets/front.png', 'assets/blink.png', 'assets/mouth.png'];
  const playerSha256 = Object.fromEntries(await Promise.all(playerInputs.map(async path => [
    path, createHash('sha256').update(await readFile(join(player, path))).digest('hex')
  ])));
  const report = {
    capture: 'Chromium compositor frames and the packaged greeting WAV aligned to the Web Audio output clock',
    chromium: browser.version(), renderer, capturedFrames: frames.length, outputFrames: count,
    largestFrameGapMs: Math.round(Math.max(...frames.slice(1).map((f, i) => f.epoch - frames[i].epoch))),
    actions: trace.actions.map(({ id, epoch }) => ({ id, atMs: Math.round(epoch - start) })),
    peakMouth: trace.peakMouth, sourceStartCallMs: Math.round(trace.audioStartCall - start), audioOutputStartMs: Math.round(voiceAtMs),
    audioOffsetSamples: delay, waveformCorrelation, audioClockEstimateRangeMs: Math.round(offsets.at(-1) - offsets[0]),
    playerSha256, wavSha256: createHash('sha256').update(await readFile(wav)).digest('hex'), ffprobe: probe
  };
  await copyFile(mp4, join(output, 'demo.mp4'));
  await copyFile(join(work, 'stage.jpg'), join(output, 'stage.jpg'));
  await writeFile(join(output, 'capture.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await rm(work, { recursive: true, force: true });
}
