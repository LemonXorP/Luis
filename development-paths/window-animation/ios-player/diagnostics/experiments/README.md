# 首次摸头时在两个 rAF 之间补绘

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
