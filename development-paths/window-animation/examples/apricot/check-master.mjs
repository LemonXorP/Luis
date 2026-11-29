// Compare the same role before and after supplying an approved layer bundle.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const {chromium}=createRequire(import.meta.url)(process.env.LUIS_PLAYWRIGHT_MODULE || 'playwright');
const base=new URL(process.env.LUIS_WINDOW_URL || 'http://127.0.0.1:8774/development-paths/window-animation/');
const character=new URL('examples/apricot/character.json',base);
const browser=await chromium.launch({executablePath:process.env.LUIS_CHROME_PATH || undefined});
async function portraitHash(canvas) {
  const ctx=canvas.getContext('2d');
  const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data;
  const digest=await crypto.subtle.digest('SHA-256',pixels);
  return Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('');
}
try {
  for (const stage of ['master','layers']) {
    const page=await browser.newPage({reducedMotion:'reduce'});
    if (stage==='master') {
      await page.route(character.href,async route=>{
        const response=await route.fetch();
        const config=await response.json();
        delete config.layerBundle;
        await route.fulfill({response,json:config});
      });
    }
    const demo=new URL('demo.html',base);
    demo.searchParams.set('manifest',character.href);
    await page.goto(demo.href);
    await page.waitForSelector('#surface[data-ready=true]');
    const box=await page.locator('#surface').boundingBox();
    const measure=()=>page.evaluate(()=>{
      const c=document.getElementById('actor');
      const data=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
      window.apricotNeutral ??= data.slice();
      const changed=(old,i)=>data[i]!==old[i] || data[i+1]!==old[i+1] || data[i+2]!==old[i+2];
      let total=0, fixed=0, sincePrevious=0;
      for (let i=0;i<data.length;i+=4) {
        if (changed(window.apricotNeutral,i)) {
          total++;
          if (i>=392*c.width*4) fixed++;
        }
        if (window.apricotPrevious && changed(window.apricotPrevious,i)) sincePrevious++;
      }
      window.apricotPrevious=data.slice();
      return {total,fixed,sincePrevious};
    });
    await measure();
    let rightPress;
    for (const [zone,u,v] of [['head',.5,.14],['left',.15,.65],['right',.85,.65]]) {
      const x=box.x+u*box.width, y=box.y+v*box.height;
      await page.mouse.move(x,y);
      await page.mouse.down();
      const pressed=await measure();
      assert(pressed.total>0 && pressed.fixed===0,stage+' '+zone+' press');
      if (stage==='layers' && zone==='right') rightPress=await page.locator('#actor').evaluate(portraitHash);
      await page.mouse.move(x+30,y-15);
      const dragged=await measure();
      assert(dragged.sincePrevious>0 && dragged.total>200 && dragged.fixed===0,stage+' '+zone+' drag');
      await page.mouse.up();
      assert.equal((await measure()).total,0);
      console.log(JSON.stringify({stage,zone,press:pressed.total,drag:dragged.total,fixed:dragged.fixed}));
    }
    if (stage==='layers') {
      const events=new URL('continuation.html',base);
      events.searchParams.set('manifest',character.href);
      await page.goto(events.href);
      await page.waitForSelector('#voice:enabled');
      const canvas=page.locator('#actor-window');
      const rect=await canvas.boundingBox();
      await page.mouse.move(rect.x+rect.width*.85,rect.y+rect.height*.65);
      await page.mouse.down();
      await page.waitForFunction(()=>document.querySelector('#screen-status').textContent.includes('持续按压'));
      // Hashing precedes presentation in the recorder, so wait for its drawn frame.
      const deadline=Date.now()+5000;
      while (await canvas.evaluate(portraitHash)!==rightPress) {
        assert(Date.now()<deadline,'recorder failed to present the same layered pose');
        await page.evaluate(()=>new Promise(requestAnimationFrame));
      }
      await page.keyboard.press('v');
      await page.waitForSelector('#order:not([hidden])');
      const receipt=await page.locator('#order').evaluate(async a=>(await fetch(a.href)).json());
      assert.equal(receipt.parent.hash,rightPress);
      await page.mouse.up();
      console.log(JSON.stringify({stage,parentFrame:'layered right press',sha256:rightPress}));
    }
    await page.close();
  }
} finally {
  await browser.close();
}
