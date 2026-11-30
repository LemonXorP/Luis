// A continuous textured mesh keeps the eyes, costume and extremities on one registered surface.
(() => {
  'use strict';
  const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
  function smooth(a, b, x) {
    const t = clamp((x - a) / (b - a));
    return t * t * (3 - 2 * t);
  }
  const gait = (t, duration) => t >= 0 && t <= duration ? Math.sin(Math.PI * t / duration) ** 2 : 0;
  const lengths = { nod: 1000, bow: 1650, blink: 360 };
  function pose({ timeMs, action = 'idle', actionMs = 0, lookX = 0, lookY = 0, mouth = 0, reduced = false }) {
    const t = timeMs / 1000;
    const motion = reduced ? 0 : 1;
    const nod = action === 'nod' ? gait(actionMs, lengths.nod) : 0;
    const bow = action === 'bow' ? gait(actionMs, lengths.bow) : 0;
    const autoBlink = motion * gait((timeMs + 1600) % 4100, 205);
    const blink = action === 'blink' ? gait(actionMs, lengths.blink) : autoBlink;
    return {
      breath: motion * Math.sin(t * Math.PI / 2.1), swing: motion * Math.sin(t * 1.08),
      hair: motion * Math.sin(t * 1.38 - .65), nod, bow, blink: smooth(.12, .65, blink),
      mouth: clamp(mouth), lookX: clamp(lookX, -1, 1), lookY: clamp(lookY, -1, 1)
    };
  }
  // Front-view landmarks, registered to the same standing height as the supplied reference.
  const masterHeight=1355, widthScale=1.115;
  const masterY=[0,7,554,663,805,1116,1234,1335,1355];
  const refY=[54,185,213,251,320,325,339];
  const targetY=[0,...refY.map(y=>7+(y-54)*(1335-7)/(339-54)),1355];
  function registeredY(v) {
    const y=v*masterHeight;
    let i=1;
    while(i<masterY.length-1 && y>masterY[i]) i++;
    const part=(y-masterY[i-1])/(masterY[i]-masterY[i-1]);
    return (targetY[i-1]+part*(targetY[i]-targetY[i-1]))/masterHeight;
  }
  const rowPositions=[...new Set([...Array.from({length:41},(_,i)=>i/40),...masterY.map(y=>y/masterHeight)])].sort((a,b)=>a-b);
  // Bind the fringe, cheeks and eyes as one head. The shoes lie below the last moving weights.
  function deform(u, v, p, out, i) {
    const head = 1 - smooth(.47, .76, v);
    const torso = 1 - smooth(.62, .815, v);
    const side = Math.abs(u - .5);
    const direction = u < .5 ? -1 : 1;
    const hair = smooth(.19, .36, side) * smooth(.38, .61, v) * (1 - smooth(.69, .81, v));
    const hand = (1 - smooth(.025, .115, Math.abs(side - .193))) * (1 - smooth(.025, .124, Math.abs(v - .67)));
    const skirt = smooth(.08, .26, side) * smooth(.65, .73, v) * (1 - smooth(.735, .815, v));
    const lean = p.lookX * .040 + p.swing * .006;
    const dx = (head * .66 + torso * .34) * lean
      + direction * (hand * p.bow * .014 + skirt * p.bow * .012)
      + hair * (p.hair * .006 - p.lookX * .008 + direction * p.bow * .014)
      + (u - .5) * head * (p.nod * .016 + p.bow * .025);
    const dy = (head * .88 + torso * .12) * (p.breath * .0027 + p.lookY * .010)
      + head * (p.nod * .024 + p.bow * .041)
      + (1 - v) * head * (p.nod * .025 + p.bow * .056)
      - hand * p.bow * .014 - skirt * p.bow * .010
      + (u - .5) * head * lean * .75;
    const width=1+(widthScale-1)*(1-smooth(.815,.92,v));
    out[i] = .5+(u + dx-.5)*width;
    out[i + 1] = registeredY(v) + dy;
  }
  function frame(canvas, source) {
    const r = canvas.getBoundingClientRect();
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(1, Math.round(r.width * ratio));
    const height = Math.max(1, Math.round(r.height * ratio));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const top = Math.min(r.height * .17, r.width < 610 ? 58 : 20) * ratio;
    const foot = height * .042;
    const scale = Math.min((height - top - foot) / source.height, width * .94 / source.width);
    const w = source.width * scale, h = source.height * scale;
    return { width, height, w, h, x: (width - w) / 2, y: height - h - foot };
  }
  function gpu(canvas, images) {
    const gl = canvas.getContext('webgl', {alpha:true, antialias:true, depth:false, stencil:false});
    if (!gl) throw Error('WebGL unavailable');
    function compile(type, code) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader,code); gl.compileShader(shader);
      if (!gl.getShaderParameter(shader,gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
      return shader;
    }
    const program = gl.createProgram();
    gl.attachShader(program,compile(gl.VERTEX_SHADER,`
      attribute vec2 aPoint, aUV;
      uniform vec2 uOffset, uScale;
      varying vec2 uv;
      void main(){ uv=aUV; gl_Position=vec4(uOffset+aPoint*uScale,0.,1.); }`));
    gl.attachShader(program,compile(gl.FRAGMENT_SHADER,`
      precision mediump float;
      varying vec2 uv;
      uniform sampler2D front, blink, mouth;
      uniform vec2 expression;
      void main(){
        vec2 lip=vec2(581./1161.,623./1355.);
        vec2 aperture=mix(vec2(.72,.11),vec2(1.),expression.y);
        vec4 c=texture2D(front,uv), e=texture2D(blink,uv);
        vec4 m=texture2D(mouth,lip+(uv-lip)/aperture);
        c.rgb=mix(c.rgb,e.rgb,e.a*expression.x);
        c.rgb=mix(c.rgb,m.rgb,m.a*smoothstep(0.,.075,expression.y));
        gl_FragColor=vec4(c.rgb*c.a,c.a);
      }`));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    ['front','blink','mouth'].forEach((name,index) => {
      gl.activeTexture(gl.TEXTURE0+index);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,images[name]);
      gl.uniform1i(gl.getUniformLocation(program,name),index);
    });
    const columns = 22, rows = rowPositions.length-1;
    const uv = new Float32Array((columns+1)*(rows+1)*2), points = new Float32Array(uv.length);
    const indices = [];
    for (let y=0;y<=rows;y++) for (let x=0;x<=columns;x++) {
      const n=y*(columns+1)+x;
      uv[n*2]=x/columns; uv[n*2+1]=rowPositions[y];
      if(x<columns && y<rows) indices.push(n,n+1,n+columns+1,n+1,n+columns+2,n+columns+1);
    }
    function attribute(name,data,usage) {
      const b=gl.createBuffer(), location=gl.getAttribLocation(program,name);
      gl.bindBuffer(gl.ARRAY_BUFFER,b); gl.bufferData(gl.ARRAY_BUFFER,data,usage);
      gl.enableVertexAttribArray(location); gl.vertexAttribPointer(location,2,gl.FLOAT,false,0,0);
      return b;
    }
    attribute('aUV',uv,gl.STATIC_DRAW);
    const vertex=attribute('aPoint',points,gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,new Uint16Array(indices),gl.STATIC_DRAW);
    const offset=gl.getUniformLocation(program,'uOffset'), scale=gl.getUniformLocation(program,'uScale');
    const expression=gl.getUniformLocation(program,'expression');
    return { name:'webgl', draw(p) {
      const f=frame(canvas,images.front);
      gl.viewport(0,0,f.width,f.height); gl.clear(gl.COLOR_BUFFER_BIT);
      for(let i=0;i<uv.length;i+=2) deform(uv[i],uv[i+1],p,points,i);
      gl.bindBuffer(gl.ARRAY_BUFFER,vertex); gl.bufferSubData(gl.ARRAY_BUFFER,0,points);
      gl.uniform2f(offset,2*f.x/f.width-1,1-2*f.y/f.height);
      gl.uniform2f(scale,2*f.w/f.width,-2*f.h/f.height);
      gl.uniform2f(expression,p.blink,p.mouth);
      gl.drawElements(gl.TRIANGLES,indices.length,gl.UNSIGNED_SHORT,0);
    }};
  }
  // Local file origins may forbid WebGL texture upload. Canvas 2D may still draw those images.
  function bands(canvas, images) {
    const ctx=canvas.getContext('2d');
    const texture=document.createElement('canvas');
    texture.width=images.front.width; texture.height=images.front.height;
    const paint=texture.getContext('2d');
    let lastKey='';
    const edge=new Float32Array(4);
    return { name:'canvas2d', draw(p) {
      const f=frame(canvas,images.front);
      const blink=Math.round(p.blink*6)/6, mouth=Math.round(p.mouth*20)/20, key=[blink,mouth].join('/');
      if(key!==lastKey) {
        paint.clearRect(0,0,texture.width,texture.height);
        paint.globalAlpha=1; paint.drawImage(images.front,0,0);
        paint.globalAlpha=blink; paint.drawImage(images.blink,0,0);
        if(mouth>0) {
          const sx=.72+.28*mouth, sy=.11+.89*mouth;
          paint.globalAlpha=smooth(0,.075,mouth);
          paint.drawImage(images.mouth,550,596,62,53,581-31*sx,623-27*sy,62*sx,53*sy);
        }
        paint.globalAlpha=1; lastKey=key;
      }
      ctx.clearRect(0,0,f.width,f.height);
      const rows=Math.min(150,Math.ceil(f.h/3));
      let y=0;
      for(let i=0;i<rows;i++) {
        const v=i/rows, next=(i+1)/rows;
        deform(0,v,p,edge,0); deform(1,v,p,edge,2);
        if(i===0) y=Math.round(f.y+f.h*(edge[1]+edge[3])/2);
        const x=f.x+f.w*edge[0], w=f.w*(edge[2]-edge[0]);
        deform(.5,next,p,edge,0);
        const bottom=Math.round(f.y+f.h*edge[1]);
        if(bottom>y) ctx.drawImage(texture,0,v*texture.height,texture.width,(next-v)*texture.height,x,y,w,bottom-y);
        y=bottom;
      }
    }};
  }
  async function load() {
    const names=['front','blink','mouth'];
    const pairs=await Promise.all(names.map(name => new Promise((resolve,reject) => {
      const image=new Image();
      image.onload=()=>resolve([name,image]);
      image.onerror=()=>reject(new Error('无法载入 '+name+'.png'));
      image.src='assets/'+name+'.png';
    })));
    const images=Object.fromEntries(pairs);
    for(const image of Object.values(images)) {
      if(image.width!==images.front.width || image.height!==images.front.height) throw Error('表情贴图与母版尺寸不匹配');
    }
    let canvas=document.querySelector('#avatar');
    function fallback() {
      const fresh=canvas.cloneNode(false);
      canvas.replaceWith(fresh); canvas=fresh;
      return bands(canvas,images);
    }
    let renderer;
    try { renderer=location.protocol==='file:' ? bands(canvas,images) : gpu(canvas,images); }
    catch { renderer=fallback(); }
    canvas.addEventListener('webglcontextlost', event=>{
      event.preventDefault(); renderer=fallback();
    },{once:true});
    return {get name(){return renderer.name;}, draw(p){renderer.draw(p);}};
  }
  window.WhaleAvatar={load,pose,deform,lengths,rowPositions,registration:{masterY,targetY,refY,widthScale}};
})();
