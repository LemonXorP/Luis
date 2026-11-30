# 蓝鲸女仆 · 全身 VTuber

[在线试玩](https://doyoulikelin-wq.github.io/Luis/development-paths/fullbody-vtuber/player/) · [校准后的全身透明 PNG](benchmark/registered-neutral.png) · [观看有声实录](https://doyoulikelin-wq.github.io/Luis/development-paths/fullbody-vtuber/benchmark/demo.mp4) · [iOS 模拟器安装包](https://github.com/doyoulikelin-wq/Luis/releases/tag/fullbody-vtuber-preview-20261130)

在「杏栗小窗」App 顶部点 **全身 VTuber** 进入蓝鲸舞台。点「鞠躬」可看头发、袖口和裙摆随动作移动，鞋底停在原地。点「口型示范」会听到“你好呀，我是蓝鲸。今天也很高兴见到你。”也可以导入设备支持的音频，看角色跟随自己的声音开口。网页和 App 共用离线资源，App 启动时默认显示杏栗。

![全身舞台实录截图](benchmark/stage.jpg)

## 从三视图到正面角色

1. 输入为一张 720 × 402 的正、侧、背三视图。以内置图像生成工具重绘正面透明全身母版，保留呆毛、渐变蓝发、女仆头饰、两侧翼饰、鲸鱼围裙、深蓝裙和鞋。生成稿把裙边金色蝴蝶结画得更明显，初稿的腿也偏长。[正面母版](player/assets/front.png) · [输入摘要与两次完整提示](production/image-prompts.json)
2. 用正面母版生成同姿势的闭眼、开口稿。在脸轮廓和刘海边缘搜索 ±4 像素平移，本次最佳整数偏移为 (0, 0)。分别截取双眼与嘴，边缘渐隐 9 像素。舞台保留同一张衣服、发饰和肢体纹理。[表情生成稿](production/expression.png) · [贴片制作代码](production/prepare-face.cjs)
3. 对齐原图和生成稿的呆毛、双眼、下巴、腰、裙底、鞋口和鞋底七处标记。头发和身体横向放宽 11.5%，到鞋子逐渐恢复原宽。原图中裙底至鞋底约占全身高度 6.7%，舞台配准后恢复这一比例。此后的身体动作使用连续纹理网格。头部跟随输入，发梢和衣摆有各自的位移，眼嘴覆盖层与脸共用纹理坐标。当前可动视角为正面，侧面和背面仅用于核对造型。[网格、权重与绘制](player/avatar.js)
4. 点击问候会通过 Zerolan 1.1 的 `play_speech` 接收入口，播放随包的中文 WAV。示范语音在制作时用 MeloTTS 中文模型离线合成，单声道 44,100 Hz，共 132,959 个采样，时长约 3.015 秒。实时音量驱动张口，文件模式还可按同一段 WAV 的音量包络播放。嘴型表现开合幅度，音素区分、摄像头动捕和真实服务联调待做。[五个上游仓库的协议与源码对照](UPSTREAM.md) · [语音合成脚本](production/synthesize.py) · [MeloTTS 中文模型](https://huggingface.co/myshell-ai/MeloTTS-Chinese)

## 验收证据

| 验收内容 | 复核入口 |
| --- | --- |
| 静态眼、嘴贴片 | 各自标注区域以外的非透明像素均为 0。左右虹膜检测框内，静态睁眼图含 3,933 和 3,796 个蓝色像素，闭眼图均为 0。[实际纹理测量](benchmark/assets.json) |
| 真实舞台与动作 | 390 和 1050 像素宽的页面均能播放问候、导入音频，鞠躬回中帧与静息帧相同。567 组姿势各测 2,068 个三角形，最小有向面积比 0.3419，鞋底顶点位移为 0。[浏览器结果](benchmark/browser-results.json) · [动作与配音短片](benchmark/demo.mp4) · [音画对时数据](benchmark/capture.json) |
| iOS 本地切换 | 在 iPhone 17 Pro 模拟器实际操作杏栗 → 全身 → 鞠躬 → 播放问候 → 杏栗。[原生截图](benchmark/ios-stage.png) · [构建与 XCTest](benchmark/ios.json) |
| Zerolan 消息 | 用上游 Python 数据类型序列化的独立样本检查时间单位、字幕和外部文件标识，再核对内置 WAV 的时长。四项测试通过。[协议测试](benchmark/zerolan.test.mjs) |

无提示转写这段问候时，本地 Whisper small 和 medium 都识别出其余台词，角色名分别写成“蓝金”和“兰静”。角色名的听辨、动作自然度和角色相似度仍待真人评审。当前运行记录覆盖 Chromium 和 iOS 模拟器，实体 iPhone、戒指、Unity/Vuforia 场景均待测试。

## 本地复现

从 Luis 仓库根目录运行静态服务，在浏览器打开 [/development-paths/fullbody-vtuber/player/](http://127.0.0.1:8774/development-paths/fullbody-vtuber/player/)。页面运行无需安装前端依赖。

```sh
python3 -m http.server 8774 --bind 127.0.0.1
```

从本路线目录执行以下检查。美术脚本需要 Node 和 `pngjs`，浏览器脚本需要 Playwright 与 Chromium，录屏另需 FFmpeg 和 ffprobe。已有项目外的 Playwright 或 Chromium 时，可设置 `LUIS_PLAYWRIGHT_MODULE`、`LUIS_CHROME_PATH`。

```sh
node production/prepare-face.cjs
node benchmark/check-assets.cjs
node --test benchmark/zerolan.test.mjs
node benchmark/check.mjs
node benchmark/capture.mjs
node benchmark/export-portrait.cjs
```

如需另行合成问候语，安装 `sherpa-onnx`、`soundfile` 并解压 [MeloTTS 的 sherpa-onnx 模型包](https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-melo-tts-zh_en.tar.bz2)，执行 `python production/synthesize.py /path/to/vits-melo-tts-zh_en greeting.wav`。此次模型文件的 SHA-256 为 `bf30582eb1b012250a35b1a4a80e7dfbcf8485e7bb9de0d95efbbeef0e4ad86d`。更换随包音频时应同步更新消息时长和文件播放所用的音量包络。[iOS 源工程与安装方法](../window-animation/ios-player/README.md)
