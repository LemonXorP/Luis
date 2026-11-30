# 全身舞台与 Zerolan 的语音消息

主程序把角色台词、音频文件标识和时长放进 `ZerolanProtocol` 1.1 的 `play_speech` 消息。全身舞台读取同一格式，将字幕与表演交给当前角色。内置问候语的 `file_id` 对应 App 和网页一起打包的 WAV。对其他文件标识，舞台按消息时长演示字幕和开口，音频需通过本地音频入口另行导入。

## 源码对照

以下链接固定到本次查验的提交。

| 上游 | 这次核实的代码和用途 |
| --- | --- |
| ZerolanLiveRobot | `PlaygroundBridge.play_speech` 登记音频并发送台词与元数据，默认成功码为 0。仓库采用 MIT。[发包处](https://github.com/AkagawaTsurunaki/ZerolanLiveRobot/blob/aad29d093295eef351da03a0bbe6ffac5539716d/services/playground/bridge.py#L87-L105) · [字段和时长单位](https://github.com/AkagawaTsurunaki/ZerolanLiveRobot/blob/aad29d093295eef351da03a0bbe6ffac5539716d/services/playground/data.py#L17-L27) · [信封与成功码](https://github.com/AkagawaTsurunaki/ZerolanLiveRobot/blob/aad29d093295eef351da03a0bbe6ffac5539716d/common/web/zrl_ws.py#L41-L46) · [许可证](https://github.com/AkagawaTsurunaki/ZerolanLiveRobot/blob/aad29d093295eef351da03a0bbe6ffac5539716d/LICENSE) |
| ZerolanPlayground | Unity 收到 `play_speech` 后按角色选择语音控制器，再从资源服务取音频。仓库根目录无 LICENSE，README 要求单独导入 Cubism、Vuforia 等 SDK。舞台独立实现消息接收。[Unity 接收器](https://github.com/AkagawaTsurunaki/ZerolanPlayground/blob/fb23d1ed7345d51c73e82d72b1f27750c2e62961/Assets/Scripts/Handlers/SpeechHandler.cs#L22-L35) · [根目录及依赖说明](https://github.com/AkagawaTsurunaki/ZerolanPlayground/tree/fb23d1ed7345d51c73e82d72b1f27750c2e62961) |
| zerolan-data | Python 的 `ZerolanProtocol` 定义协议名称、版本、动作、状态码和载荷等字段。本次用原始类型序列化测试夹具。仓库采用 MIT。[协议定义](https://github.com/AkagawaTsurunaki/zerolan-data/blob/647157ddfe043ab89315c31902b0747158c1706d/src/zerolan/data/protocol/protocol.py#L8-L17) · [许可证](https://github.com/AkagawaTsurunaki/zerolan-data/blob/647157ddfe043ab89315c31902b0747158c1706d/LICENSE) |
| zerolan-core | 包含可挂载模型的 LLM HTTP 服务，通用 TTS 应用在此提交中仍是占位实现。舞台问候语随包交付。本轮未调用上游模型。仓库采用 MIT。[LLM 服务](https://github.com/AkagawaTsurunaki/zerolan-core/blob/baefa0f78abe756a91ca231fc2f6439b46ebe266/llm/app.py) · [TTS 应用](https://github.com/AkagawaTsurunaki/zerolan-core/blob/baefa0f78abe756a91ca231fc2f6439b46ebe266/tts/app.py) · [许可证](https://github.com/AkagawaTsurunaki/zerolan-core/blob/baefa0f78abe756a91ca231fc2f6439b46ebe266/LICENSE) |
| KonekoMinecraftBot | 游戏机器人有自己的状态与 WebSocket 广播，独立于本次角色演出。仓库采用 Apache-2.0。[状态管理](https://github.com/AkagawaTsurunaki/KonekoMinecraftBot/blob/6954c50f2d8d476bd97a10b38cdfadf58372ba2b/src/fsm/impl/customFSM.ts) · [广播实现](https://github.com/AkagawaTsurunaki/KonekoMinecraftBot/blob/6954c50f2d8d476bd97a10b38cdfadf58372ba2b/src/web/server.ts) · [许可证](https://github.com/AkagawaTsurunaki/KonekoMinecraftBot/blob/6954c50f2d8d476bd97a10b38cdfadf58372ba2b/LICENSE) |

## 复现

打开全身舞台并点“口型示范”，或在舞台控制台调用 `window.ZerolanSpeech.replay()`。已有上游消息时，将 JSON 字符串或解析后的对象传给 `window.ZerolanSpeech.receive(frame)`。返回 `true` 表示舞台已分发语音事件。未知动作、非 1.1 版本和错误消息返回 `false`。当前接入点接收消息载荷，实时连接 Zerolan 服务所需的 WebSocket 握手与远程音频下载仍待联调。

在 Luis 仓库根目录执行以下命令可离线复测。

```sh
node --test development-paths/fullbody-vtuber/benchmark/zerolan.test.mjs
```

独立 OGG 元数据夹具包含 2 声道、44.1 kHz、时长 1.875 秒。本次用上表固定版本的 `PlaySpeechResponse` 生成载荷，传入 `ZerolanProtocol` 后执行 Pydantic 2.14.4 的 `model_dump_json(indent=4)`，再用两个原类型回读。舞台收到夹具后应显示“听见海浪了吗？”并获得 1875 毫秒的时长。测试也覆盖内置 WAV 映射、外部文件标识以及异常消息后的恢复。[夹具](benchmark/zerolan-play-speech.json) · [测试](benchmark/zerolan.test.mjs) · [上游序列化](https://github.com/AkagawaTsurunaki/ZerolanLiveRobot/blob/aad29d093295eef351da03a0bbe6ffac5539716d/common/web/json_ws.py#L107-L114)
