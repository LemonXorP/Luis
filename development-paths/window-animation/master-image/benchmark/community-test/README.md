# 单张角色图如何变成趴窗母版 · 社区工作流复测

[打开图片对照与测量](https://doyoulikelin-wq.github.io/Luis/development-paths/window-animation/master-image/benchmark/community-test/) · [后端路线步骤 02](https://8.160.185.134/lamd/tech/backend#tech-back-visual) · [最终取景图匿名评审](https://doyoulikelin-wq.github.io/Luis/development-paths/window-animation/master-image/benchmark/community-test/delivery/review/)

## 如何选社区方法

| 出处 | 作者实际使用的入口 | 这次怎样用 |
| --- | --- | --- |
| [Character Anchor，MIT，固定版本](https://github.com/hechucaixuanzhi/character-anchor-skill/blob/ad91076cd478a3331230958bc7ba31724ddd3d55/SKILL.md) | 作者为 Codex 内置出图写的角色一致性工序。以原始图和角色卡编译提示词，允许单参考先出候选；完整资产库另需四种经批准的视图 | 同一内置入口，保留单图供应条件。每次重新投原图，另投无身份的姿势图。项目自行编写英文身份卡、可改部位、左右约定和三条取景线；没有训练角色或生成侧视身份图。本次工具未返回底层 checkpoint、seed 或采样器 |
| [Floneyyang 的动画关键帧原提示，固定版本](https://github.com/Floneyyang/character-consistency-toolkit/blob/8202dad347aaf678ac42b35434013ea308c39be9/prompts/animation-keyframe-v2.md) | 作者项目使用 OpenAI Images Edit 的 GPT Image 2。模板让角色表决定身份与服饰，用另一个场景说明决定取景或动作 | 作为选型对照。原提示要求 16:9、膝上或全身，直接照用不满足 6:5 趴窗。这里没有 GPT Image 2 快照的调用回执 |
| [AnyPose LoRA 作者说明](https://huggingface.co/lilylilith/AnyPose) · [双输入工作流固定源码](https://huggingface.co/spaces/linoyts/Qwen-Image-Edit-2511-AnyPose/blob/924c4614907b6054143387d2ccf4edaf6a0ccb51/app.py) | Qwen-Image-Edit-2511，人物图在先、姿势图在后，匹配 Lightning 与 AnyPose LoRA | 实际请求公开部署，保留配置和错误。2511 的两个 worker 未返回图，2509 官方部署也未出图。服务可用性单独记账，此处没有 Qwen 画质成绩。[请求脚本与回执](qwen/) |

## 测试怎么做

1. 输入固定为同一份[杏栗原图](../../../examples/apricot/reference.png)和[无身份姿势图](../../pose-guide.png)，均为前一轮已归档的文件。A、B 同时提交，各两次。A 逐字复用上一轮较长的 B 提示词，本轮 A1/A2 均是新调用；B 采用社区身份卡做法。每次只生成一个不透明 PNG，六张内置输出均为 1374 × 1145。沿用制作工单统一等比配准到 570 × 475，没有对首次成绩单独修脸、调取景或选最好的一次。[先行设计](design.json) · [A 指令](../prompts/apricot-B.txt) · [B 指令](prompts/character-anchor.txt) · [四次运行](run.json)
2. 先对身份，再看手窗和取景。原图中按观看者方向核对 S 弯铜刘海、橄榄绿眼睛、右鬓四角星和右颊三颗雀斑。参考和候选并排原图及小窗复看，另外测发顶和窗沿位置、两眼下方的可见软颊截面。取景目标沿用原工单：发顶上方应留图高 4%–8%，窗沿上缘落在 88%–92%。[逐图测量与标注](assessment/README.md)
3. 首轮发现 B 两张都露出了金胸针。把下巴描线中心到窗沿上边的距离加入诊断，用姿势稿和旧工作母版校准读法。再对 B 做一次有记录的纠错：其余文字和两张输入维持原样，只追加下巴压低、肩胸藏到窗后、发顶/下巴/窗沿三线的指令，从原图独立生成 C1、C2。这个观察来自上一批结果，B/C 属于跟进试验。对照里的两张 B 复用首轮，全程共六张内置新图。[C 的完整提示词](prompts/character-anchor-close.txt) · [纠错前登记](correction/design.json) · [B/C 工单](correction/run.json)

## 两条水平线合格，还要看人物是否贴着窗沿

| 提示方法 | 样本 | 发顶留白 | 两侧窗沿位置 | 下巴至窗沿 |
| --- | --- | ---: | ---: | ---: |
| 旧提示同批重跑 | A1 | 3.58% | 89.26% | 22 px |
| 旧提示同批重跑 | A2 | 2.11% | 89.47% | 18 px |
| 社区单图身份卡 | B1 | 8.00% | 85.89% | 59 px |
| 社区单图身份卡 | B2 | 6.95% | 86.32% | 62 px |
| 身份卡加贴窗纠错 | C1 | 5.89% | 85.89% | 14 px |
| 身份卡加贴窗纠错 | C2 | 6.11% | 82.95% | 7 px |

下巴选点精度约 ±2 设计像素，姿势稿为 14 px，旧工作母版为 28 px。先看两只手是否各自扣过同一条边，再看下巴、肩胸和窗沿相对位置。B 有清楚的手指接触，人物仍可能显得站在窗后。返工时只等比放大和平移整幅画，会将下巴间距一并按相同比例缩放；要改变人物相对窗沿的位置，需要在姿势工序处理。[下巴读数](assessment/chin-gap.json) · [标注实图](assessment/chin-gap.png)

六张内置首图都至少有一条取景线落在目标带外。另做一次可重复的交付取景试验，用同一条均匀缩放和垂直平移将发顶、窗沿对到图高 6% 和 90%，保持人物横纵缩放相同。只适用于外侧黑底和贯穿的平直窗沿；将裁到发丝、碰到侧面饰件、窗沿两侧不平或需大幅缩放时返回待人工。这次处理后的六张都进了发顶和窗沿两条目标带，最终图还要单独看脸、手和低头姿势。首图质量、返工成功和真人认可分别记账。[返工代码](frame_fit.py) · [逐图变换、摘要与返工测量](fit-results.json)

工程复看优先展示 **C1 的交付取景版**。它把胸针和肩胸藏回窗后，返工后下巴离窗沿仍为 14 px，发顶 6.11%，窗沿 89.89%。C1 首次配准图的两侧眼下肤色切线为 72/70 px；C2 为 67/65 px。原图与候选按两眼间距统一为 119 px 后，C1 最终取景版的右颊仍为三斑、左颊零斑，三斑相对参考的最大点位差为 1.50 个对齐像素。发束、眼形、星夹与手指接触还要看人眼观感。此处只有一个角色，真人评分仍为零。[C1 首图](frames/c1.png) · [C1 取景返工](fitted/c1.png) · [眼睛、雀斑、手与脸颊细节](assessment/contact-sheet.png)

## 开源权重的独立实测

另用 Black Forest Labs 针对 FLUX 的双图姿势工作流，图一给人物，图二给姿势。使用本机 M3 Pro、MFLUX 0.19.0、FLUX.2 Klein 4B 蒸馏权重的 MLX 4-bit 版本，固定量化仓 revision、11 个文件摘要、960 × 800、4 步、guidance 1 和两个种子。输入图片和统一配准的 570 × 475 检查画布与上组相同；模型、采样器、实际提示词及原生输出分辨率不同，单独记录质量。[BFL 官方示例](https://github.com/black-forest-labs/skills/blob/8907d515b0ac270a988ec7a239add81ee13d6cba/skills/flux-image-best-practices/rules/multi-reference-editing.md#pose-guidance) · [量化模型、文件、复现代码](klein/README.md)

种子 42101 和 42102 均有两只手扣住窗沿，却露出胸针和肩胸，下巴距窗沿 92 / 76.5 px。第一张画出灰色左竖框，只能自动测到右侧窗沿为 87.37%；第二张两端窗沿为 87.37% / 87.58%，右颊多画了一颗雀斑。用首个种子作配对纠错后，左侧竖框消失，下巴只从 y=323 移到 321，右端窗沿却从 415 抬到 383。间距缩到约 62–63 像素，胸针仍在，窗沿下新增黑带。 [原生执行记录](klein/results/run.json) · [独立纠错记录](klein/correction/results/run.json) · [三张开源样件的身份和姿态复核](assessment/klein-observations.md)

## 复现与交付

使用 Python 3、Pillow、NumPy、Node 20+、ffprobe。部位测量还用 OpenCV。以下命令在此目录运行。登记脚本从归档原图重建两轮工单；同入口仍缺少种子和模型修订号，新生成结果有随机性。

```sh
python register.py
python register.py --correction
python frame_fit.py
python register.py --delivery
node ../benchmark.mjs check run.json
node ../benchmark.mjs check correction/run.json
node ../benchmark.mjs check delivery/run.json
python -m unittest test_frame_fit
```

[A/B 原图匿名包](review/)用于比较生成版本，[B/C 最终交付图匿名包](delivery/review/)绑定等比返工后的确切字节。首次 A/B 的组名在表里为 A/B；后两份通用两臂计分器里的 A/B 对应文中 B/C。两套盲审的操作员键独立保管，评委只收到匿名目录。实际交接用 `pipeline.mjs review CHARACTER_JSON delivery/run.json KEY.json REVIEW1.json REVIEW2.json REVIEW3.json` 检查最终中性图和真人票。当前新图没有真人投票，保持候选状态。动作稳定性要在获选图拆层、绑定后重新测。[实际分项计票](delivery/score.json)
