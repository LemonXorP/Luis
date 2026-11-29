# 用真实 Cubism 模型测参数回放

官方 Mark 样模在 Cubism Core 5.1.0 中解码为 30 个 Drawable、1,703 个顶点。给三个现成参数逐一输入相同的两秒轨迹，每次都从新建模型、默认参数开始。每个参数分别跑 30 Hz（61 帧）和 60 Hz（121 帧）。[运行结果与输入摘要](mark-results.json) · [逐顶点探针](vertex-probe.mjs)

| 原生参数 | 正负限位、默认值 | 网格相对中性的最大位移（模型画布 px） |
|---|---|---:|
| 前发 ParamHairFront | −1 至 +1，默认 0 | 16.7372 |
| 眼球水平 ParamEyeBallX | −1 至 +1，默认 0 | 48.2594 |
| 头部水平 ParamAngleX | −30 至 +30，默认 0 | 9.6586 |

## 怎样判断确实动了，又能停稳

测试把输入表示为中性到对应方向端点的比例。0.00–0.20 秒保持中性，0.60 秒到 +0.65，0.90 秒前保持，1.30 秒到 −0.55，保持到 1.60 秒，1.80 秒回零，2.00 秒结束。相邻关键点线性插值。每个采样点直接写入一个实际参数，调用一次 `Model.update()`，读取所有 Drawable 的 `vertexPositions`。以模型画布的 PixelsPerUnit（本例 2,400）将欧氏距离换算为画布像素，逐顶点取最大值；包含被遮挡的网格。每路首先须有超过 0.1 px 的真实位移，再核对恒值段相对该段第一帧的漂移、回零后的中性残差、两种采样率在共同时间点的差，三项阈值均为 0.001 px。六次运行三个误差实测均为 0。

这组数值验证了真实 Cubism 关键形在给定参数下的输出。程序输入直接驱动 Core，未经过触屏采集、眨眼、物理、motion 混合或 WebGL 合成。Mark 的参数中没有杏栗的双颊或手窗绑定。杏栗导出后还要复用[自己的六参和固定部件校验](../../live2d/README.md)，再把触摸轨迹、屏幕录制和逐帧测量合起来。

## 复跑

使用 Node、Playwright 和 Chromium。本地准备与报告相同摘要的官方 Mark.moc3，以及合法取得的 Cubism Web Core JS。本次测试的 JavaScript 为官方站点提供的 5.1.0，报告保存其 SHA-256。Core、样模与纹理按各自许可从官方获取。本仓库提供测量代码与聚合结果。[固定版本 Mark 文件](https://github.com/Live2D/CubismWebSamples/tree/b1de66b0b1f1cb881d95fb6158622aeb6a2827bd/Samples/Resources/Mark) · [Cubism SDK for Web](https://www.live2d.com/en/sdk/download/web/) · [本轮 Core 构建](https://cubism.live2d.com/sdk-web/cubismcore/live2dcubismcore.min.js) · [官方样模使用条款](https://www.live2d.com/en/learn/sample/model-terms/)

从本目录执行。Playwright 可以使用自己的默认 Chromium，也可用环境变量 `LUIS_CHROME_PATH` 指定浏览器，用 `LUIS_PLAYWRIGHT_MODULE` 选择已安装的 Playwright 路径。

```sh
node run.mjs /path/to/live2dcubismcore.min.js /path/to/Mark.moc3 /tmp/mark-results.json
```

[命令行入口](run.mjs)仅向沙箱页面提供这两个本地文件，确认样模哈希后执行测量。断言失败退出码为 1。若替换 Core 构建或浏览器，请保留新报告中的版本和输入哈希。
