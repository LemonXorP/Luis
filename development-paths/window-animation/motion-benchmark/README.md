# 杏栗摸头、揉脸与回位的动作 benchmark

[播放原始权重与修订权重的连续对照](https://doyoulikelin-wq.github.io/Luis/development-paths/window-animation/motion-benchmark/) · [自己试摸同一角色](https://doyoulikelin-wq.github.io/Luis/development-paths/window-animation/demo.html?manifest=./examples/apricot/character.json) · [下载影片](film/touch-comparison.mp4)

先以原速观察头顶受压、拖动后反向、松手回位，再暂停到 **2.70 秒**看左颊。该帧向面心拖 30 CSS 像素。原始权重让一部分腮红纹理挤在一起，采样得到 24 个翻折或退化三角形、1,440 个强拉伸三角形；修订权重两项均为零。6.00 秒可以检查左侧回弹途中按下右侧时的交接。白圈指屏幕手指，十字指母版上的受力点。[同帧特写](film/poster.jpg) · [片段时间与录制方式](film/README.md)

## 手势如何驱动动画

触摸区域为事先标出的头顶和屏幕两侧。按下时选定部位，立即施加局部压姿；停住就保持。240 × 200 CSS px 的窗口内，滑动跨过 7 CSS px 门槛后，以连续 X/Y 偏移驱动该部位，反向移动也沿同一路径。松手或系统取消从当前状态回到中性。在回弹过程中重新触摸，起点取当时的偏移。每个受力区域的驱动力只分配给指定图层或 ArtMesh。双手、窗沿、眼睛和发夹的固定部位单独登记。[触区示意和手势定义](../README.md) · [触摸状态机](../touch.mjs) · [Cubism 六参表](../live2d/apricot.binding.json)

## 本地分层的连续实测

基准对同一杏栗工作母版回放 7.70 秒事件。参考图、母版、中性帧、18 个图层与 21 个补底遮罩逐文件比较，共 42 个文件一致。仅三个区域的权重不同，历史版本来自 Git 提交 c91327a。启动 Chromium 的产品 demo.html，在受控时钟上派发合成 DOM PointerEvent；每个采样时刻读取产品 Canvas 的完整 RGBA，并与同一渲染器按参考轨迹独立合成的画面核对。实际屏幕输入延迟、系统掉帧和人对力度的观感要另测。[回放入口](run.mjs) · [轨迹](trace.mjs) · [浏览器读帧和可见网格测量](measure-browser.mjs) · [验收代码](score.mjs)

| 固定轨迹 | 单版帧数 | 发生折叠的帧，原版 → 修订 | 出现强拉伸的帧，原版 → 修订 | 修订版无漂移的保持样本¹ | 完整释放首次回到中性 |
|---|---:|---:|---:|---:|---:|
| 30 Hz | 232 | 50 → 0 | 125 → 0 | 70 | 200.00 ms |
| 60 Hz | 463 | 100 → 0 | 247 → 0 | 145 | 183.33 ms |

¹ 统计轨迹中各次有效长按、拖至尽头后的停留等相邻输入偏移相同的样本，均由完整画面逐像素验证，包含多个保持段。释放值包括三次完整抬手和一次系统取消。另有一次回弹在 100 ms 时被另一侧输入打断，单独检查交接连续性。影片为 30 fps。两种采样率重放相同时间线，不能当作独立角色或设备样本。[30 Hz JSON](results-30hz.json) · [60 Hz JSON](results-60hz.json) · [30 Hz 逐帧 CSV](trajectory-30hz.csv) · [60 Hz 逐帧 CSV](trajectory-60hz.csv)

| 检查 | 测量与判定 |
|---|---|
| 手指真的带动了局部 | 三个部位按下当帧各要求超过 8 个局部像素变化（RGBA 任一通道差 > 2）；滑动期间至少两个采样继续变化。修订版三处按下分别改变 4,749、1,102、1,132 个局部像素。核对向前滑动和反向时参数的方向，以及单个输入步长允许的最大增量。 |
| 受力区有无扭曲 | 每一设计像素方格分两组三角形，对逆向取样映射计算局部有向面积比和两个主轴的拉伸比。只统计三个顶点的该驱动层可见贡献都 ≥ 0.10 的非恒定权重三角形。面积比 ≤ 0 是折叠或退化，正向三角形拉伸比 ≥ 3 是强拉伸。修订版这次轨迹的最小面积比 0.6929、最大拉伸比 1.4852。 |
| 角色的固定部位是否被扯动 | 眼睛、发夹内部、两手指组、窗沿和背景的手工标注区与静息帧比 RGBA，允许差异 0 像素；静止的对侧脸颊也独立对比。67,805 个像素的内部标注区检查移开前景后是否出现新透明洞。本轮固定区与透明洞均为 0。对于随动的雀斑，仍需结合右颊特写检查其相对排列。 |
| 保持、换侧与释放是否连续 | 静止保持必须逐像素相同；正常释放和系统取消后偏移单调衰减，回弹中换侧时参数瞬时跳变应为 0。完整释放在名义 180 ms 后的首个采样点恢复静息相位与中性图；区外按下再移入不应驱动角色。 |

## Live2D 和同类交互库

| 项目 | 哪段代码最值得看 | 用于趴窗角色时需补哪一段 |
|---|---|---|
| **Cubism SDK for Web，Framework 与 Samples** | 官方 TypeScript 示例有命中检测、拖动更新、动作和表情。Framework 源码按 Live2D Open Software License 提供，Core 单独适用 Live2D Proprietary Software License。 | 首选的原生模型对接路径。在 Editor 为发顶、左颊、右颊各建 X/Y 关键形，保持手窗固定。运行时将六参写在最终模型求值前，明确它们与物理、待机动作的写入顺序，再采集输出顶点。[5-r.5 框架](https://github.com/Live2D/CubismWebFramework/tree/5-r.5) · [官方触摸样例](https://github.com/Live2D/CubismWebSamples/blob/5-r.5/Samples/TypeScript/Demo/src/lapplive2dmanager.ts) · [Core 说明](https://docs.live2d.com/en/cubism-sdk-manual/cubism-core/) |
| **pixi-live2d-display** | MIT 的 PixiJS 6 封装，有追视、命中事件、动作和表情接口；原项目列出 Cubism 2.1/4 两种加载方式和各自的 Core。 | 适合已有 Pixi 画布的项目。把命中事件接入起手部位，持续拖动和取消由自己的手势控制器处理，真实响应取决于角色绑定。[源码与兼容说明](https://github.com/guansss/pixi-live2d-display) · [交互 API](https://guansss.github.io/pixi-live2d-display/interactions/) |
| **Inochi2D / Inochi Creator** | 可查看分层角色到参数、网格及运行时变形的完整思路；运行库使用 BSD-2-Clause。 | 适合要求采用开放运行库的分支。同一 PSD 可以作为起点，须另建 Inochi2D 绑定和模型，单独跑同一手势。[运行库](https://github.com/Inochi2D/inochi2d) · [绑定编辑器](https://github.com/Inochi2D/inochi-creator) · [官方迁移说明](https://github.com/Inochi2D/inochi2d-docs/blob/main/docs/source/inochi2d/faq.rst) |

**可直接打开的实时样例。** 浏览器实测社区托管的 Cubism Web 4-r.7 示例成功载入 Modane 的 .model3.json、.moc3、纹理、物理和动作文件，运行时收到了两次不同位置的指针点击。可用它看 SDK 实际加载和接收输入，再用本页杏栗影片检查左右脸独立受力。[打开实时模型](https://kem198.github.io/practice-live2d-cubism-sdk-for-web/CubismSdkForWeb-4-r.7/Samples/TypeScript/Demo/index.html) · [样例项目](https://github.com/kem198/practice-live2d-cubism-sdk-for-web)

### 研究基准与原生实测

**Bunraku / Live2D-Bench** 公布了评估分层、网格与动作的协议，全基准固定池为 120 个样例。论文表 3 的关键形实验使用 50 个留出角色，把预测的顶点位移与画师绑定比较。作者报告方向余弦均值 0.7676、中位数 0.8278，幅度比中位数 1.234（理想为 1），31/50 个角色的方向余弦达到 0.8。作者展示页的滑杆会跳转预渲染视频。实测手动拖杆时画面可能隐藏；直接播放角度扫描短片可看到插值过程。论文中的整脸旋转、关键形误差无法回答触摸时一只手是否跟着脸动，故这里单测手窗、反向、取消、回中；将来有杏栗画师认可的目标顶点后再加方向和幅度两项。当前上游仓库可查看 README，论文结果由作者报告。[论文 §4.3 表 3](https://arxiv.org/html/2607.27348v1#S4.SS3) · [作者展示页](https://bunraku-live2d.github.io/) · [直接播放角度扫描视频](https://bunraku-live2d.github.io/loops/wf_fb_00__AngleX.mp4) · [作者仓库](https://github.com/SparcAI-Inc/Bunraku)

**官方 Mark 的原生对照。** 这次在浏览器的 Cubism Core 5.1.0 里读取 Mark.moc3，逐帧实测 30 个 Drawable、1,703 个顶点。以同一轨迹分别驱动前发、眼球和头部，每路均通过“要动得出来、恒值要稳、归零要准、相同时间参数输出要一致”的检查。前发最大位移 16.7372 模型画布 px。三参数的保持漂移、回中残差、两种采样率的同刻差均为 0。此实验覆盖参数到顶点；杏栗仍需制作自己的六参 Cubism 导出，在有待机、物理和触摸混合的宿主中复跑并录屏。[原生模型测量与复跑步骤](cubism/README.md)

## 复现

须有包含历史权重的 Git checkout、Node、Playwright 和 Chromium。运行环境可指定 LUIS_PLAYWRIGHT_MODULE、LUIS_CHROME_PATH。以下从本目录执行，加入 --write 会重新导出对应的 JSON/CSV。退出码用于识别修订版未通过或原始权重未能复现折叠。生成影片另需 FFmpeg 与 ffprobe。

```sh
node --test score.test.mjs
node run.mjs --hz 30
node run.mjs --hz 60
node film/render.mjs
```

### 进入角色交付前

请评审在目标窗口原速看刘海按压、左右揉脸、换侧与松手。对照原图看星夹、眼形、三颗雀斑和脸部轮廓，分别记录是否串动、力度是否自然。当前只测了一个工作角色和一条规定轨迹；真人自然度、物理设备输入到显像延迟、杏栗自己的 Cubism 宿主录像均待验。[杏栗分层与绑定交接](../live2d/README.md)
