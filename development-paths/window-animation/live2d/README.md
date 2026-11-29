# 杏栗的 Live2D 制作与验收

这条路线从杏栗已登记的静息母版开始。现可下载 18 层 PSD，在 Cubism Editor 中制作局部绑定，或选择已有导出目录检查文件。杏栗的 .cmo3、.moc3、WebGL 实帧与真机验收仍待完成。[本地模型预检页](https://doyoulikelin-wq.github.io/Luis/development-paths/window-animation/live2d/) · [下载 PSD](apricot.psd) · [参考图、母版与身份标记](../examples/apricot/character.json)

| 工序 | 输入 → 输出 | 本轮证据 |
|---|---|---|
| 身份与分层交接 | 已登记母版、18 个同画布 RGBA、遮挡补色 → 570 × 475 的 RGB/8 PSD | 逐层重读并核对名称、顺序、偏移、尺寸和 RGBA。18 层复合与 PSD 内嵌预览各有 0 个差异像素 |
| 局部绑定 | PSD、三张权重图和六参数约定 → .cmo3、图集、.moc3 和 .model3.json | 提供部件归属、关键形与固定边界。待 Editor 中真实建模与导出 |
| 文件交接 | 本地 .model3.json 及所引用的文件 → 含每项 SHA-256 的报告 | 官方 Mark 样例 12 个文件在命令行和 Chromium 文件选择器中通过。第三方样例仅用于文件读取测试 |
| 互动驱动 | 已加载的 CubismModel、实际六参范围、窗口手势采样 → 每帧局部参数 | 9 项自动测试覆盖真实手势状态机、参数适配、文件预检和合成网格故障注入 |
| 形变与身份验收 | 原生模型的中性和 24 个极限姿势 → 网格报告、对照实帧与人工判断 | 提供可接原生模型的探针。杏栗原生实测数为 0，合成网格验证见测试 |

## 原生模型的连续参数对照

本轮在官方 Mark.moc3 的 1,703 个顶点上分别驱动前发、眼球和头部，30/60 Hz 各跑两秒。三路均有可测位移，保持、回中和两种采样率的同刻顶点误差均为零。杏栗的分层回放另测了手势到画面的全过程。交付杏栗原生模型时，要用它自己的六参和手窗固定区重测。[Mark 原生结果与脚本](../motion-benchmark/cubism/README.md) · [杏栗动作影片](../motion-benchmark/)

## 1. PSD 与身份

制作脚本固定使用分层清单登记的静息图 SHA-256。每层保留原画布 RGBA、透明边界和已补绘的下层材质，按清单从底到顶写入。眼白、虹膜、上睫、铜色刘海、星形发夹、双手指尖和窗沿都能独立选择。21 张补色说明和三张权重图随原分层包提供。权重图只能定位变形范围，导入后要建立 Cubism 变形器和对应关键形。[分层清单](../examples/apricot/layers/manifest.json) · [制作脚本](export_psd.py)

用 Python 3.12、Pillow 10.4 和 psd-tools 1.10.9 复现。以下命令从本目录执行。

```sh
python -m pip install "psd-tools==1.10.9" "Pillow==10.4.0"
python export_psd.py ../examples/apricot/layers/manifest.json apricot.psd
python export_psd.py ../examples/apricot/layers/manifest.json apricot.psd --verify-only
```

本轮 PSD SHA-256 为 `a6e77c3163626bc3786fe44127f8f67e3a78f27ac4b2a7c5b2628560835f8074`。静息图 SHA-256 为 `da59bad79bb5da577f63646fa8a1376e965c246493d26a619d361c4ff7ec8422`。两类哈希均用于定位制作版本。角色是否仍像上传图要核对铜色 S 弯刘海、橄榄绿瞳、观看者右鬓金色四角星、右颊两低一高三颗雀斑。应将辨认结果、原生中性帧和角色三图哈希一并留档。

## 2. 在 Cubism Editor 绑定

1. 将 PSD 拖入 Editor，选择由 PSD 新建模型。保持 570 × 475、正面与原图叠放。检查图层名称、遮挡与静息构图。Editor 可以为 PSD 图层生成 ArtMesh。[官方 PSD 导入步骤](https://docs.live2d.com/en/cubism-editor-manual/psd-import/)
2. 给头发建局部父变形器，仅承载 frontHair、copperFringe，使铜色发束与棕色刘海共享根部。参照 weight-head 的支撑范围，在发根、眼睛上方遮挡边和发夹邻边布置固定顶点。starClip 独立固定，移动刘海时检查发夹下方的棕色底。
3. 给 cheekLeft 和 cheekRight 各建独立变形器。用对应 weight-left、weight-right 界定范围，将眼睑、鼻旁和脸轮廓边缘设为固定边，内部顶点沿按压方向递减。三颗雀斑属于右颊材质，随右颊一起运动。检查每一颗是否仍可分辨，是否与旧位置出现双影。
4. 固定其余 14 层。fingersLeft、fingersRight 与 sill 保持各自 ArtMesh、绘制顺序与中性位置。固定图层包括眼白、虹膜、上睫、发夹、身体、后发与脸部承托层。在 Editor 中检查父子关系，防止固定网格意外继承头部或脸颊变形。
5. 每个区域各建立 X/Y 两个连续参数。绑定表采用 -1、0、+1 表示两个已审极限和中性。以表格三个区域各自的八种方向组合做关键形检查，尤其是对角拖动。实际像素幅度由美术关键形决定。可以缩小关键形的位移，再用同一套姿势复测。[六参和 18 层归属](apricot.binding.json)
6. 保存 .cmo3 制作工程，生成纹理图集、导出 .moc3 与 .model3.json。确认 Editor 的 ArtMesh ID 与绑定表一致，或将表中的键逐一换成对应的实际 ID。若将一层拆成多个网格，须逐个登记其归属。构图与运行时视口都保持原画幅。[官方运行件导出](https://docs.live2d.com/en/cubism-editor-manual/export-moc3-motion3-files/)

## 3. 文件预检与 SDK 接线

工作台只读用户选择的本地目录。预检解析 Version 3、Moc、Textures、Expressions、Motions、Sound、Physics、Pose、DisplayInfo 和 UserData，检查 MOC3、PNG 文件头与相关 JSON，并为文件计算 SHA-256。多个模型可分别选择。保留已审版本的报告，与下次导出的报告比对。本轮通过的是官方 Mark 在固定版本的 12 个文件。命令行和 Chromium 的 Mark.moc3 SHA-256 均为 `f6351429bd3dd655ac95d1027e463ae415e99e2b1b43431a9662fcd316373e9e`。[Mark 文件报告](mark-preflight.json) · [官方样例来源](https://github.com/Live2D/CubismWebSamples/tree/b1de66b0b1f1cb881d95fb6158622aeb6a2827bd/Samples/Resources/Mark) · [样例使用条件](https://www.live2d.com/en/learn/sample/model-terms/)

```sh
node inspect-folder.mjs /path/to/export character.model3.json
node --test live2d.test.mjs
```

SDK 宿主采用官方 Cubism SDK for Web 的 Core、Framework 和渲染器。宿主通过 .model3.json 定位运行件和纹理，建立 CubismUserModel。适配器按 SDK 实际存在的参数索引逐项绑定，要求六个不同物理 ID、可信的中性值、双侧极限均在实际范围内。不存在的参数或不完整采样会被拒绝。Core、第三方模型与图集由使用方按适用条款取得。本次检查的本机应用、项目和开发工具目录中未发现可用的官方 Core、Cubism Editor 或杏栗的已绑定模型。[官方 Web SDK](https://www.live2d.com/en/sdk/download/web/) · [官方模型初始化](https://docs.live2d.com/en/cubism-sdk-manual/model-web/) · [实际参数驱动](touch-adapter.mjs)

下例嵌入已有 Cubism 渲染宿主。surface 是按母版宽高比显示的互动区域，model 是 userModel.getModel()，character 和 binding 分别来自本角色清单与绑定表。宿主每一帧只执行一次原生 model.update()。切换角色时释放旧事件绑定，生命周期事件沿用窗口状态机。

```js
import {WindowTouchModel, bindWindowTouch} from '../touch.mjs';
import {bindCubismTouch} from './touch-adapter.mjs';

const touch = new WindowTouchModel(character.touchZones);
const applyTouch = bindCubismTouch(model, binding.channels);
const unbind = bindWindowTouch(surface, touch, requestHostFrame);

function drawFrame(now) {
  updateHostMotionAndPhysics(now);
  const frame = touch.sample(now);
  applyTouch(frame.offsets);
  model.update();
  drawWithHostRenderer();
  if (frame.transitioning) requestHostFrame();
}
```

头顶静按保持发束压力，左右静按将对应脸颊向脸心推动。滑过阈值后分别沿原按点计算滑动，抬手由窗口状态机回位。Screen-left 和 screen-right 都按观看者方向命名。宿主应设置互动区域 `touch-action: none`，画布等比显示，避免画面实际尺寸与触区坐标错位。[窗口手势实现](../touch.mjs)

## 4. 测原生模型的形变

在专供验收的模型实例上，关闭呼吸、物理、表情和自动动作干扰。以下探针取 3 区 × 8 个极限姿势，逐次调用原生参数写入和 model.update()，读取每个 Drawable 的实际顶点和三角形索引，并在完成或中断时将触摸参数恢复中性。数值按原图宽 570 换算。需要在同一实例外单独保存原生渲染器实帧。[原生模型探针](probe.mjs)

```js
import {probeCubismRig} from './probe.mjs';
const report = probeCubismRig(userModel.getModel(), binding, 570);
console.log(JSON.stringify(report, null, 2));
```

| 拒收情形 | 当前候选阈值与读法 |
|---|---|
| 固定部分串动、触区未响应 | 每个姿势固定部分及非目标区顶点位移最多 0.05 px；目标区最大位移至少 0.1 px |
| 翻三角、塌缩、过度鼓胀 | 每个三角形按有向面积比较，变形/中性须在 0.75～1.33。退化静息三角形须先清理 |
| 等面积强剪切 | 由三角形边构造局部雅可比矩阵，最大/最小奇异值之比须小于 3；比值等于 1 表示两个方向伸缩相同 |
| 贴图露底、五官漂移、纹理双影 | 在宿主按相同画布、姿势与采样设置截帧，逐一核对瞳色、星夹、雀斑、发际轮廓和指窗接触边。另测长度不同的长按、快速反向、松手回位和小屏显示 |

9 项测试中的模拟网格覆盖正确样例、固定手指被带动、网格翻转、目标区无位移，以及面积不变的强剪切。数值门槛是本项目首版工程筛查值，仍需结合杏栗原生实帧与角色级人工复核。换角色时重新登记身份、触区、ArtMesh、参数幅度及已审核的导出哈希。[故障注入测试](live2d.test.mjs)
