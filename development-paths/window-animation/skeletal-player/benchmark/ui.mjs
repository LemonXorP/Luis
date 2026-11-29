import assert from 'node:assert/strict';

export async function testUI(browser,url,mobile) {
  const width=mobile?390:1280;
  const context=await browser.newContext({viewport:{width,height:900},isMobile:mobile,hasTouch:mobile,deviceScaleFactor:1});
  const page=await context.newPage(), errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  const checks={};
  try {
    await page.goto(url);
    const stage=page.locator('#stage');
    await page.waitForFunction(()=>document.querySelector('#stage')?.dataset.ready==='true');
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
    const show=async()=>{await stage.scrollIntoViewIfNeeded();return page.locator('#character').boundingBox();};
    const wait=async(phase,zone)=>page.waitForFunction(([phase,zone])=>{
      const state=document.querySelector('#stage').dataset;
      return state.phase===phase && (!zone || state.zone===zone);
    },[phase,zone],{timeout:3000});
    const client=await context.newCDPSession(page);
    async function input(type,x,y) {
      if (mobile) {
        const kind={down:'touchStart',move:'touchMove',up:'touchEnd',cancel:'touchCancel'}[type];
        await client.send('Input.dispatchTouchEvent',{type:kind,touchPoints:['down','move'].includes(type)?[{x,y,id:1}]:[]});
      } else if (type==='down') {
        await page.mouse.move(x,y); await page.mouse.down();
      } else if (type==='move') await page.mouse.move(x,y);
      else await page.mouse.up();
    }
    const finger=async(type,p)=>input(type,...(p??[0,0]));
    const hash=()=>page.locator('#character').evaluate(async c=>{
      await new Promise(ok=>requestAnimationFrame(ok));
      const data=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
      return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),x=>x.toString(16).padStart(2,'0')).join('');
    });
    const neutral=await hash();
    const positions={head:[274,145],left:[221,326],right:[357,326]};
    const edges={head:[285,65],left:[75,310],right:[500,310]};
    for (const [location,points] of Object.entries({drawing:positions,edge:edges})) {
      for (const [zone,[x,y]] of Object.entries(points)) {
        const box=await show();
        const p=[box.x+x/570*box.width,box.y+y/475*box.height];
        await finger('down',p); await wait('press',zone);
        await page.waitForTimeout(200);
        const pressed=await hash(); assert.notEqual(pressed,neutral);
        if (location==='drawing') {
          await finger('move',[p[0]+1,p[1]+1]); await wait('press',zone);
          await page.waitForTimeout(620); assert.equal(await hash(),pressed);
          const direction=zone==='right'?-1:1;
          await finger('move',[p[0]+direction*28,p[1]+4]); await wait('drag',zone);
          await page.waitForTimeout(125); assert.notEqual(await hash(),pressed);
          await finger('move',[p[0]-direction*17,p[1]-4]); await wait('drag',zone);
        }
        await finger(mobile && zone==='right' && location==='drawing'?'cancel':'up');
        await wait('idle'); assert.equal(await hash(),neutral);
        checks[location+'-'+zone]=true;
      }
    }
    const outsideBox=await show();
    const xy=(x,y)=>[outsideBox.x+x*outsideBox.width/570,outsideBox.y+y*outsideBox.height/475];
    await finger('down',xy(282,270)); await wait('outside');
    await finger('move',xy(357,326)); await wait('outside'); assert.equal(await hash(),neutral);
    await finger('up'); await wait('idle'); checks.outsideStaysUnclaimed=true;

    for (const id of ['bones','zones']) {
      const input=page.locator('#'+id), label=page.locator('label[for="'+id+'"]');
      const before=await input.isChecked(); await label.click();
      assert.equal(await input.isChecked(),!before);
      const group=id==='bones'?'#bone-shapes':'#zone-shapes';
      await page.waitForFunction(([selector,visible])=>{
        const g=document.querySelector(selector);
        return (!g.hasAttribute('hidden') && getComputedStyle(g).display!=='none' && g.children.length>0)===visible;
      },[group,!before]);
      await label.click(); checks[id+'Toggle']=true;
    }
    const seek=async time=>{
      const t=page.locator('#timeline');
      await t.evaluate((e,v)=>{e.value=String(v);e.dispatchEvent(new Event('input',{bubbles:true}));},time);
    };
    for (const clip of ['head','left','right','full']) {
      await page.locator('[data-clip="'+clip+'"]').click();
      await page.waitForFunction(()=>document.querySelector('#stage').dataset.mode==='playing');
      assert.equal(await page.locator('#timeline').getAttribute('max'),clip==='full'?'7200':'2400');
      await page.locator('#play').click();
      await page.waitForFunction(()=>document.querySelector('#stage').dataset.mode==='paused');
      const t=await page.locator('#timeline').inputValue(); await page.waitForTimeout(50);
      assert.equal(await page.locator('#timeline').inputValue(),t);
      await seek(1050); await wait('drag',clip==='full'?'head':clip); assert.notEqual(await hash(),neutral);
      checks['playPause-'+clip]=true;
    }
    await seek(1050); const forward=await hash();assert.notEqual(forward,neutral);
    await seek(1740); assert.notEqual(await hash(),forward);
    await seek(1050); assert.equal(await hash(),forward); checks.seekReproducesPose=true;
    const switchLayer=async view=>{
      await page.locator('label:has(input[name="layer-view"][value="'+view+'"])').click();
      await page.waitForFunction(v=>document.querySelector('#stage').dataset.view===v,view);
      return hash();
    };
    const isolated={};
    for(const view of ['hair','face']) {
      isolated[view]=await switchLayer(view);
      assert.notEqual(isolated[view],forward);
      assert.equal(await page.locator('#timeline').inputValue(),'1050');
      assert.equal(await stage.getAttribute('data-mode'),'paused');
      const hasAlpha=await page.locator('#character').evaluate(c=>{
        const d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
        let opaque=0,clear=0;
        for(let i=3;i<d.length;i+=4) { if(d[i]===255) opaque++; if(d[i]===0) clear++; }
        return opaque>5000 && clear>5000;
      });
      assert(hasAlpha,'Isolated '+view+' must include paint and transparency');
      checks[view+'ViewKeepsPausedPose']=true;
    }
    assert.notEqual(isolated.hair,isolated.face);
    assert.equal(await switchLayer('composite'),forward); checks.layerRoundTripIsExact=true;
    await page.locator('[data-clip="head"]').click();await show();
    const box=await page.locator('#character').boundingBox();
    await finger('down',[box.x+box.width*221/570,box.y+box.height*326/475]);
    await wait('press','left');assert.equal(await stage.getAttribute('data-mode'),'manual');
    await finger('up'); await wait('idle'); checks.touchInterruptsPlayback=true;
    await page.locator('#reset').click(); await wait('idle'); assert.equal(await hash(),neutral); checks.resetIsNeutral=true;
    assert.deepEqual(errors,[]);
    return {viewportWidth:width,input:mobile?'Chromium CDP touch; includes touchCancel':'Chromium mouse',checks,passed:true};
  } catch (cause) {
    const state=await page.locator('#stage').evaluate(el=>({...el.dataset}));
    throw new Error('UI check failed '+JSON.stringify({width,state,checks,errors}),{cause});
  } finally {await context.close();}
}
