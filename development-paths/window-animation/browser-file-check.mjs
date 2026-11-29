// Exercise double-click entry in a real browser. Serve the public destination
// from this checkout so the regression can run before a Pages deployment.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const { chromium }=createRequire(import.meta.url)(process.env.LUIS_PLAYWRIGHT_MODULE || 'playwright');
const published=new URL('https://doyoulikelin-wq.github.io/Luis/development-paths/window-animation/');
const browser=await chromium.launch({executablePath:process.env.LUIS_CHROME_PATH || undefined});
const contentTypes={html:'text/html', mjs:'text/javascript', js:'text/javascript', css:'text/css',
  json:'application/json', png:'image/png', mp4:'video/mp4'};

async function fixture() {
  const page=await browser.newPage({reducedMotion:'reduce'});
  const requests=[];
  await page.route(/^https?:\/\//,async route=>{
    const url=new URL(route.request().url());
    requests.push(url);
    if (!url.href.startsWith(published.href)) return route.abort();
    const relative=url.pathname.slice(published.pathname.length);
    const filename=relative.endsWith('/')?relative+'index.html':relative;
    await route.fulfill({path:fileURLToPath(new URL(filename,import.meta.url)),
      contentType:contentTypes[filename.split('.').at(-1)]});
  });
  return {page,requests};
}

try {
  for (const [entry,resource,ready] of [
    ['demo.html','example/character.json','#surface[data-phase=idle]'],
    ['demo.html?manifest=./examples/apricot/character.json','examples/apricot/layers/manifest.json','#surface[data-phase=idle]'],
    ['continuation.html?manifest=./examples/apricot/character.json','examples/apricot/layers/manifest.json','#voice:enabled'],
    ['layering/index.html?bundle=../examples/apricot/layers/manifest.json','examples/apricot/layers/manifest.json','#actions:enabled'],
  ]) {
    const {page,requests}=await fixture();
    await page.goto(new URL(entry,import.meta.url).href,{waitUntil:'commit'});
    await page.waitForURL(url=>url.href.startsWith(published.href));
    await page.locator(ready).waitFor();
    assert(requests.some(url=>url.pathname===published.pathname+resource),entry+' did not load '+resource);
    if (entry.startsWith('demo.html')) {
      const surface=page.locator('#surface'), rect=await surface.boundingBox();
      const x=rect.x+.14*rect.width, y=rect.y+.65*rect.height;
      await page.mouse.move(x,y);
      await page.mouse.down();
      await page.mouse.move(x+30,y);
      assert.equal(await surface.getAttribute('data-zone'),'left');
      assert.equal(await surface.getAttribute('data-phase'),'drag');
      await page.mouse.up();
      assert.equal(await surface.getAttribute('data-phase'),'idle');
    }
    console.log('ready from file · '+entry);
    await page.close();
  }
  for (const entry of ['demo.html?manifest=./private/character.json',
    'continuation.html?manifest=./private/character.json',
    'layering/index.html?bundle=../private/layers/manifest.json']) {
    const {page,requests}=await fixture();
    await page.goto(new URL(entry,import.meta.url).href);
    await page.getByText(/http\.server/).first().waitFor();
    assert.equal(new URL(page.url()).protocol,'file:');
    assert.equal(requests.length,0,'local package parameters must stay on the device');
    console.log('local package stays local · '+entry);
    await page.close();
  }
} finally {
  await browser.close();
}
