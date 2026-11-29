# 杏栗的 2D 骨骼播放器

[打开可触摸的播放器](https://doyoulikelin-wq.github.io/Luis/development-paths/window-animation/skeletal-player/) · [看同帧角色与骨骼的对照录像](https://doyoulikelin-wq.github.io/Luis/development-paths/window-animation/skeletal-player/interaction.mp4) · [动作实测](benchmark/README.md)

鼠标或手指按住发顶，停住会保持压姿，滑动后能顺着发束摸头。两侧脸颊可以直接揉，也保留了从屏幕两边起手的方式。松开或被系统取消时，角色从当前姿势回位。打开「触区」可看起手矩形和角色本体的椭圆区域，打开「骨骼」可看受力关节与固定关节。动作列表有摸头、揉左脸、揉右脸三段各 2.4 秒的示范，可连播 7.2 秒、暂停或拖时间线；直接触摸角色会接管播放。

## 从附件到显示画面

| 环节 | 这版的实现 |
|---|---|
| 接收皮肤 | 本轮输入为 948 × 732 的杏栗截图。沿用已拆好的杏栗部件与遮挡关系，皮肤、眼睛、栗色刘海、星夹和手指等可见颜色取自附件。把附件用 Lanczos 缩到 537 × 415，放在 570 × 475 母版的 (24,15)；播放器按附件幅面裁出视窗。 |
| 配准与补底 | 用 TV-L1 稠密光流从目标视窗反查原分层图的位置，在预乘透明度下重采样 18 层的遮罩和遮挡下的原画。可见的各层纹素使用新附件颜色，被上层完全遮住的位置保留配准后的补底。用浏览器实际 Canvas 图层顺序烘焙静息图。在显示视窗的 222,855 个像素中，与同尺寸附件的 RGB 差异为零。 |
| 手势与关键姿势 | 起手从屏幕边缘或本体区域选定一个部位，持按保持局部受压，滑动量超过门槛后连续驱动二维偏移。门槛随 CSS 尺寸变化，等于画布短边的 3.5%，限制在 5–12 CSS px。滑动反向可沿同一部位折返。动作片段存的是触点关键轨迹；手动、回放与时间线定位共用同一套骨骼求值。 |
| 骨骼求值 | 原点在左上，Y 向下。骨骼保留静息局部矩阵、当前世界矩阵和逆绑定矩阵。根、头部支撑、眼、星夹、手与窗沿等固定。前发、左颊、右颊各有两节驱动骨，三个区域共 6 节，全角色共 17 个关节。局部控制量同时决定平移、小角度旋转及受限缩放，子骨继承父骨姿势。 |
| 画到 Canvas | 用三组局部三角网格承载可变形表面。每个顶点有两个可动权重，剩余权重保留其静息位置。求出前向顶点后，从当前三角形反求静息纹理坐标，用预乘透明度双线性采样。按静息遮挡顺序合成画面；叠加层使用同一次求值返回的关节位置。 |

[输入截图](reference-skin/source.png) · [配准参数](reference-skin/registration.json) · [贴图与遮罩生成](reference-skin/build.py) · [触摸及片段](gesture.mjs) · [骨骼与蒙皮](rig.mjs) · [渲染器](renderer.mjs)

### 脸颊的轮廓怎样受力

前发按原图层顺序处理，发梢下的承托颜色随同一局部映射采样。脸颊采用另一种做法。肌肤、雀斑、耳前皮肤和短鬓角在中性帧上有一圈共享的半透明边；将该处已合成的接触面作为一块局部 UV 纹理，用左、右脸各自的网格向内压。这样脸的轮廓会跟随，接触边两侧颜色保持连续。眼线、鼻旁及靠近两手的位置衰减至固定权重。验收会从最终画面直接量出脸线的内收与释放，避免只移动腮红也能过关。

### 三个起手区

本体椭圆参数采用 570 × 475 母版坐标；边缘矩形为整张母版宽高的比例。UI 把触区和贴图放在同一个投影上，缩放或切到手机后仍然重合。「左」和「右」均从观看者方向描述。

| 动作 | 本体起手区（中心、横纵半径） | 边缘起手区 |
|---|---|---|
| 摸头 | (274,145)，(109,70) | u 0.16–0.84，v 0–0.30 |
| 揉左脸 | (221,326)，(34,22) | u 0–0.27，v 0.47–0.84 |
| 揉右脸 | (357,326)，(34,22) | u 0.73–1，v 0.47–0.84 |

### 播放器接口

```js
import {createSkeletalRenderer} from './renderer.mjs';

const player = await createSkeletalRenderer(document.querySelector('canvas'));
const pose = player.draw({left: {x: 10 / 570, y: 1.8 / 475}});
const cheekJoint = pose.byId.get('leftPad').point;
player.draw(); // 回到静息
```

可选输入键为 head、left、right，位移按母版宽高归一化。一个网格顶点的当前位置为静息点乘固定权重，加上两个关节分别作用于它的位移贡献；每个关节的蒙皮矩阵为当前世界矩阵乘静息世界矩阵的逆。各区有自己的正负限位。调用方可以用 pose.bones 画调试骨架，也可以用 player.deform(pose) 取得实际参与绘制的前向顶点。这个运行时在浏览器本地用 Canvas 2D 工作，运行时无模型推理调用。原生 Cubism 的 PSD、导出和 Core 属于仓库中单独的[04B 路线](../live2d/README.md)。

## 这一版实际量到了什么

30 Hz 的 232 帧与 60 Hz 的 463 帧均通过。两次回放在共同的 232 个时间点逐像素相同。2,049 个顶点、3,800 个三角形在整条轨迹和 27 个限位姿势中均无翻折，限位最大主轴比为 2.744，阈值为 3。眼睛、发夹内部、手指和窗沿的标注区均为零差异像素。在 60 Hz 下，三次完整抬手与一次系统取消均在 183.33 ms 首次采到全幅静息帧。桌面鼠标与 390 px 宽的 Chromium 触屏仿真各覆盖 16 项页面操作。真机触显延迟及真人对力度的评价待验。

脸部五条固定扫描线以皮肤外缘相对于静息帧、向面心移动的距离为正，取中位数。下表是同一手势轨迹上读到的设计像素，不同侧并未强制对称。测量连同阶段和原始读数保存在报告中。[完整测试数据](benchmark/results.json)

| 受力侧 | 刚按下时内收 | 向内揉至峰值 | 从峰值折返时放松的距离 |
|---|---:|---:|---:|
| 屏幕左颊 | 2.87 px | 6.59 px | 4.64 px |
| 屏幕右颊 | 3.98 px | 9.18 px | 6.40 px |

## 运行与验证

从仓库根目录运行 `python3 -m http.server 8080`，打开 `http://localhost:8080/development-paths/window-animation/skeletal-player/`。播放器的已烘焙资源可直接通过静态 HTTP 服务使用。

以下从本目录执行。浏览器脚本需要 Node、Playwright 和 Chromium；可通过 LUIS_PLAYWRIGHT_MODULE、LUIS_CHROME_PATH 指向已有环境。录制脚本还需 FFmpeg 和 ffprobe。贴图生成仅用于更换或复核附件；本轮的版本为 Pillow 13.0.0、NumPy 2.5.5、SciPy 1.18.1 和 scikit-image 0.26.0。

```sh
node --test rig.test.mjs benchmark/metrics.test.mjs
node benchmark/run.mjs
python3 reference-skin/verify.py
node record.mjs
```

要重制这张附件的图层，依次运行 `python3 reference-skin/build.py`、`node reference-skin/bake-neutral.mjs`、`python3 reference-skin/verify.py`。更换角色或比例时需重新标定视窗、部件边界和骨骼。[查看故障注入、桌面和移动手势的验收条件](benchmark/README.md)
