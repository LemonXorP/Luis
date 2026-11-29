// Capture the exact rest composite used by Chromium's Canvas 2D implementation.
import {createRequire} from 'node:module';
import {readFile,writeFile} from 'node:fs/promises';
const here=new URL('./',import.meta.url);
const manifest=JSON.parse(await readFile(new URL('../../examples/apricot/layers/manifest.json',here)));
const names=manifest.layers.map(layer=>layer.file);
const {chromium}=createRequire(import.meta.url)(process.env.LUIS_PLAYWRIGHT_MODULE || 'playwright');
const browser=await chromium.launch({executablePath:process.env.LUIS_CHROME_PATH || undefined});
try {
  const page=await browser.newPage();
  await page.route('http://skin.test/**',async route=>{
    const name=new URL(route.request().url()).pathname.slice(1);
    if (!name) return route.fulfill({contentType:'text/html',body:'<!doctype html><canvas width="570" height="475"></canvas>'});
    if (!names.includes(name)) return route.abort();
    await route.fulfill({contentType:'image/png',body:await readFile(new URL(name,here))});
  });
  await page.goto('http://skin.test/');
  const uri=await page.evaluate(async names=>{
    const canvas=document.querySelector('canvas'),ctx=canvas.getContext('2d');
    const images=await Promise.all(names.map(async name=>{
      const image=new Image(); image.src=name; await image.decode(); return image;
    }));
    for (const image of images) ctx.drawImage(image,0,0);
    return canvas.toDataURL('image/png').split(',')[1];
  },names);
  await writeFile(new URL('neutral.png',here),Buffer.from(uri,'base64'));
} finally {
  await browser.close();
}
