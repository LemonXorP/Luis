# iOS 原生手势调度实验

## 首次摸头时在两个 rAF 之间补绘

在 iPhone 17 Pro 模拟器用同一组 XCTest 短手势做隔离试验。正常 GPU 路径 3 轮，有补绘的路径 2 轮。落指后的 90 ms 内，若已过约 17 ms 仍未收到下次 rAF，用 `performance.now()` 补采一次。取消已挂起的旧回调以防重复绘制或时钟倒退，松手与重置后清除定时器。画布、生产 GPU 着色器、动作权重、回位和压力曲线相同。[补绘差分](early-press.patch) · [每帧编号、源图、压力、实录对应帧与画面量](early-press-result.json)

| 首次摸头 | 正常 rAF（三轮） | 补绘（两轮） |
| --- | --- | --- |
| 录屏首次出现的显著压力（≥0.05） | 0.865、0.972、0.848 | 0.848、0.972 |
| 在录屏中找到的中间压力状态数（0.05 到 0.95 之间） | 1、0、1 | 1、0 |
| 在录屏中找到的定时器中间帧 | 无定时器 | 0、0 |

第一轮试验 App 提交了压力约 0.12、0.55 的定时器帧，对应画面编号 3、4。录屏从编号 2 的静息图直接到了编号 5。第二轮还提交了约 0.92 的定时器帧，录屏从编号 2 直接到了编号 6。按原生帧逐张比较画面，排除触点圈，并以同一段按住后的稳定图为终点。两轮录屏首次显著变化分别走到静息至按稳画面投影的 52% 和 68%，也符合大步进。模型压力与画面变化各自独立测量，头发、脸与身体的反应时间不同。此次未将补绘调度合入正式播放器。物理屏幕在这两个观测点之间呈现过什么，需设备级测量。

从本目录按以下方式复跑；替换设备 UUID，每轮使用新的输出目录。程序先把代码复制到临时目录，再在带观察点的副本上应用补丁。两个试验不修改正式播放器。

```sh
python3 run_early_press.py --source working --mode light --device "$SIMULATOR_UDID" --out /tmp/apricot-early-1
python3 run_early_press.py --source working --mode light --device "$SIMULATOR_UDID" --out /tmp/apricot-early-2
python3 ../paired_analysis.py --run /tmp/apricot-early-1 --out /tmp/apricot-early-scores
python3 ../paired_analysis.py --run /tmp/apricot-early-2 --out /tmp/apricot-early-scores
xcrun simctl launch "$SIMULATOR_UDID" lin.lamd.ApricotWindow
```

用 `trace.json` 中 `sampleSource=timer` 的编号查 `*-display.csv.gz` 的 `paintId`，即可核对该次测试的补绘是否被独立录屏观察到。录屏为模拟器 VFR 输入，真机帧率及主观手感需要单独验证。

## 按住静止时维持刷新回调，松手时复用

静止按住约 400 ms 后，WebKit 已停止绘制相同姿态。本实验仅在手指停住且页面可见时持续登记一个 `requestAnimationFrame` 回调。新的移动或抬指会标记下一次回调需要绘制，其余回调只检查状态。动作曲线、脸颊幅度、GPU 着色器和冻结门槛沿用正式版。iPhone 17 Pro 模拟器运行 iOS 26.3，两个短轨在 App 内仅记帧号、时钟与状态；另一个慢速长轨保存了 432 次绘制记录和 409 张原画布。[源码差分](release-heartbeat.patch) · [源文件及录屏 SHA、三种时钟、逐帧源图与分数](release-heartbeat-result.json)

| 运行 | 左／右脸松手至压力低于 0.99 的首次渲染返回，ms | 左／右脸原生 PTS 峰值 | 左／右脸 30 Hz 录屏峰值 |
| --- | --- | --- | --- |
| 正式 GPU，短轨 1 | 18 / 31 | 0.957 / 0.888 | 1.058 / 1.171 |
| 正式 GPU，短轨 2 | 23 / 30 | 0.900 / 1.097 | 1.111 / 1.025 |
| 正式 GPU，短轨 3 | 26 / 29 | 0.889 / 1.710 | 1.465 / 1.557 |
| 保持回调，短轨 1 | 32 / 30 | 0.969 / 0.996 | **1.651 / 1.428** |
| 保持回调，短轨 2 | 25 / 24 | 0.886 / **1.284** | 0.977 / 0.821 |
| 保持回调，长轨加画布取证 | 33 / 19 | **1.138 / 1.249** | **1.264 / 1.249** |

峰值为该完整手势的最大超阈比例，大于 1 表示报警。两次短轨的松手响应没有一致提前，第一次的左脸 30 Hz 异常比正式版三轮更强。本次保留正式调度器。

长轨右脸松手时，同一段画布原图依次在松手后 0、15、36、61、76、87 ms 取样。原生录屏识别到对应 0、15、36、61、87 ms 的状态。原始 PTS 中的图像抽成 30 Hz 后，保留了源状态 0、36、87 ms，这三张脸的压力分别为 1.000、0.878、0.338。使用相同原图分别评分，App 渲染返回时钟的右脸峰值为 0.864，录屏实际呈现的编号及 PTS 为 1.194。实际录屏 RGB 在原生 PTS 上为 1.249。此处可把播放器已经生成的中间脸形与录屏、再采样各自丢掉的状态逐一对应。带 PNG 取证的长轨会增加渲染负担，不能与轻量短轨比较耗时。

从本目录运行下列命令，系统需有 Xcode、已启动的模拟器、ffmpeg，以及原 benchmark 的 Python 环境。每条短轨使用同一套原生触控 XCTest，长轨沿相同路径以 25 UIKit pt/s 移动。使用独立快照以便固定代码并保留当前工作树。

```sh
TRIAL_DIR=$(mktemp -d)
SOURCE_TREE=fadbebb2f12bc6c2f402c75d9cd86be47d09da85:development-paths/window-animation
git -C "$(git rev-parse --show-toplevel)" archive "$SOURCE_TREE" ios-player skeletal-player examples/apricot touch.mjs start-page.js ':!skeletal-player/benchmark' ':!ios-player/diagnostics/results' | tar -x -C "$TRIAL_DIR"
patch -d "$TRIAL_DIR" -p1 < release-heartbeat.patch
CAPTURE="$TRIAL_DIR/ios-player/diagnostics/capture.py"
for RUN in short1 short2; do
  python3 "$CAPTURE" --source working --mode light --device "$SIMULATOR_UDID" --out "$TRIAL_DIR/runs/$RUN"
done
python3 "$CAPTURE" --source working --mode pixels --long-drag --device "$SIMULATOR_UDID" --out "$TRIAL_DIR/runs/long"
for RUN in short1 short2 long; do
  python3 ../paired_analysis.py --run "$TRIAL_DIR/runs/$RUN" --out "$TRIAL_DIR/scores"
done
python3 ../release-timeline.py --series "$TRIAL_DIR/runs" --reports "$TRIAL_DIR/scores" --out "$TRIAL_DIR/timeline.json"
xcrun simctl launch "$SIMULATOR_UDID" lin.lamd.ApricotWindow
```
