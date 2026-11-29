const utf8 = new TextDecoder('utf-8', {fatal:true});
const png = [137,80,78,71,13,10,26,10];

function resolvePath(entry, name) {
  if (typeof name !== 'string' || !name.trim() || /[\\:#?\0]/.test(name) || name.startsWith('/')) {
    throw Error('模型引用必须是包内相对路径 · ' + name);
  }
  const parts = entry.split('/').slice(0,-1);
  for (const part of name.split('/')) {
    if (part === '.' || part === '') continue;
    if (part === '..') {
      if (!parts.length) throw Error('引用超出所选目录 · ' + name);
      parts.pop();
    } else parts.push(part);
  }
  return parts.join('/');
}

function references(ref) {
  if (!ref || !Array.isArray(ref.Textures) || !ref.Textures.length) throw Error('模型缺少贴图清单');
  const items = [['moc',ref.Moc], ...ref.Textures.map(path => ['texture',path])];
  for (const key of ['DisplayInfo','Pose','Physics','UserData']) {
    if (key in ref) items.push(['json',ref[key]]);
  }
  for (const item of ref.Expressions ?? []) items.push(['json',item.File]);
  for (const group of Object.values(ref.Motions ?? {})) {
    for (const item of group) {
      items.push(['json',item.File]);
      if (item.Sound) items.push(['sound',item.Sound]);
    }
  }
  return items;
}

async function digest(bytes) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)), n => n.toString(16).padStart(2,'0')).join('');
}

// read(path) returns a Uint8Array from the caller's file map. No URLs are fetched.
export async function inspectPackage(entry, read) {
  if (!entry.endsWith('.model3.json')) throw Error('请选择 .model3.json');
  const settings = await read(entry);
  const json = JSON.parse(utf8.decode(settings));
  if (json.Version !== 3) throw Error('需要 Version 3 的模型清单');
  const files = [{path:entry, kind:'model', bytes:settings.byteLength, sha256:await digest(settings)}];
  const seen = new Set();
  for (const [kind, name] of references(json.FileReferences)) {
    const path = resolvePath(entry,name);
    if (seen.has(kind + '/' + path)) continue;
    seen.add(kind + '/' + path);
    const bytes = await read(path);
    if (!bytes?.length) throw Error('文件为空 · ' + path);
    if (kind === 'moc' && (bytes.length < 64 || String.fromCharCode(...bytes.subarray(0,4)) !== 'MOC3')) throw Error('MOC3 文件头无效 · ' + path);
    if (kind === 'texture' && (bytes.length < 33 || !png.every((k,i) => bytes[i] === k) ||
      String.fromCharCode(...bytes.subarray(12,16)) !== 'IHDR')) throw Error('PNG 贴图文件头无效 · ' + path);
    if (kind === 'json') JSON.parse(utf8.decode(bytes));
    files.push({path,kind,bytes:bytes.byteLength,sha256:await digest(bytes)});
  }
  return {schema:'luis.cubism-preflight.v1',stage:'file-references-checked',entry,files};
}
