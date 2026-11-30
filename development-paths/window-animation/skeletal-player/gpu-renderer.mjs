// The local inverse UV displacement and the final body UVs come from the same
// authored triangles used by the CPU reference. GL rasterizes texel centres;
// all internal textures use design y-down coordinates, including framebuffer rows.
const position = `#version 300 es
layout(location=0) in vec2 posed;
layout(location=1) in vec2 rest;
uniform vec2 size;
out vec2 uv;
out vec2 delta;
void main(){
  gl_Position=vec4(2.0*posed/size-1.0,0,1);
  uv=rest;
  delta=rest-posed;
}`;
const quad = `#version 300 es
void main(){
  vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
  gl_Position=vec4(2.0*p-1.0,0,1);
}`;
const header = `#version 300 es
precision highp float;
precision highp int;
out vec4 result;
`;
const encode = header+`
in vec2 delta;
void main(){
  // Two UNORM8 bytes per signed displacement component. 1/512 design px
  // resolution, ±64 px capacity (all five authored bones fit within 25 px).
  vec2 n=roundEven(delta*512.0)+32768.0;
  result=vec4(floor(n.x/256.0),mod(n.x,256.0),floor(n.y/256.0),mod(n.y,256.0))/255.0;
}`;
const assemble = header+`
uniform sampler2D stage,rear,face,front,shadow,lashes,expressionTex,correction;
uniform sampler2D headMap,leftMap,rightMap,leftLockMap,rightLockMap;
uniform vec2 size;
uniform int view;
uniform bool correctRest;
vec2 offsetAt(sampler2D src,ivec2 p){
  vec4 b=round(texelFetch(src,p,0)*255.0);
  return (vec2(b.x*256.0+b.y,b.z*256.0+b.w)-32768.0)/512.0;
}
vec4 quant(vec4 c){return roundEven(c*255.0)/255.0;}
vec4 over(vec4 src,vec4 dst){return quant(src+(1.0-src.a)*dst);}
void main(){
  ivec2 i=ivec2(gl_FragCoord.xy);
  vec2 faceUV=gl_FragCoord.xy+offsetAt(leftMap,i)+offsetAt(rightMap,i);
  vec2 hairUV=gl_FragCoord.xy+offsetAt(headMap,i)+offsetAt(leftLockMap,i)+offsetAt(rightLockMap,i);
  vec4 dst=texelFetch(rear,i,0);
  if(view==0) dst=over(dst,texelFetch(stage,i,0));
  if(view==1) dst=quant(dst*(1.0-texelFetch(face,i,0).a));
  else {
    vec4 skin=quant(texture(face,faceUV/size));
    ivec2 e=i-ivec2(164,225);
    if(all(greaterThanEqual(e,ivec2(0))) && all(lessThan(e,textureSize(expressionTex,0))))
      skin=over(texelFetch(expressionTex,e,0),skin);
    if(view==0){
      vec4 shade=quant(texture(shadow,hairUV/size));
      skin=quant(vec4(shade.rgb*skin.a+skin.rgb*(1.0-shade.a),skin.a));
      dst=over(skin,dst);
    } else dst=skin;
  }
  if(view!=2) dst=over(quant(texture(front,hairUV/size)),dst);
  if(view==0) dst=over(texelFetch(lashes,i,0),dst);
  if(correctRest && view==0) dst+=texelFetch(correction,i,0)-vec4(128.0/255.0);
  result=dst;
}`;
const bodyPosition=position.replace('2.0*posed/size-1.0','(2.0*posed/size-1.0)*vec2(1,-1)');
const paintBody=header+`
uniform sampler2D portrait,support,background;
uniform vec2 size;
uniform bool transparent;
in vec2 delta;
void main(){
  ivec2 at=ivec2(gl_FragCoord.x,size.y-gl_FragCoord.y);
  vec2 uv=vec2(at)+0.5+delta;
  ivec2 p=clamp(at+ivec2(floor(delta)),ivec2(0),ivec2(size)-1);
  if(!transparent && texelFetch(support,p,0).g==0.0){
    result=texelFetch(support,at,0).r>0.0 ? texelFetch(background,at,0) : texelFetch(portrait,at,0);
  }else result=texture(portrait,uv/size);
}`;

