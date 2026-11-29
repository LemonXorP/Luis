# FLUX.2 Klein 双图编辑复测

输入依次为杏栗原始参考图、匿名趴窗姿势图。使用 Black Forest Labs 在「Pose Guidance」示例中对图 1 人物和图 2 姿势的分工，另外指定同一条窗沿、两手的位置与黑色背景。原作者简短范例也支持第三张环境图；本次只有两个真实输入。项目改写的完整指令随代码保存。[BFL 提示词原始出处](https://github.com/black-forest-labs/skills/blob/8907d515b0ac270a988ec7a239add81ee13d6cba/skills/flux-image-best-practices/rules/multi-reference-editing.md#pose-guidance) · [本次提示词](prompt.txt)

| 工位 | 固定条件 |
| --- | --- |
| 底模 | Black Forest Labs FLUX.2 Klein 4B 蒸馏版。[上游模型卡](https://huggingface.co/black-forest-labs/FLUX.2-klein-4B/blob/e7b7dc27f91deacad38e78976d1f2b499d76a294/README.md) |
| 本次实际载入 | 社区 4-bit MLX 转换，内部索引标记 mflux 0.17.5，模型卡为 Apache-2.0，固定 revision 为 `1cebb9b45c21ece14a42615b16bf5fa4de9b56da`。[实际量化仓](https://huggingface.co/mlx-community/FLUX.2-Klein-4B-4bit/tree/1cebb9b45c21ece14a42615b16bf5fa4de9b56da) |
| 传输与核验 | 从 ModelScope 的同名数据源下载 11 个运行文件。大文件与 Hugging Face 固定版本的 LFS SHA-256 核对，小文件以 Git blob ID 检查后记录 SHA-256，共 4,619,699,524 字节。参考图由编辑器内部按比例限制面积后编码。脚本对实际本地每个文件重新算 SHA-256，再加载模型。[完整文件指纹](weights.json) |
| 推理 | M3 Pro 18 GiB，MFLUX 0.19.0，`Flux2KleinEdit.generate_image(image_paths=[reference, guide])`。输出 960 × 800，4 步，guidance 1.0，Flow Match Euler Discrete。预定种子 42101 和 42102，分两次调用。 |
| 交付 | 两张直接从生成器保存的 PNG、还原实际版本/提示词/文件指纹的运行回执、按既有规则缩放到 570 × 475 的工程测量。 |

在 Apple Silicon 的独立 Python 3.12 环境安装 `mflux==0.19.0` 和 `Pillow==12.3.0`。在这台机器的 Python 3.12.7 上，Pillow 13.0.0 导入时出现类型符号错误，12.3.0 已通过。从本目录执行以下命令，将权重临时放在所选磁盘目录。新输出目录接收全部原生结果。

```bash
hf download mlx-community/FLUX.2-Klein-4B-4bit --revision 1cebb9b45c21ece14a42615b16bf5fa4de9b56da --local-dir /tmp/luis-klein-q4
python replay.py /tmp/luis-klein-q4 /tmp/luis-klein-results
```

## 原始两次与一次跟进

原始种子 42101 在本机用时 162.79 秒，42102 用时 156.63 秒，均直接返回 960 × 800 PNG。分别保留运行时、种子和原生 PNG 摘要。[42101 原图](results/native-42101.png) · [42102 原图](results/native-42102.png) · [原始运行回执](results/run.json)

| 原图 | 发顶余量 | 左 / 右窗沿占图高 | 下巴到左 / 右窗沿（570 × 475） | 制作观察 |
| --- | ---: | --- | --- | --- |
| 42101 | 5.68% | 未读出 / 87.37% | 未读出 / 92 px | 左侧出现灰色竖窗框，锁骨区和胸针入镜，两手从较长的袖口伸下 |
| 42102 | 5.89% | 87.37% / 87.58% | 76 / 77 px | 大领口与胸针入镜，右颊三颗主雀斑下又多一颗较小的深点 |

两张都有铜色中央发束、绿眼和观看者右侧金色星夹。逐项复核仍待真人盲审。工程测量复用项目统一配准和窗沿探测；操作员在每张缩图的下巴中央描线上选一个像素。42101 的左外侧一直是亮色，程序按原协议返回空值。以上观察与亲缘/身份通过率分别记录。[测量数据](results/layout.json) · [下巴采样坐标](chin-picks.json)

看到 42101 的胸口和左边窗框后，保持权重、两图、种子、采样器及初始提示词相同，追加一段头、手、衣领的可见范围和三条构图线约束。这个探索性配对单独报告。[生成前登记](correction/design.json) · [实用完整修订词](correction/prompt.txt)

复跑原始测量可执行 `python measure.py results --chin-picks chin-picks.json`。复跑追加约束的第三张用 `python replay.py /tmp/luis-klein-q4 /tmp/luis-klein-correction --correction`，它仅使用种子 42101。

同种子追加遮挡词的原生 PNG 用时 142.65 秒。铜色发束、右侧星夹与右颊三颗明显雀斑可见，左侧竖窗框消失。注册后，发顶余量为 6.11%，下巴中心描线从 y=323 到 321，右侧窗沿由 y=415 上移至 383。下巴至右窗沿的间距由 92 变为 62 像素，缩短主要来自窗沿上移。两端窗沿位于 80.84% / 80.63%，较原工单要求的 88%–92% 更远。胸针依然可见，窗沿下方出现较宽黑带。该配对记录了一个种子的响应，三个原生样件都还未取得制作准入。[修订原图](correction/results/native-42101.png) · [实测回执](correction/results/run.json) · [几何量测](correction/results/layout.json) · [下巴采样](correction/chin-picks.json)
