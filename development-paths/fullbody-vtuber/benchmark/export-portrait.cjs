// Export the same registered neutral pose that is displayed in the WebGL stage.
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.LUIS_PLAYWRIGHT_MODULE || 'playwright');

async function run() {
  const browser = await chromium.launch({
    executablePath: process.env.LUIS_CHROME_PATH,
    args: ['--enable-unsafe-swiftshader']
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1500, height: 1450 }, deviceScaleFactor: 1 });
    await page.goto(process.argv[2] || 'http://127.0.0.1:8774/development-paths/fullbody-vtuber/player/');
    await page.locator('#stage[data-ready="true"]').waitFor();
    await page.addStyleTag({ content: 'body{display:block;padding:0}main{width:1400px;max-width:none}#stage{height:1440px}' });
    const png = await page.evaluate(() => {
      const state = window.fullbodyVTuber.seek({ timeMs: 0, reduced: true });
      if (state.renderer !== 'webgl') throw Error('The reference export requires WebGL');
      const source = document.querySelector('#avatar');
      const buffer = document.createElement('canvas');
      buffer.width = source.width;
      buffer.height = source.height;
      const ctx = buffer.getContext('2d');
      ctx.drawImage(source, 0, 0);
      const pixels = ctx.getImageData(0, 0, buffer.width, buffer.height).data;
      let l = buffer.width, t = buffer.height, r = -1, b = -1;
      for (let y = 0; y < buffer.height; y++) {
        for (let x = 0; x < buffer.width; x++) {
          if (pixels[4 * (y * buffer.width + x) + 3] < 16) continue;
          l = Math.min(l, x); r = Math.max(r, x);
          t = Math.min(t, y); b = Math.max(b, y);
        }
      }
      if (b - t < 1000) throw Error('Missing full-height character');
      const out = document.createElement('canvas');
      out.width = r - l + 1 + 32;
      out.height = b - t + 1 + 32;
      out.getContext('2d').drawImage(buffer, 16 - l, 16 - t);
      return out.toDataURL('image/png').split(',')[1];
    });
    fs.writeFileSync(path.join(__dirname, 'registered-neutral.png'), Buffer.from(png, 'base64'));
  } finally {
    await browser.close();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
