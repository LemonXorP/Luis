import {createLayerRenderer, loadLayerRig} from '/layering/layer-renderer.mjs';

const labels = {head: '头顶', left: '屏左脸颊', right: '屏右脸颊'};
// The two detail views always use the same source coordinates in both rigs.
const crops = {head: [194, 95, 175, 64], left: [156, 293, 143, 52], right: [279, 293, 143, 52]};
const colors = {ink: '#172820', muted: '#52665c', canvas: '#f1f3ed', line: '#d3dbd2', green: '#00684f', amber: '#965625'};
const font = '"PingFang SC", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif';
const width = 960, height = 720;
const cards = [24, 491], cardWidth = 445;
const mainY = 130, mainWidth = 420, mainHeight = 350, zoomY = 523, zoomWidth = 420, zoomHeight = 153;

export async function setupFilm() {
  const [oldRig, newRig] = await Promise.all(['legacy', 'candidate'].map(tag =>
    loadLayerRig('/' + tag + '/examples/apricot/layers/manifest.json')));
  const models = [oldRig, newRig].map(rig => {
    const surface = document.createElement('canvas');
    return {surface, render: createLayerRenderer(surface, rig)};
  });
  const sheet = document.createElement('canvas');
  sheet.width = width;
  sheet.height = height;
  const pen = sheet.getContext('2d');
  const label = (value, x, y, size, weight = 500, color = colors.ink) => {
    pen.font = weight + ' ' + size + 'px ' + font;
    pen.fillStyle = color;
    pen.fillText(value, x, y);
  };
  const line = (x1, y1, x2, y2, color, thickness = 1) => {
    pen.beginPath(); pen.moveTo(x1, y1); pen.lineTo(x2, y2);
    pen.strokeStyle = color; pen.lineWidth = thickness; pen.stroke();
  };
  function circle(x, y, radius, color, thickness) {
    pen.beginPath(); pen.arc(x, y, radius, 0, Math.PI * 2);
    pen.strokeStyle = color; pen.lineWidth = thickness; pen.stroke();
  }
  function drawInput(x, zone, contact, trace, offsets) {
    const scale = mainWidth / newRig.width;
    const [ax, ay] = newRig.manifest.anchors[zone];
    // The anchor's neutral coordinate is the reference for evaluating the rig.
    // The input ring follows the finger in CSS coordinates, even outside a hit zone.
    const anchorX = x + ax * scale, anchorY = mainY + ay * scale;
    if (contact) {
      const touchX = x + (contact.x / trace.width) * mainWidth;
      const touchY = mainY + (contact.y / trace.height) * mainHeight;
      pen.save();
      pen.beginPath(); pen.rect(x, mainY, mainWidth, mainHeight); pen.clip();
      circle(touchX, touchY, 10, '#132324', 5);
      circle(touchX, touchY, 10, '#ffffff', 2.5);
      pen.restore();
    }
    if (Math.hypot(...offsets[zone]) > 0.01) {
      // A cross has an open center, so the texture at the contact anchor stays visible.
      for (const [dx, dy] of [[0,1],[0,-1],[1,0],[-1,0]]) {
        line(anchorX + dx * 4, anchorY + dy * 4, anchorX + dx * 10, anchorY + dy * 10, '#fff', 4);
        line(anchorX + dx * 4, anchorY + dy * 4, anchorX + dx * 10, anchorY + dy * 10, '#007966', 2);
      }
    }
  }
  function deltaInCrop(zone) {
    const area = crops[zone];
    const [a,b] = models.map(({surface}) => surface.getContext('2d').getImageData(...area).data);
    let delta = 0;
    for (let p = 0; p < a.length; p += 4) {
      delta += Math.abs(a[p]-b[p]) + Math.abs(a[p+1]-b[p+1]) + Math.abs(a[p+2]-b[p+2]);
    }
    return delta;
  }
  function render(frame, trace, contact, zone, action) {
    for (const model of models) model.render({offsets: frame.offsets});
    pen.fillStyle = colors.canvas; pen.fillRect(0, 0, width, height);
    label('杏栗 · 摸头与揉脸', 24, 45, 32, 650);
    label(action, 25, 76, 19, 550, colors.green);
    label((frame.tMs / 1000).toFixed(2) + ' s', 810, 48, 27, 600);
    label('同一输入逐帧回放', 791, 74, 17, 500, colors.muted);
    for (let i = 0; i < models.length; i++) {
      const x = cards[i], imageX = x + 12;
      pen.fillStyle = '#ffffff'; pen.fillRect(x, 89, cardWidth, 598);
      pen.fillStyle = i === 0 ? colors.amber : colors.green; pen.fillRect(x, 89, 5, 37);
      label(i === 0 ? '0.1.0　原始变形权重' : '0.1.1　修订变形权重', imageX + 1, 116, 22, 600);
      const {surface} = models[i];
      pen.drawImage(surface, imageX, mainY, mainWidth, mainHeight);
      drawInput(imageX, zone, contact, trace, frame.offsets);
      label(labels[zone] + '特写', imageX, 511, 19, 600);
      const crop = crops[zone];
      label('源图 ' + crop[2] + ' × ' + crop[3] + ' px', imageX + 267, 509, 15, 500, colors.muted);
      pen.drawImage(surface, ...crop, imageX, zoomY, zoomWidth, zoomHeight);
    }
    circle(35, 704, 6, '#172820', 2);
    label('触屏坐标', 47, 711, 16, 500, colors.muted);
    line(142, 704, 157, 704, colors.green, 2.5); line(150, 697, 150, 711, colors.green, 2.5);
    label('母版受力锚点', 165, 711, 16, 500, colors.muted);
    label('特写取自上方角色的同一渲染帧', 662, 711, 16, 500, colors.muted);
    return {jpeg: sheet.toDataURL('image/jpeg', 0.97).split(',')[1], cropDifference: deltaInCrop(zone)};
  }
  return render;
}
