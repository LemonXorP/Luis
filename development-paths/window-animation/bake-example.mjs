// Rebuild the two bundled rehearsal clips from Luis's registered illustration.
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile, copyFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

if (process.argv.length !== 3) throw Error('Usage: node bake-example.mjs NEW_OUTPUT_DIRECTORY');
const output = resolve(process.argv[2]);
const tmp = await mkdtemp(join(tmpdir(), 'luis-window-bake-'));
const { chromium } = createRequire(import.meta.url)(process.env.LUIS_PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({executablePath: process.env.LUIS_CHROME_PATH || undefined,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']});
try {
  const page = await browser.newPage({deviceScaleFactor: 1});
  await page.goto(new URL('platform/web/window/index.html', process.env.LUIS_ORIGIN || 'http://127.0.0.1:8774/').href);
  await page.exposeFunction('savePose', (name, i, base64) =>
    writeFile(join(tmp, name + '-' + String(i).padStart(2, '0') + '.png'), Buffer.from(base64,'base64')));
  await page.evaluate(async () => {
    const { createActor } = await import('./actor.js');
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'position:fixed;left:-2000px;width:570px;height:475px';
    document.body.append(canvas);
    const rig = await createActor(canvas);
    const still = document.createElement('canvas'); still.width = 570; still.height = 475;
    const ctx = still.getContext('2d');
    for (const name of ['shake', 'listen']) {
      for (let i = 0; i < 24; i++) {
        const t = i / 23;
        const amp = i === 0 || i === 23 ? 0 : Math.sin(Math.PI * t);
        const pose = name === 'shake'
          ? {headX: amp * Math.sin(2 * Math.PI * t), blink: amp ** 3, handL: amp, handR: amp}
          : {eyeY: -amp, headY: -0.55 * amp * amp, headX: 0.35 * amp, leanIn: amp * amp};
        rig.draw(pose);
        ctx.drawImage(canvas,0,0);
        await window.savePose(name, i, still.toDataURL().split(',')[1]);
      }
    }
    rig.dispose();
  });
  for (const name of ['shake','listen']) {
    execFileSync(process.env.FFMPEG || 'ffmpeg', ['-loglevel','error','-framerate','24','-i',join(tmp,name+'-%02d.png'),
      '-vf','pad=570:476:0:0,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p',
      '-c:v','libx264','-crf','15','-colorspace','bt709','-color_primaries','bt709','-color_trc','iec61966-2-1',
      '-threads','1','-an','-movflags','+faststart',join(tmp,name+'.mp4')]);
  }
  await mkdir(output);
  for(const name of ['shake.mp4','listen.mp4']) await copyFile(join(tmp,name),join(output,name));
  await copyFile(join(tmp,'shake-00.png'),join(output,'idle.png'));
  console.log(output);
} finally {
  await browser.close();
  await rm(tmp,{recursive:true,force:true});
}
