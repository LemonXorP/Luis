"""Measure a bilateral vertical cheek section for the four registered Apricot frames."""
import argparse
import hashlib
import json
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont


HERE = Path(__file__).resolve().parent
SAMPLES = ('a1', 'a2', 'b1', 'b2')
SIDES = {'left': (120, 279), 'right': (294, 450)}
SKIN_LEVELS = ((184, 118, 100), (200, 130, 110), (216, 142, 120))
INK = '#21332f'
LEFT = '#007a6a'
RIGHT = '#6b3899'


def iris(frame, bounds):
    hue, sat, value = cv2.cvtColor(frame, cv2.COLOR_RGB2HSV).transpose(2, 0, 1)
    y, x = np.indices(hue.shape)
    within = (y > 205) & (y < 335) & (x > bounds[0]) & (x < bounds[1])
    green = within & (hue >= 24) & (hue <= 86) & (sat >= 42) & (value >= 47)
    count, labels, stats, centers = cv2.connectedComponentsWithStats(green.astype('uint8'), connectivity=8)
    if count < 2:
        raise ValueError('Iris cannot be located in the registered search region')
    index = 1 + np.argmax(stats[1:, cv2.CC_STAT_AREA])
    if stats[index, cv2.CC_STAT_AREA] < 1200:
        raise ValueError('Review the iris manually; this pilot only supports Apricot')
    return labels == index, int(np.floor(centers[index, 0] + .5))


def section(frame, iris_mask, x, levels):
    r, g, b = frame[:, x].astype('int16').T
    skin = (r >= levels[0]) & (g >= levels[1]) & (b >= levels[2]) & (r - g >= 10) & (g >= b)
    bottom = np.flatnonzero(iris_mask[:, x])[-1]
    first = next(y for y in range(bottom + 1, bottom + 11) if skin[y] and skin[y + 1])
    # Stop at the first sustained ink, hair or hand boundary along this column.
    end = next(y for y in range(first + 2, len(skin) - 1) if not (skin[y] or skin[y + 1]))
    return first, end - 1


def measure(frame, side):
    mask, cx = iris(frame, SIDES[side])
    top, bottom = section(frame, mask, cx, SKIN_LEVELS[1])
    sensitivity = []
    for x in range(cx - 2, cx + 3):
        for levels in SKIN_LEVELS:
            a, b = section(frame, mask, x, levels)
            sensitivity.append(b - a + 1)
    return {'eyeSide': side, 'x': cx, 'firstSkinY': top, 'lastSkinY': bottom,
            'skinHeightPx': bottom - top + 1,
            'sensitivityMinMaxPx': [min(sensitivity), max(sensitivity)]}


def font(size):
    try:
        return ImageFont.truetype('DejaVuSans.ttf', size)
    except OSError:
        return ImageFont.load_default(size=size)


def make_sheet(records):
    sheet = Image.new('RGB', (1160, 950), '#f7f5ef')
    draw = ImageDraw.Draw(sheet)
    draw.text((28, 14), 'Apricot | Visible cheek height', fill=INK, font=font(35))
    draw.text((29, 67), 'From just below the eye to the first lower boundary, at the iris centre (design pixels).',
              fill=INK, font=font(18))
    box = (151, 213, 421, 396)
    scale = 2
    for i, record in enumerate(records):
        x0, y0 = 28 + 566 * (i % 2), 112 + 414 * (i // 2)
        source = Image.open(HERE / record['frame']).convert('RGB').crop(box)
        photo = source.resize((source.width * scale, source.height * scale), Image.Resampling.NEAREST)
        sheet.paste(photo, (x0, y0 + 36))
        draw.text((x0, y0), record['sample'].upper(), fill=INK, font=font(22))
        for item, color, offset in zip(record['sections'], (LEFT, RIGHT), (82, 285)):
            x = x0 + scale * (item['x'] - box[0])
            ya, yb = (y0 + 36 + scale * (item[key] - box[1]) for key in ('firstSkinY', 'lastSkinY'))
            draw.line((x, ya, x, yb), fill=color, width=2)
            for y in (ya, yb):
                draw.line((x - 8, y, x + 8, y), fill='white', width=5)
                draw.line((x - 8, y, x + 8, y), fill=color, width=2)
            label = f"{item['eyeSide']} {item['skinHeightPx']} px, x={item['x']}"
            draw.text((x0 + offset, y0 + 4), label, fill=color, font=font(17))
    return sheet


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--write', action='store_true', help='Refresh cheek-clearance.json and .png')
    args = parser.parse_args()
    records = []
    for sample in SAMPLES:
        path = HERE / 'frames' / (sample + '.png')
        rgb = np.asarray(Image.open(path).convert('RGB'))
        if rgb.shape != (475, 570, 3):
            raise ValueError('Use the registered 570 x 475 frame')
        sections = [measure(rgb, side) for side in SIDES]
        records.append({'sample': sample, 'frame': 'frames/' + path.name,
                        'frameSHA256': hashlib.sha256(path.read_bytes()).hexdigest(), 'sections': sections})
    result = {
        'metric': 'continuousVerticalCheekSkinHeight', 'canvas': [570, 475],
        'coordinates': '左上原点，整数像素中心，按观看者分左右。高度包含首尾两行。',
        'method': '在每侧搜索框中取最大橄榄绿虹膜连通区，按颜色面积质心确定同侧 x。穿过虹膜和下眼线，取连续两行肤色的第一行，再取下方首次连续两行非肤色之前的一行。当前四图沿这八条线的下边界均为下颌。模型输入、角色判定及人工盲审不使用这些结果。',
        'sensitivity': '每边分别测试 x 的 −2 至 +2 像素与三组肤色亮度门槛，共 15 种组合。表中为实际高度最小值/最大值，用于表示对采样的敏感性；抽样误差、置信区间和人体肤色阈值均未据此估计。',
        'limits': '测量的是这一纵切面。可揉面积、横向余量、雀斑与下眼缘的局部间距以及拖动时的折叠需分别检验。本指标只适用于本次杏栗色板，无放行阈值。',
        'samples': records,
    }
    data = json.dumps(result, ensure_ascii=False, indent=2) + '\n'
    if args.write:
        (HERE / 'cheek-clearance.json').write_text(data, encoding='utf-8')
        make_sheet(records).save(HERE / 'cheek-clearance.png')
    print(data, end='')


if __name__ == '__main__':
    main()
