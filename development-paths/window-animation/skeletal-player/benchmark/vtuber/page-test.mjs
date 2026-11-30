import assert from 'node:assert/strict';
import {createRequire} from 'node:module';

const {chromium} = createRequire(import.meta.url)(process.env.LUIS_PLAYWRIGHT_MODULE || 'playwright');
const player = process.argv[2];
if (!player) throw Error('Supply the served skeletal-player/ URL.');
const browser = await chromium.launch({executablePath:process.env.LUIS_CHROME_PATH});
async function pixels(page) {
  return page.locator('#character').evaluate(canvas => {
    const rgba=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
    let hash=2166136261;
    for (const v of rgba) hash=Math.imul(hash^v,16777619);
    return hash;
  });
}
async function seek(page,ms) {
  await page.locator('#timeline').evaluate((node,value)=>{
    node.value=String(value);node.dispatchEvent(new Event('input',{bubbles:true}));
  },ms);
  await page.waitForFunction(ms=>document.querySelector('#stage').dataset.mode==='paused' &&
    Number(document.querySelector('#time').value)===ms/1000,ms);
  return pixels(page);
}
try {
  for (const width of [390,1280]) {
    const page=await browser.newPage({viewport:{width,height:850},reducedMotion:'no-preference'});
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto(new URL('?vtuber=on',player).href);
    const stage=page.locator('#stage'), vtuber=page.locator('#vtuber');
    await page.waitForSelector('#stage[data-ready="true"]');
    assert(await vtuber.isChecked());
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    await page.locator('label[for=vtuber]').click();
    await page.waitForSelector('#stage[data-vtuber="off"]');
    await page.waitForTimeout(100);
    const baseline=await pixels(page);
    await page.waitForTimeout(270);
    assert.equal(await pixels(page),baseline);
    await page.locator('label[for=vtuber]').click();
    await page.waitForSelector('#stage[data-vtuber="on"]');
    await page.waitForTimeout(300);
    const idle=await pixels(page);
    await page.waitForTimeout(300);
    assert.notEqual(await pixels(page),idle);
    const blink=await seek(page,1520);
    await page.waitForTimeout(270);
    assert.equal(await pixels(page),blink, 'Paused motion moved');
    assert.notEqual(await seek(page,1150),blink);
    assert.equal(await seek(page,1520),blink,'Seeking changed the phase or sample');
    await page.locator('#reset').click();
    await page.waitForSelector('#stage[data-mode="manual"]');
    await stage.scrollIntoViewIfNeeded();
    const art=await page.locator('#art').boundingBox();
    const x=art.x+art.width*.39, y=art.y+art.height*.67;
    await page.mouse.move(x,y);await page.mouse.down();
    await page.waitForSelector('#stage[data-phase="press"][data-zone="left"]');
    await page.mouse.move(x+26,y-2,{steps:8});
    await page.waitForSelector('#stage[data-phase="drag"]');
    await page.mouse.up();await page.waitForSelector('#stage[data-phase="idle"]');
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.waitForSelector('#stage[data-vtuber="off"]');
    assert(await vtuber.isDisabled());
    await page.waitForTimeout(100);
    const reduced=await pixels(page);
    await page.waitForTimeout(280);
    assert.equal(await pixels(page),reduced);
    await page.emulateMedia({reducedMotion:'no-preference'});
    await page.waitForSelector('#stage[data-vtuber="on"]');
    assert(await vtuber.isEnabled());
    assert.deepEqual(errors,[]);
    console.log(width+'px passed: toggle, idle pixels, pause, seek, manual drag and reduced motion.');
    await page.close();
  }
} finally {await browser.close();}
