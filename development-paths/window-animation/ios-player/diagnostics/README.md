# iOS 揉脸告警的逐帧归因

[观看同一组原生手势的前后对照](https://doyoulikelin-wq.github.io/Luis/development-paths/window-animation/ios-player/diagnostics/) · [历史原帧与剪辑帧](results/historical-source.png) · [面部与外形的冻结门限](../../skeletal-player/benchmark/temporal/README.md)

## 原片里的三次告警

从旧的 1206 × 2622 原始可变帧率 MOV，使用原工程的缩放、30 fps 取样、三段剪辑和 H.264 参数重制公开 MP4，输出 SHA-256 与归档版完全相同。再在相同取帧路径跟踪每张源图的编号。表内帧号从 0 开始，倍数表示脸部轮廓加速度除以既有 30 Hz 门限 11.97253 眼距/s²。原始可变帧间隔用真实 PTS 求导，再与同一数值对照；冻结的 30 Hz 发布判定只用于等间隔的输出。[所有 211 帧的来源、时间和测量](results/historical-alignment.json)

| 发布帧与时间 | 对应的模拟器原始帧 | 首次出现异常的环节 |
|---|---|---|
| 左 #83，2.767 s | #207（34.8367 s）→ #209（34.8800 s），跳过 #208 | 原片 #208、#209 在各自的 PTS 上已有约 2.30、2.23 倍的加速度。等间隔取帧后约 1.14 倍，最终成片 1.129 倍。 |
| 左 #84，2.800 s | 再次取 #209 | 同一源画面持续两个输出间隔，回差使速度归零，产生第二个约 1.13 倍的告警。该帧没有第二个脸部姿势。 |
| 右 #153，5.100 s | 重复的 #240（39.8800 s）→ #242（39.9467 s），跳过 #241 | 原 #241、#242 分别约 0.62、0.17 倍。等间隔选择在二次压缩前已约 1.10 倍，最终成片 1.087 倍。 |

旧实验只归档了系统录屏，没有归档同一次触摸的 WebKit 画布。为缩小左侧步进的来源范围，用旧提交在固定位置按住，按 1 ms 重建前 150 ms 的已知骨骼反应。分别用双虹膜/星夹、下颌区域匹配原 MOV 的像素变化。左 #207 仍接近静息，#208 约对应按压进程 75–80 ms；右 #241、#242 分别约对应 47、62–63 ms，原片能看见中间姿势。这是基于纹理的重建。历史 #208 到底是画布第一次就画得太晚，还是显示链路漏采了更早的姿势，只凭这份 MOV 无法唯一确定。[模板拟合、容差与原片时刻](results/historical-pose.json)

## 同一次触摸怎样逐帧对齐

iPhone 17 Pro 模拟器运行离线 WKWebView。XCTest 在头顶、屏左颊、屏右颊依次按住 0.5 秒、横向滑动、再停 0.55 秒并放手。每次记录实际送入模型的指针事件、绘制回调时刻、绘制调用返回时刻、局部/全身参数和原始画布。每次回调在角色外提交带校验位的编号；对独立 simctl MOV 解码，取得视频 PTS 和实际出现的编号。分别按画布时钟、系统录屏 PTS 和最终 30 Hz 输出评分。录像窗内所有编号都可反查，缺失的编号保留为缺失。[修改前同 ID 的画布与录屏](results/before-pixels-right-alignment.png) · [GPU 与预热版本的同帧对照](results/after-warm-pixels-right-alignment.png)

带 PNG 的实验保留实际 RGBA，第三次抬手后才做 PNG 编码。另做轻量实验，只记数值和编号，核对读回开销。录屏角标只证明该画面在编码的模拟器画面中出现，JS 绘制返回只证明应用提交了工作。两者无法量出实体机触屏到光子的延迟。自然运动时分别记录每秒可见更新、相邻更新间隔 P95、最长间隔、首次可见响应和静止等待。苹果同样按事件处理、提交和呈现分解卡顿，本报告的编号/PTS 方法与 Xcode Organizer 的 Hitch Time Metric 独立。[Apple 渲染与呈现时限](https://developer.apple.com/documentation/xcode/understanding-hitches-in-your-app)

## GPU 改动与同门限复测

使用相同原画和骨骼将局部网格、材质合成与全身重采样放到 WebGL 2。就绪前走一次真实变形链路，在同一任务内还原静息；不能创建相应 GPU 资源时走 Canvas 2D。表情、补底、窗沿固定带和 570 × 475 画布继续使用原有坐标。三个视图各核对 61 个姿势，最大可见通道差为 3/255，静息及固定带逐像素一致。桌面绘制及同步读回的 P50/P95 为 7.7/10.3 → 1.8/6.9 ms，另有一张 42.1 ms 的长帧。[实现和逐像素对照](../../skeletal-player/benchmark/perf/README.md)

使用相同八条轨迹、相同注入像素故障、相同数值阈值和事件判定代码做回归。266 个用例、30,191 行逐帧结果的组合判定没有变化。每个帧率的三条留出轨迹检出 45/45，第七条缺陷回归 15/15，最后独立挑战 21/21；阴性告警分别 0/6、0/2、0/2。[冻结门限与逐例前后变化](results/frozen-regression.json)

## 帧率和动作真实感

在独立显示时间窗内，以下读数取从手指首次出现实际坐标变化到最后一次变化的整段时间。换算视频时钟后，把窗前最后一张作为基线，数录屏真正出现的不同画布编号。持续慢拖每版每部位做一次，持续 1.85–2.17 秒。短拖另做每版三轮交错重复；短窗口只有少量帧间隔，单独报告。轻量组用不同画布源编号代理更新；有 PNG 的对照可以按实际画布像素哈希校验。影片容器帧率、提交次数以及用户看到的不同动作姿势各自独立。[分区数字、窗口敏感性与全部重复](results/series-alignment.json)

| 持续慢拖 | 旧版整窗更新/秒 | GPU 与预热版整窗更新/秒 | 更新间隔 P95，旧 → GPU |
|---|---:|---:|---:|
| 摸头 | 42.80 | 46.63 | 34.08 → 18.42 ms |
| 揉左颊 | 37.88 | 44.32 | 33.33 → 21.67 ms |
| 揉右颊 | 36.44 | 44.48 | 33.33 → 20.00 ms |

按正常速度重复的短拖中，旧版 9 段的 30 Hz 录屏无告警，GPU 与预热版 9 段中有 3 段右脸在按下或松手时告警。慢拖 GPU 版左右脸在松手时为 1.092、1.010 倍。各组相对母版的脸型均在范围内。带画布的 GPU 组右揉回位时，有一张已绘制的中间画布未进入模拟器录屏；同画布按录屏选帧也可越线。真实显示节奏仍需逐事件验收。[实际画布、原 PTS 与等间隔的同源评分](results/after-warm-pixels.json)

持续慢拖在 CPU 与 GPU 版都出现了约半秒的起揉等待。手指已发出约 30 笔移动并走了近 12 个 CSS 像素，模型才越过按压转拖动的空间门槛。整段时间纳入表中的分母。另一个问题在首次摸头，GPU 轻量组三轮中，从 JS 收到按下到提交首个达到 5% 的局部响应为 53–63 ms，当帧局部压力已为满幅的 85%–97%。按同一输入理想均匀重放，局部、身体、发梢分别约在 36、56、71 ms 走到半程；中间姿势存在，但用户可见的采样可能不够密。长按进入稳态后，发、脸和身体会停止独立运动。因此判断自然度时，要把按下、起揉、持续滑动和松手分开看。[实际触点与压力](results/contact-response.json) · [旧实际事件的均匀时钟对照](results/ideal-before.json) · [新版实际事件按旧控制器与 CPU 像素参考复播](results/ideal-after.json)

## 复现与交件

从本目录运行。采集需要 Xcode、CoreSimulator 和已启动的目标 iPhone 模拟器。评分使用 Python、NumPy、SciPy、Pillow 与 FFmpeg/FFprobe。固定时钟重放另外使用 Chromium/Playwright；路径环境变量沿用[动作基准](../../skeletal-player/benchmark/temporal/README.md)。XCTest 和角标仅注入临时副本，使用独立 App Bundle ID。普通 Release 的资源哈希与原有 UI 测试单独核对。[宿主验收](results/release-verification.json)

```sh
python3 capture.py --source ed7ac8a --mode pixels --device "$SIMULATOR_UDID" --out /tmp/apricot-before
python3 capture.py --source working --mode pixels --device "$SIMULATOR_UDID" --out /tmp/apricot-after
python3 paired_analysis.py --run /tmp/apricot-before --out /tmp/before-scores
python3 paired_analysis.py --run /tmp/apricot-after --out /tmp/after-scores
node ../../skeletal-player/benchmark/temporal/capture.mjs --out /tmp/new-eight
python3 frozen-regression.py --captures /tmp/new-eight --out /tmp/new-eight-scores.json
```

[旧画布包](results/before-canvas.zip)与[GPU 画布包](results/after-canvas.zip)保留可无损恢复的原始 RGBA；[轻量测量时间序列](results/traces.zip)保留各手势的真实输入、画布编号与时钟。录屏评分的 537 × 415 原始输入用无损 RGB 归档，配套 JSON 保留原始 PTS。合片保留两段原录屏时间点的并集，逐帧实测使用归档源。[原画布包工具](canvas_archive.py) · [录屏与画布评分](paired_analysis.py) · [合片工具](comparison.py)

```sh
python3 canvas_archive.py restore results/before-canvas.zip --out /tmp/restored-before
python3 paired_analysis.py --run /tmp/restored-before --observed-archive results/before-pixels-observed.json --out /tmp/restored-score
node reference-clock.mjs --templates --out /tmp/press-templates
python3 historical-pose.py --video original-screen.mov --templates /tmp/press-templates --out /tmp/press-fit.json
```
