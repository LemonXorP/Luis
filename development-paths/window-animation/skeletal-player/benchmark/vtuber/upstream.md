# Zerolan 的 VTuber 动作如何映射到杏栗

[Unity 参数写入、场景与 SDK 版本审阅](unity-audit.md) · [消息发送、声音来源、桌面与游戏分支](transport-audit.md) · [杏栗实际控制量和验收](review.md)

2026-11-30 核对五个仓库的默认分支。对摸头和揉脸最有用的是 Unity 前端在角色加载后赋予角色的持续反应。加载代码为呼吸、眨眼、注视、口型装配控制器。其最终效果取决于模型参数、控制器顺序、输入后端和音源。一段预制动作播放时，这些控制器仍挂在同一个模型上。源码还会把模型包里的 `.motion3.json` 转为剪辑并播放找到的第一段。这个入口没有按脸颊触点生成新动作的逻辑。[模型和控制器装配](https://github.com/AkagawaTsurunaki/ZerolanPlayground/blob/fb23d1ed7345d51c73e82d72b1f27750c2e62961/Assets/Scripts/Util/Live2DUtil.cs#L41-L80)

## 实际驱动的参数

| 通道 | ZerolanPlayground 的实现 | 杏栗的参考映射 |
|---|---|---|
| 呼吸 | 对 `ParamBodyAngleY` 施加周期 4 秒的谐波，归一化中心和幅度配置均为 0.5。[源码](https://github.com/AkagawaTsurunaki/ZerolanPlayground/blob/fb23d1ed7345d51c73e82d72b1f27750c2e62961/Assets/Scripts/Controller/Live2D/BreathController.cs#L27-L49) | 用小幅胸肩运动表现呼吸，只让颈部、发梢按各自权重跟随。窗沿与承重指腹固定。上游的归一化幅度不能直接换算成杏栗的设计像素。 |
| 眨眼 | 同时驱动 `ParamEyeLOpen` 和 `ParamEyeROpen`。自动眨眼输入设置 `Mean=2.5`、`MaximumDeviation=2`、`Timescale=10`。[源码](https://github.com/AkagawaTsurunaki/ZerolanPlayground/blob/fb23d1ed7345d51c73e82d72b1f27750c2e62961/Assets/Scripts/Controller/Live2D/EyeBlinkController.cs#L26-L46) | 眼睑控制眨眼与受触后的眯眼，按住时保留左右脸受力差。闭眼会挡住虹膜，验收时要将眼睑遮挡和实际脸型漂移分别记录。 |
| 注视 | 寻找 Demo 注视目标，缺少时挂到相机；对照 SDK 从按下的指针取目标，驱动 `ParamAngleX/Y` 和 `ParamEyeBallX/Y`。四路均设置 `Factor=50`。[源码](https://github.com/AkagawaTsurunaki/ZerolanPlayground/blob/fb23d1ed7345d51c73e82d72b1f27750c2e62961/Assets/Scripts/Controller/Live2D/LookAtController.cs#L29-L70) | 杏栗视线读取头顶/左颊/右颊的接触强度。同区换向不会更新目光目标。脸颊压痕仍由手势决定。 |
| 口型 | 场景的 `AudioSource` 驱动 `ParamMouthOpenY`，增益 10、平滑参数 1。[源码](https://github.com/AkagawaTsurunaki/ZerolanPlayground/blob/fb23d1ed7345d51c73e82d72b1f27750c2e62961/Assets/Scripts/Controller/Live2D/MouthController.cs#L37-L55) | 语音是独立的可选输入。安静的摸头或揉脸可继续使用杏栗自己的嘴角表情。 |

以上为设计映射。杏栗在本地从手势和时钟计算动作，沿用本角色的图层和骨骼，运行这条触摸链路无需外部模型、LLM、TTS 或音频服务。

## 五个仓库各负责什么

| 仓库与提交 | 与动画的关系 |
|---|---|
| ZerolanLiveRobot · `aad29d0` | Python 主程序将模型包和语音资源通过消息发给前端。另有桌面 Live2D 画布，把 WAV 音量映射到嘴张开度，再更新和绘制模型。Qt 请求约 120 Hz 更新，实测上屏帧率需要另外取证。[消息桥](https://github.com/AkagawaTsurunaki/ZerolanLiveRobot/blob/aad29d093295eef351da03a0bbe6ffac5539716d/services/playground/bridge.py#L87-L130) · [桌面画布](https://github.com/AkagawaTsurunaki/ZerolanLiveRobot/blob/aad29d093295eef351da03a0bbe6ffac5539716d/services/live2d/live2d_canvas.py#L37-L56) |
| ZerolanPlayground · `fb23d1e` | AR 场景用 Unity/Vuforia，角色显示路径加载 Cubism `.model3.json`。上表的四个控制器均属于该前端。[加载入口](https://github.com/AkagawaTsurunaki/ZerolanPlayground/blob/fb23d1ed7345d51c73e82d72b1f27750c2e62961/Assets/Scripts/Handlers/Live2DHandler.cs#L45-L79) |
| zerolan-core · `baefa0f` | 提供模型推理服务，如 LLM 普通和流式 HTTP 端点。这一提交中通用 TTS 应用仍是占位，具体语音部署需另查对应模型；配套 GPT-SoVITS 分支有实际推理端点。[LLM 服务](https://github.com/AkagawaTsurunaki/zerolan-core/blob/baefa0f78abe756a91ca231fc2f6439b46ebe266/llm/app.py#L17-L44) · [TTS 入口](https://github.com/AkagawaTsurunaki/zerolan-core/blob/baefa0f78abe756a91ca231fc2f6439b46ebe266/tts/app.py#L1-L17) |
| zerolan-data · `647157d` | 定义带 `action`、`data` 等字段的通用消息和模型输入输出类型。具体如何抬眼或转头由前端控制器实现。[协议](https://github.com/AkagawaTsurunaki/zerolan-data/blob/647157ddfe043ab89315c31902b0747158c1706d/src/zerolan/data/protocol/protocol.py#L8-L17) |
| KonekoMinecraftBot · `6954c50` | 游戏内听到特定类别声音后，机器人朝声源转向。可借鉴“事件携带注意目标”的机制，执行对象是 Minecraft 中的机器人。[声源定向行为](https://github.com/AkagawaTsurunaki/KonekoMinecraftBot/blob/6954c50f2d8d476bd97a10b38cdfadf58372ba2b/src/behaviour/faceToSoundSourceBehaviour.ts#L17-L24) |

三个 Python 仓库顶层许可为 MIT，Minecraft 机器人为 Apache-2.0。所查 AR 前端提交未列顶层 LICENSE，README 要求使用者分别取得 Cubism、Vuforia 等依赖。杏栗独立实现本地动画，参考范围是上面列出的控制思路。此次核对依据公开源码，未运行 Zerolan 的 Unity 工程或测量其帧率。[主仓许可](https://github.com/AkagawaTsurunaki/ZerolanLiveRobot/blob/aad29d093295eef351da03a0bbe6ffac5539716d/LICENSE) · [核心许可](https://github.com/AkagawaTsurunaki/zerolan-core/blob/baefa0f78abe756a91ca231fc2f6439b46ebe266/LICENSE) · [数据许可](https://github.com/AkagawaTsurunaki/zerolan-data/blob/647157ddfe043ab89315c31902b0747158c1706d/LICENSE) · [机器人许可](https://github.com/AkagawaTsurunaki/KonekoMinecraftBot/blob/6954c50f2d8d476bd97a10b38cdfadf58372ba2b/LICENSE) · [AR 前端依赖说明](https://github.com/AkagawaTsurunaki/ZerolanPlayground/blob/fb23d1ed7345d51c73e82d72b1f27750c2e62961/README.md#L18-L32)
