// A classic deferred script also runs when the HTML was opened from Finder.
(() => {
  const {module: entry, page, status} = document.currentScript.dataset;
  const message = document.getElementById(status);
  if (location.protocol !== 'file:') {
    import(new URL(entry, location.href).href).catch(error => {
      message.textContent = '演示程序载入失败：' + error.message;
    });
    return;
  }

  const published = new URL('https://doyoulikelin-wq.github.io/Luis/development-paths/window-animation/');
  const root = new URL('./', document.currentScript.src);
  const target = new URL(page, published);
  const params = new URLSearchParams(location.search);
  const characters = ['example/character.json', 'examples/apricot/character.json'];
  const layers = 'examples/apricot/layers/manifest.json';
  const viewer = page === 'layering/index.html';
  const known = viewer ? {bundle:[layers], character:[characters[1]]} : {manifest:characters};
  const defaultBundle = new URL(layers, root);
  function isPublishedSample() {
    for (const [key, paths] of Object.entries(known)) {
      const value = params.get(key);
      if (!value) continue;
      const base = key === 'character' ? defaultBundle : location.href;
      const asset = new URL(value, base);
      const match = paths.find(path => new URL(path, root).href === asset.href || new URL(path, published).href === asset.href);
      if (!match) return false;
      target.searchParams.set(key, new URL(match, published).href);
    }
    return true;
  }
  try {
    if (isPublishedSample()) {
      message.textContent = '正在打开在线角色演示……';
      location.replace(target.href);
      return;
    }
  } catch { /* A malformed custom asset URL can still be corrected locally. */ }

  const local = new URL(page, 'http://127.0.0.1:8774/development-paths/window-animation/');
  local.search = location.search;
  const link = document.createElement('a');
  link.href = local.href;
  link.textContent = '打开本机预览';
  message.replaceChildren('自定义角色需要本机预览。在 Luis 仓库根目录运行 ',
    Object.assign(document.createElement('code'), {textContent:'python3 -m http.server 8774 --bind 127.0.0.1'}),
    '，然后', link, '。');
})();
