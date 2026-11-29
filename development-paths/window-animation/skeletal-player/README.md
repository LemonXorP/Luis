# 杏栗的 2D 骨骼播放器

[打开可触摸的播放器](https://doyoulikelin-wq.github.io/Luis/development-paths/window-animation/skeletal-player/) · [看同帧角色与骨骼的对照录像](https://doyoulikelin-wq.github.io/Luis/development-paths/window-animation/skeletal-player/interaction.mp4) · [同一手势的两版原速对照](https://doyoulikelin-wq.github.io/Luis/development-paths/window-animation/skeletal-player/#comparison) · [动作实测](benchmark/README.md)

鼠标或手指按住发顶，停住会保持压姿，滑动后能顺着发束摸头。两侧脸颊可以直接揉，也保留了从屏幕两边起手的方式。松开或被系统取消时，角色从当前姿势回位。打开「触区」可看起手矩形和角色本体的椭圆区域，打开「骨骼」可看受力关节与固定关节。动作列表有摸头、揉左脸、揉右脸三段各 2.4 秒的示范，可连播 7.2 秒、暂停或拖时间线；直接触摸角色会接管播放。

## 一个部位受力时，其他部位怎么反应

| 输入 | 先看哪里 | 接着看哪里 |
|---|---|---|
| 按住头顶，向一侧摸 | 发顶先下压、沿指尖方向弯，眼睑略低，嘴角轻扬 | 头和颈轻倾，肩膀承重，铜色发梢稍晚跟上。突然折返时最容易看出发根与发梢的相位差。 |
| 从一边揉脸 | 受力脸颊向内收，皮肤略微向上下撑开，同侧眼睑和嘴角比另一侧反应大 | 整个头在颈上让开，双眼与星夹一起移动。两侧衣领和手背的移动幅度不同，指腹接触点压在窗沿。 |
| 持续按住、换侧、松开 | 停住后保持受压姿态；中途换侧承接已显示的姿态和速度 | 局部先放松，身体随后复位，发梢最后收住。减少动态效果模式可直接到达目标姿态。 |

触摸输入按单调时间进入连续响应曲线。稳定阶跃中，发顶驱动约 36 ms 达到半程，脸颊约 42 ms，身体约 56 ms，发梢约 71 ms；这些是控制量的设计值。实际画布按帧取样的到达时间与投影另行测量。眼睑使用独立接触压力，同一次揉脸折返不会让角色每次换方向都睁一下眼。嘴角取原画的小片皮肤轻微变形。最后做全身蒙皮，保持瞳孔、睫毛、雀斑、星夹在各自部件上的归属。[响应曲线](motion-response.mjs) · [表情](expression.mjs) · [全身权重和支点](body-rig.mjs) · [全身画布采样](body-renderer.mjs)

## 从附件到显示画面

| 环节 | 这版的实现 |
|---|---|
| 接收皮肤 | 本轮输入为 948 × 732 的杏栗截图。沿用已拆好的杏栗部件与遮挡关系，皮肤、眼睛、栗色刘海、星夹和手指等可见颜色取自附件。把附件用 Lanczos 缩到 537 × 415，放在 570 × 475 母版的 (24,15)；播放器按附件幅面裁出视窗。 |
| 配准与补底 | 用 TV-L1 稠密光流从目标视窗反查原分层图的位置，在预乘透明度下重采样 18 层的遮罩和遮挡下的原画。可见的各层纹素使用新附件颜色，被上层完全遮住的位置保留配准后的补底。用浏览器实际 Canvas 图层顺序烘焙静息图。在显示视窗的 222,855 个像素中，与同尺寸附件的 RGB 差异为零。 |
| 手势与关键姿势 | 起手从屏幕边缘或本体区域选定一个部位，持按保持局部受压，滑动量超过门槛后连续驱动二维偏移。门槛随 CSS 尺寸变化，等于画布短边的 3.5%，限制在 5–12 CSS px。滑动反向可沿同一部位折返。动作片段存的是触点关键轨迹；手动、回放与时间线定位共用同一套骨骼求值。 |
| 骨骼求值 | 原点在左上，Y 向下。骨骼保留静息局部矩阵、当前世界矩阵和逆绑定矩阵。全角色共 23 个关节。前发、左颊、右颊各有两节局部驱动骨，胸、颈、头、双肩与双腕形成传力链，眼球和星夹随颅骨整体移动。根、窗沿与两侧指腹支点固定。局部控制量同时决定平移、小角度旋转及受限缩放，子骨继承父骨姿势。 |
| 画到 Canvas | 三组局部网格先输出脸颊和前发。每个局部顶点有两个可动权重和剩余静息权重，另用一张覆盖整幅角色的网格混合头颈、肩和手腕的姿势。求出前向顶点后，从当前三角形反求静息纹理坐标，用预乘透明度双线性采样。按静息遮挡顺序合成画面；叠加层使用同一次求值返回的关节位置。 |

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
const pose = player.draw({left: {x: 10 / 570, y: 1.8 / 475}}); // 单个稳定姿势
const cheekJoint = pose.byId.get('leftPad').point;
player.draw(); // 回到静息
```

接入实际手势时，将 CharacterTouchModel.sample(now) 返回的 frame 传给 player.draw(frame.offsets, frame.dynamics)。head、left、right 位移按母版宽高归一化，fringe 是单独的发梢驱动；dynamics 中有每处接触压力和作用于肩颈的滞后偏移量。一个网格顶点的当前位置为静息点乘固定权重，加上两个关节分别作用于它的位移贡献；每个关节的蒙皮矩阵为当前世界矩阵乘静息世界矩阵的逆。各区有自己的正负限位。调用方可以用 pose.bones 画调试骨架，也可用 player.deform(pose) 读取局部顶点，再用 player.deformBody(pose) 读取全身网格的前向顶点。这个运行时在浏览器本地用 Canvas 2D 工作，运行时无模型推理调用。原生 Cubism 的 PSD、导出和 Core 属于仓库中单独的[04B 路线](../live2d/README.md)。

## 这一版实际量到了什么

原速影片在两个真实页面分别载入 Git 版本 be66d67 和当前实现，固定同一附件、画幅和 7.70 秒指针事件。录像与逐帧验收共用[手势轨迹](benchmark/trace.mjs)。两个画面的白圈位置相同，可以暂停到 2.70 秒比较揉左颊时整个人的姿态。60 fps 视频包含最终静息样本，共 463 帧；播放器内三段示范的总长为 7.20 秒。录片的受控时钟用于比较动作，不能据此推算真机帧率。[看原速对照](https://doyoulikelin-wq.github.io/Luis/development-paths/window-animation/skeletal-player/reaction-comparison.mp4) · [录制脚本](record-comparison.mjs)

正式验收使用 30/60 Hz 两个采样网格。分别检查按下的第一步、折返、保持、释放、颊线、眼与发夹在头部局部坐标下的保形、肩与手背在屏幕上的运动，以及固定指腹和窗沿。另将骨骼位移固定为零，单独测眼睑和嘴角对压力的反应。单测揉屏左脸时，上睑在面部坐标内分别下降 6.07 / 1.24 设计像素，两侧瞳孔中下部观测区都为 0 个变化像素。[全程逐帧报告](benchmark/results.json) · [独立表情检验](face-results.json)

在揉左脸的内推峰值，同一幅画面中，头顶分缝移动 16.99 设计像素，左眼虹膜随头移动 6.53，左肩衣纹移动 2.88，左手背移动 1.01，窗沿及两侧指腹接触区为 0 个差异像素。27 个限位姿势里，两级网格均未翻折或超过 3∶1 强拉伸阈值。以相同输入分别采样 30/60 Hz，232 个共同时间点的画面逐像素一致。自然度和实体设备手感仍需原速观看与上手判断。

## 运行与验证

从仓库根目录运行 `python3 -m http.server 8080`，打开 `http://localhost:8080/development-paths/window-animation/skeletal-player/`。播放器的已烘焙资源可直接通过静态 HTTP 服务使用。

以下从本目录执行。浏览器脚本需要 Node、Playwright 和 Chromium；可通过 LUIS_PLAYWRIGHT_MODULE、LUIS_CHROME_PATH 指向已有环境。录制脚本还需 FFmpeg 和 ffprobe。贴图生成仅用于更换或复核附件；本轮的版本为 Pillow 13.0.0、NumPy 2.5.5、SciPy 1.18.1 和 scikit-image 0.26.0。

```sh
node --test rig.test.mjs gesture.test.mjs benchmark/metrics.test.mjs
node benchmark/run.mjs
python3 reference-skin/verify.py
node face-check.mjs
node record.mjs
node record-comparison.mjs
```

要重制这张附件的图层，依次运行 `python3 reference-skin/build.py`、`node reference-skin/bake-neutral.mjs`、`python3 reference-skin/verify.py`。更换角色或比例时需重新标定视窗、部件边界和骨骼。[查看故障注入、桌面和移动手势的验收条件](benchmark/README.md)
