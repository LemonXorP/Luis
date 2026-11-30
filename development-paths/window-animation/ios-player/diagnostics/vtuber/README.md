# VTuber 表现在 iPhone 模拟器上的复测

本页保留首批开关实验。双舞台宿主上的更新批次已另行归档，并复核了原片配准、真实颜色变化和模式中断。[新批次](review-run/README.md) · [历史原片四组消融](registration-ablation.json) · [完整技术解释](../../../skeletal-player/benchmark/vtuber/review.md)

在同一个杏栗 Release 中可切换「VTuber 表现」。这组实验用同一版本的播放器、母图和骨骼做开关对照。XCTest 实际按下、拖动再松开，simctl 独立录制画面。交错次序为开、关、关、开、开、关。每一轮依次摸头、揉左脸和揉右脸。另按同一路径以每秒 25 个 UIKit 点做一次长拖，各状态共 12 段。采集期间这台 Mac 也在运行离线图像评测，记录的是本轮模拟器实际表现。

[头顶原生并排录屏](comparison/head.mp4) · [揉左脸](comparison/left.mp4) · [揉右脸](comparison/right.mp4) · [受控时钟全程对照](../../../skeletal-player/benchmark/vtuber/README.md)

左边关闭表现层，右边开启。三段影片使用预定的第一对短拖记录。以同部位按下时刻对齐，取两部原录屏时间戳的并集。两部位姿都保留到自己下一张源帧。拍点、裁切、原录屏哈希见[合片索引](comparison/media.json)。

## 模拟器结果

iPhone 17 Pro、iOS 26.3.1、WebGL 2。2026 年 11 月 30 日采集。XCTest 从相同位置实际按住和拖动，触点交付时刻由系统决定。下表给出每种状态下全部同类手势的汇总。

| 原生手势 | 移动整窗录屏更新/秒，关 → 开 | 连续更新间隔 P95，关 → 开 | 30 Hz 综合告警，关 → 开 | 相对母版脸型告警，关 → 开 |
|---|---:|---:|---:|---:|
| 常规短拖，每种状态 9 段 | 44.48 → 58.39 | 18.33 → 18.33 ms | 2/9 → 9/9 | 0/9 → 7/9 |
| 持续慢拖，每种状态 3 段 | 56.10 → 60.00 | 20.00 → 18.33 ms | 1/3 → 2/3 | 0/3 → 2/3 |

手指在同一个位置按稳后，常规短拖的九个静止观察窗内，录屏落入该时间窗的编码采样数中位数从 0 张升至 16 张，其中可能包含重复画面；发冠、脸部相对窗起点的 RGB 变化峰值中位数，分别由 0 升至 0.95、2.30 色阶。窗沿在有损录屏中测得 0.24 色阶。[正常 Release 的两张未触摸截图](release.json)独立测得整幅角色差 1.117/255，窗沿差 0。当场景自发运动时，即使手指的慢揉反应尚未开始也可能有新画面。画面更新率与触摸跟随需要分别验收。

**脸型和回位仍有告警。** 第一对短拖开模式中，原有双虹膜加星夹的配准对摸头报 14.18 倍眼距阈值。左右脸分别出现 1.24、1.63 倍的下颌形状告警，两处峰值发生时眨眼参数为零。改用同一份已记录的头骨矩阵对齐画面，用外眼角、星夹和可见虹膜测眼部后，仍以相同 30 Hz 样本和冻结门限重算。这一对开模式的左右脸分别为 0.823、0.859 倍并通过；摸头在重新睁眼时仍有 1.153 倍眼距告警。这套补充测法仅复算了第一对实录，原门限报告已随全部 24 段保留。[补充测法和逐段结果](socket-replay.json) · [可复算脚本](score_expression.py)

正常 Release 的 48 份播放器资产逐一与源文件对齐，三项原生 UI 测试通过，包含关闭模式画面静止、开启模式无输入也活动的独立截图比较。安装包不包含角标、测试探针或评分代码。[Release 校验](release.json)

## 测量方法

- 采集时关闭整张画布读回。每次绘制单独记录画布编号和动作参数，录像内的角标表明实际呈现了哪个编号。按指针开始到结束移动的完整时间窗统计录屏中发生变化的源编号/秒。开启时本底呼吸也能改变画布，此数字包含自主运动，无法量出皮肤首次跟随手指的延迟。P95 取相邻可见更新间隔，不含动作窗口两端的等待。
- 用同一份冻结阈值评 30 Hz 录屏，记录每段相邻轮廓变化、相对母版的脸型、实际可观测帧数以及眨眼期间仍被触发的告警。未修改原判定，也没有剔掉闭眼帧。[每段逐项评分与来源编号](series/) · [汇总](summary.json)
- 在手指停稳以后，从最后一次真实移动后 260 ms 到放手前 30 ms 单独取窗。对录屏做区域缩小与触点遮除，计算头发、脸和窗沿相对窗口开始画面的最大平均 RGB 变化，单位为 0–255 色阶。没有新画面时，播放器继续显示上一张。原生截图和渲染数据能分别验证是否真的有表演动作，主观真实感仍需真人观看或触摸。
- [实测输入与参数](traces.zip)含各轮 `trace.json`、实测的开关值、各源码 SHA-256 和各原片哈希。第一对短拖另外保存 [关](series/before-light-1-observed.json)及[开](series/after-light-1-observed.json)时的无损画面索引，以 H.264 RGB 无损文件保留评分所用区域，原始时间戳单列在索引里。

## 复现

在上一级 `ios-player/diagnostics` 目录运行，指定启用的 iPhone 模拟器。第一条命令生成一个隔离的 Debug 测试包，开关两组用同一份二进制，只改变启动参数；评分和复核需要 FFmpeg、FFprobe、NumPy、SciPy、Pillow。正常 Release 另验包内资源，3 个 UI 测试验证实际交互与开关。

```sh
python3 capture_series.py --device "$SIMULATOR_UDID" --before working --after working --compare-vtuber --out /tmp/apricot-vtuber-runs
for f in /tmp/apricot-vtuber-runs/*-light*; do
  python3 paired_analysis.py --run "$f" --out /tmp/apricot-vtuber-scores
done
python3 summarize_series.py --runs /tmp/apricot-vtuber-scores --out /tmp/apricot-vtuber-summary.json
```

使用仓库归档独立复算第一对短拖时，解开 `vtuber/traces.zip`，执行以下命令。

```sh
unzip vtuber/traces.zip -d /tmp/apricot-vtuber-replay
python3 paired_analysis.py --run /tmp/apricot-vtuber-replay/after-light-1 --observed-archive vtuber/series/after-light-1-observed.json --out /tmp/apricot-vtuber-replay-score
```

独立眼角配准报告可在 `ios-player/diagnostics` 内执行 `python3 vtuber/score_expression.py` 重建。该命令使用第一对短拖的无损录屏区域与追踪归档。