function program(gl,vertex,fragment){
  function compile(type,source){
    const shader=gl.createShader(type);
    gl.shaderSource(shader,source);gl.compileShader(shader);
    if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
    return shader;
  }
  const v=compile(gl.VERTEX_SHADER,vertex),f=compile(gl.FRAGMENT_SHADER,fragment),p=gl.createProgram();
  gl.attachShader(p,v);gl.attachShader(p,f);gl.linkProgram(p);
  gl.deleteShader(v);gl.deleteShader(f);
  if(!gl.getProgramParameter(p,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(p));
  return p;
}

export function createGpuPainter({width,height,meshes,bodyMesh,plates,background,coverage,reference,drawFace}){
  const canvas=Object.assign(document.createElement('canvas'),{width,height});
  const gl=canvas.getContext('webgl2',{alpha:true,antialias:false,depth:false,stencil:false,premultipliedAlpha:true,preserveDrawingBuffer:false});
  if(!gl) throw Error('WebGL 2 unavailable');
  try {
    gl.disable(gl.DITHER);
    gl.disable(gl.BLEND);
    const mapProgram=program(gl,position,encode),mixProgram=program(gl,quad,assemble),
      bodyProgram=program(gl,bodyPosition,paintBody);
    function texture(data,w=width,h=height,linear=false){
      const tex=gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D,tex);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,linear?gl.LINEAR:gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,linear?gl.LINEAR:gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,false);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA8,w,h,0,gl.RGBA,gl.UNSIGNED_BYTE,data);
      return tex;
    }
    function imageTexture(image){
      const tex=texture(null,width,height,true);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,true);
      gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,gl.RGBA,gl.UNSIGNED_BYTE,image);
      return tex;
    }
    function target(linear=false){
      const tex=texture(null,width,height,linear),fb=gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER,fb);gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,tex,0);
      if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE) throw Error('Incomplete render target');
      return {tex,fb};
    }
    function geometry(mesh){
      const vao=gl.createVertexArray();
      gl.bindVertexArray(vao);
      function attr(index,data,usage){
        const buf=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,buf);gl.bufferData(gl.ARRAY_BUFFER,data,usage);
        gl.enableVertexAttribArray(index);gl.vertexAttribPointer(index,2,gl.FLOAT,false,0,0);
        return buf;
      }
      const posed=attr(0,mesh.rest,gl.DYNAMIC_DRAW);
      attr(1,mesh.rest,gl.STATIC_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,gl.createBuffer());gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,mesh.indices,gl.STATIC_DRAW);
      return {vao,posed,n:mesh.indices.length};
    }
    function triangles(geo,vertices){
      gl.bindVertexArray(geo.vao);gl.bindBuffer(gl.ARRAY_BUFFER,geo.posed);
      gl.bufferSubData(gl.ARRAY_BUFFER,0,vertices);gl.drawElements(gl.TRIANGLES,geo.n,gl.UNSIGNED_SHORT,0);
    }
    const body=geometry(bodyMesh),quadVao=gl.createVertexArray();
    const activeMaps=meshes.map(mesh=>({...target(),geometry:geometry(mesh),active:false}));
    const bindings=Object.fromEntries(Object.entries(plates).map(([k,im])=>[k,imageTexture(im)]));
    const expressionCanvas=Object.assign(document.createElement('canvas'),{width:250,height:134});
    const expressionCtx=expressionCanvas.getContext('2d',{willReadFrequently:true});
    expressionCtx.translate(-164,-225);
    bindings.expressionTex=texture(null,250,134);
    bindings.correction=texture(null);
    for(const [i,name] of ['headMap','leftMap','rightMap','leftLockMap','rightLockMap'].entries())
      bindings[name]=activeMaps[i].tex;
    const assembled=target(true);
    const support=new Uint8Array(4*width*height);
    // Preserve coverage even when a covered corner has zero interpolation
    // weight. Fractional filtering of the binary mask can reveal old edge ink.
    for(let i=0;i<coverage.length;i++){
      support[4*i]=coverage[i]?255:0;
      support[4*i+1]=(coverage[i]||coverage[i+1]||coverage[i+width]||coverage[i+width+1])?255:0;
    }
    const bodyBindings={portrait:assembled.tex,support:texture(support),background:texture(background)};
    function samplerBindings(p,inputs){
      gl.useProgram(p);
      const entries=Object.entries(inputs);
      entries.forEach(([name],i)=>gl.uniform1i(gl.getUniformLocation(p,name),i));
      gl.uniform2f(gl.getUniformLocation(p,'size'),width,height);
      return ()=>entries.forEach(([name],i)=>{
        gl.activeTexture(gl.TEXTURE0+i);gl.bindTexture(gl.TEXTURE_2D,inputs[name]);
      });
    }
    const bindMix=samplerBindings(mixProgram,bindings),bindBody=samplerBindings(bodyProgram,bodyBindings);
    const viewLoc=gl.getUniformLocation(mixProgram,'view'),correct=gl.getUniformLocation(mixProgram,'correctRest'),
      transparent=gl.getUniformLocation(bodyProgram,'transparent');
    gl.useProgram(mapProgram);gl.uniform2f(gl.getUniformLocation(mapProgram,'size'),width,height);
    gl.clearColor(128/255,0,128/255,0);
    for(const map of activeMaps){gl.bindFramebuffer(gl.FRAMEBUFFER,map.fb);gl.clear(gl.COLOR_BUFFER_BIT);}
    function mix(view,corrected){
      gl.bindFramebuffer(gl.FRAMEBUFFER,assembled.fb);gl.useProgram(mixProgram);bindMix();
      gl.uniform1i(viewLoc,view);gl.uniform1i(correct,corrected);
      gl.bindVertexArray(quadVao);gl.drawArrays(gl.TRIANGLES,0,3);
    }
    mix(0,false);
    const rest=new Uint8Array(width*height*4);
    gl.readPixels(0,0,width,height,gl.RGBA,gl.UNSIGNED_BYTE,rest);
    for(let i=0;i<rest.length;i++) rest[i]=128+reference[i]-rest[i];
    gl.bindTexture(gl.TEXTURE_2D,bindings.correction);gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,width,height,gl.RGBA,gl.UNSIGNED_BYTE,rest);
    const startupError=gl.getError();if(startupError) throw Error('GL setup '+startupError);
    return {
      canvas,
      lost:()=>gl.isContextLost(),
      draw(vertices,bodyVertices,pressure,view){
        gl.useProgram(mapProgram);
        for(const [i,map] of activeMaps.entries()){
          if(!vertices[i] && !map.active) continue;
          gl.bindFramebuffer(gl.FRAMEBUFFER,map.fb);gl.clear(gl.COLOR_BUFFER_BIT);
          if(vertices[i]) triangles(map.geometry,vertices[i]);
          map.active=Boolean(vertices[i]);
        }
        expressionCtx.clearRect(164,225,250,134);
        drawFace(expressionCtx,pressure);
        gl.bindTexture(gl.TEXTURE_2D,bindings.expressionTex);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,true);
        gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,gl.RGBA,gl.UNSIGNED_BYTE,expressionCanvas);
        mix(view==='composite'?0:view==='hair'?1:2,true);
        gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.useProgram(bodyProgram);bindBody();
        gl.uniform1i(transparent,view!=='composite');
        triangles(body,bodyVertices);
      }
    };
  } catch(error){
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    throw error;
  }
}
