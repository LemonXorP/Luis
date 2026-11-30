# 从一句话追到最后一帧

2026-11-30 按五个项目的固定提交审阅。本页追踪语音、模型文件、协议和游戏事件，区分代码里存在的接口、发送方实际选择的分支、消费方写入的参数。离线探针运行了上游 Python 方法及发布标签的音量算法。Unity AR 场景、Windows Qt 播放器、TTS 权重和 Minecraft 服务均未在这次审阅中联机运行。

## 两条显示路径和三种时钟

| 入口 | 输入与消费者 | 动作时钟与边界 |
|---|---|---|
| 主仓桌面窗口 | Qt/OpenGL 读取本地模型，独立队列让音频处理器打开文件，播放设备另有队列。 | 画布请求 `int(1000/120)=8` ms 的定时器，回调请求重绘。嘴按打开音频文件之后的墙钟时间取样，记录的调用间隔、音频硬件的播放进度和屏幕实际呈现间隔可能不同。 |
| Playground AR | Python 通过 WebSocket 发模型或音频的文件 ID，Unity 通过 HTTP 拉取资源，再在本地实例化角色或播放音频。 | Unity 的呼吸、眼睛和头部在前端更新。音频到齐、被选入播放队列、在指定音源上实际发声分别是三个时刻。消息里没有逐帧骨骼、呈现时间戳或揉脸/摸头区域。 |

两种显示入口可分别配置。桌面查看器开启时，`play_tts` 先投递口型文件，再选择扬声器。其 `else` 绑定在“是否配置 Playground”上。已配置但暂时断开时，桌面仍可收口型任务，两个扬声器分支均被跳过。下表是取固定提交中 `play_tts` 方法体、以桩替换文件与输出设备的调用计数。[启动与线程](https://github.com/AkagawaTsurunaki/ZerolanLiveRobot/blob/aad29d093295eef351da03a0bbe6ffac5539716d/bot.py#L56-L96) · [发声路由](https://github.com/AkagawaTsurunaki/ZerolanLiveRobot/blob/aad29d093295eef351da03a0bbe6ffac5539716d/bot.py#L516-L532) · [桌面队列](https://github.com/AkagawaTsurunaki/ZerolanLiveRobot/blob/aad29d093295eef351da03a0bbe6ffac5539716d/services/live2d/live2d_viewer.py#L37-L83)

| Playground 状态 | 桌面 sync_lip | 本地音箱 enqueue_sound | 远端 play_speech |
|---|---:|---:|---:|
| 未配置 | 1 | 1 | 0 |
| 已配置且断开 | 1 | 0 | 0 |
| 已连接 | 1 | 0 | 1 |

### 桌面路径的最后一次写入

主仓要求 `live2d-py==0.5.0`。在该版本标签上，`WavHandler.Update` 取上次至本次的多声道样本，计算 `sqrt(mean(samples²))`。画布把这个值乘以 3 写入 `ParamMouthOpenY`，接着执行 `Update`、`Draw`。C++ 的 setter 同时更新当前值和保存值。每帧先恢复保存值，再求解动作并保存，随后应用条件眨眼、表情、拖拽、呼吸、物理和姿态。最终 `Draw` 才更新模型顶点。特定动作仍可改写同一嘴部参数。自动眨眼路径受 `!motionUpdated` 限制。[实际依赖](https://github.com/AkagawaTsurunaki/ZerolanLiveRobot/blob/aad29d093295eef351da03a0bbe6ffac5539716d/requirements.txt#L35) · [画布调用顺序](https://github.com/AkagawaTsurunaki/ZerolanLiveRobot/blob/aad29d093295eef351da03a0bbe6ffac5539716d/services/live2d/live2d_canvas.py#L31-L56) · [保存参数](https://github.com/Arkueid/live2d-py/blob/0f489500d7d99358400efd35ee8b451ee2ea72c5/Main/src/HackProperties.h#L18-L23) · [C++ 求解](https://github.com/Arkueid/live2d-py/blob/0f489500d7d99358400efd35ee8b451ee2ea72c5/Main/src/LAppModel.cpp#L413-L482) · [绘制](https://github.com/Arkueid/live2d-py/blob/0f489500d7d99358400efd35ee8b451ee2ea72c5/Main/src/LAppModel.cpp#L622-L633)

离线输入四个振幅均为 0.5 的单声道样本。读完整段时 `Update()=True, GetRms()=0.5`，下一次 `Update()=False, GetRms()=0.5`。Python 画布下一帧跳过写入，未显式收口。非零结尾存在保留张嘴基值的路径，角色最终有没有张嘴还取决于其动作、模型默认值等其他写入者。桌面口型队列也只等待文件入队，连续打开下一段没有等待上一段播放完毕的步骤。杏栗将来接语音时，应单测句末、打断、断连、连续短句，口型取样绑定当前角色实际播放位置。[桌面文件解码与计时](https://github.com/AkagawaTsurunaki/ZerolanLiveRobot/blob/aad29d093295eef351da03a0bbe6ffac5539716d/services/live2d/wave_handler.py#L7-L29) · [音量算法](https://github.com/Arkueid/live2d-py/blob/0f489500d7d99358400efd35ee8b451ee2ea72c5/package/live2d/utils/lipsync.py#L50-L78)

## AR 协议的生产方与消费方

主仓的 `zerolan-data` 钉在 1.5.0（`942e2d8`），核心仓的 ChatGLM3 锁文件也解析到相同提交。数据仓已审默认分支为 1.6.0（`647157d`）。两版的 `protocol.py`、`llm.py`、`tts.py` 经 Git 比对无改动。线上帧封包使用另外一套版本号 `ZerolanProtocol / 1.1`，字段是 `protocol, version, message, action, code, data`。Python 广播给活动连接，Unity 按协议、版本及 action 分派，再按实际 handler 形参类型用 snake_case 配置解码。封包没有目标屏幕、包序号、呈现帧号或插值时长。[主仓依赖](https://github.com/AkagawaTsurunaki/ZerolanLiveRobot/blob/aad29d093295eef351da03a0bbe6ffac5539716d/requirements.txt#L2-L3) · [核心锁文件](https://github.com/AkagawaTsurunaki/zerolan-core/blob/baefa0f78abe756a91ca231fc2f6439b46ebe266/llm/chatglm3/uv.lock#L1197-L1199) · [1.5.0 封包](https://github.com/AkagawaTsurunaki/zerolan-data/blob/942e2d8bd805850ed712e0b58998fc77c5c45d01/src/zerolan/data/protocol/protocol.py#L8-L17) · [广播](https://github.com/AkagawaTsurunaki/ZerolanLiveRobot/blob/aad29d093295eef351da03a0bbe6ffac5539716d/common/web/json_ws.py#L107-L114) · [分派](https://github.com/AkagawaTsurunaki/ZerolanPlayground/blob/fb23d1ed7345d51c73e82d72b1f27750c2e62961/Assets/Scripts/Web/ZerolanProtocolClient.cs#L129-L146) · [类型转换](https://github.com/AkagawaTsurunaki/ZerolanPlayground/blob/fb23d1ed7345d51c73e82d72b1f27750c2e62961/Assets/Scripts/Framework/HandlersManager.cs#L100-L118)

| 动作 | 发送数据 | 消费端效果 |
|---|---|---|
| `client_hello → server_hello` | 客户端先问候，主仓回 `ws_port, res_port`，触发本地连接事件。 | Unity 保存两个端口。主仓暂停本地麦克风，发模型加载消息。 |
| `load_live2d_model` | 将模型目录打 ZIP，注册临时文件，为目录缓存 ID。包内传 `bot_id, bot_display_name, model_file_id`。 | Unity 以 ID 拉包、解压、定位 model3、实例化、挂控制器。已有模型会提前返回。相同路径的磁盘资产改动与已注册 ZIP 的刷新需要单独处理。 |
| `play_speech` | `bot_id, bot_display_name, file_id, transcript, audio_type, sample_rate, channels, duration`。 | 根据 bot_id 查 SpeechController，找不到会回退到场景注入的控制器。异步拉音频完成后才入队，空闲时用 AudioSource 播放并显示字幕。当前解码分支支持 WAV、OGG、MP3，裸 PCM 不在此分支。 |
| `add_history / show_user_text_input` | 对话文本、角色类别或显示名。 | 更新聊天与 UI，消息没有动画幅度。 |

这里有两个与表情可信度直接相关的集成测试点。两个独立请求可能因资源下载顺序不同而颠倒入队。语音 handler 按角色选队列，而嘴型控制器使用场景里 `FindObjectOfType<AudioSource>()`。场景有多个音源时，需要核对实际绑定的对象实例。两者都是源码可达的风险，本次没有把它们计作 AR 现场故障。[模型与语音发包](https://github.com/AkagawaTsurunaki/ZerolanLiveRobot/blob/aad29d093295eef351da03a0bbe6ffac5539716d/services/playground/bridge.py#L62-L130) · [模型接收](https://github.com/AkagawaTsurunaki/ZerolanPlayground/blob/fb23d1ed7345d51c73e82d72b1f27750c2e62961/Assets/Scripts/Handlers/Live2DHandler.cs#L33-L79) · [语音接收](https://github.com/AkagawaTsurunaki/ZerolanPlayground/blob/fb23d1ed7345d51c73e82d72b1f27750c2e62961/Assets/Scripts/Handlers/SpeechHandler.cs#L22-L34) · [解码类型](https://github.com/AkagawaTsurunaki/ZerolanPlayground/blob/fb23d1ed7345d51c73e82d72b1f27750c2e62961/Assets/Scripts/Web/Api/HttpApi.cs#L192-L223) · [音频队列](https://github.com/AkagawaTsurunaki/ZerolanPlayground/blob/fb23d1ed7345d51c73e82d72b1f27750c2e62961/Assets/Scripts/Controller/SpeechController.cs#L62-L83) · [嘴部绑定](https://github.com/AkagawaTsurunaki/ZerolanPlayground/blob/fb23d1ed7345d51c73e82d72b1f27750c2e62961/Assets/Scripts/Controller/Live2D/MouthController.cs#L29-L55)

## AI 的输出如何变成可见动作

1. ASR 转写或文本进入主仓。普通对话用 `LLMQuery(text, history)` 获取 `response, history`，过滤后触发输出事件。开启情感分析时，从角色已经配置的语音提示词标签中选择一个，有且只有一项则直接使用。选择结果提供参考音频、参考文本及语言，未被序列化为表情、视线目标或脸颊关键帧。[主仓 LLM 请求](https://github.com/AkagawaTsurunaki/ZerolanLiveRobot/blob/aad29d093295eef351da03a0bbe6ffac5539716d/bot.py#L460-L488) · [情感选择](https://github.com/AkagawaTsurunaki/ZerolanLiveRobot/blob/aad29d093295eef351da03a0bbe6ffac5539716d/agent/api.py#L87-L104) · [输出事件](https://github.com/AkagawaTsurunaki/ZerolanLiveRobot/blob/aad29d093295eef351da03a0bbe6ffac5539716d/bot.py#L386-L406)
2. 主仓可分句，单 worker 调用同步 TTS，按响应字节生成音频文件。核心仓通用 `tts/app.py` 是占位实现。其部署文档明确指向 GPT-SoVITS fork 的 `zerolan` 分支，该分支 `7706224` 的 `zerolan_api.py` 实现了普通与流式端点及字段转换。本次查到的对话调用使用普通端点。主仓另有百度 TTS 适配。普通 `TTSPrediction` 提供音频字节和类型，未提供音素时间戳。即使流式类型有 `seq/is_final`，这些字段也没有进入上表 `play_speech` 封包。[TTS 调用](https://github.com/AkagawaTsurunaki/ZerolanLiveRobot/blob/aad29d093295eef351da03a0bbe6ffac5539716d/bot.py#L420-L436) · [适配器](https://github.com/AkagawaTsurunaki/ZerolanLiveRobot/blob/aad29d093295eef351da03a0bbe6ffac5539716d/pipeline/tts/tts_sync.py#L14-L36) · [通用入口](https://github.com/AkagawaTsurunaki/zerolan-core/blob/baefa0f78abe756a91ca231fc2f6439b46ebe266/tts/app.py#L1-L17) · [指定部署](https://github.com/AkagawaTsurunaki/zerolan-core/blob/baefa0f78abe756a91ca231fc2f6439b46ebe266/README.md#L441-L454) · [fork 真实端点](https://github.com/AkagawaTsurunaki/GPT-SoVITS/blob/7706224f4835ee8e9516e454cc385db8c81d961b/zerolan_api.py#L396-L420) · [数据类型](https://github.com/AkagawaTsurunaki/zerolan-data/blob/942e2d8bd805850ed712e0b58998fc77c5c45d01/src/zerolan/data/pipeline/tts.py)
3. 因而这条链路能给动画的直接信号是“正在播放的声音强弱”。若未来要让杏栗听到名字后看向一侧，须另定义角色 ID、事件时刻、目标位置、超时和抢占规则。安静状态下摸头、揉脸仍以播放器本地手势时钟驱动，SDK 消息、模型推理和网络下载都不属于触摸热路径。后两句是杏栗的设计边界。

## 游戏事件是否能直接推动脸部

在 Koneko 的默认 `master@6954c50`，注册的 `FaceToSoundSourceBehaviour` 仅在玩家、敌对或生物类别声音出现时调用 Minecraft bot 的 `lookAt(position)`。该分支的 Web 服务监听并广播。官方另有 `dev@b582ef3` 实现主动连接的 `ZerolanLiveRobotBridge`，配置默认关闭。启用后连本机 11007，游戏登录时发 `koneko.client.hello`，主仓请求指令列表，客户端回传工具与参数说明。收到 `koneko.server.call_instruction` 时转成本地 `instructionCall`。该数据流控制游戏机器人，源代码没有将此处的声源坐标写入 Unity Cubism。[默认分支的声音行为](https://github.com/AkagawaTsurunaki/KonekoMinecraftBot/blob/6954c50f2d8d476bd97a10b38cdfadf58372ba2b/src/behaviour/faceToSoundSourceBehaviour.ts#L17-L24) · [dev 配置](https://github.com/AkagawaTsurunaki/KonekoMinecraftBot/blob/b582ef3073bcb62c2fdfea7a9bfd9dffd472d7bf/resources/config/webServer.json#L10-L12) · [dev 桥接](https://github.com/AkagawaTsurunaki/KonekoMinecraftBot/blob/b582ef3073bcb62c2fdfea7a9bfd9dffd472d7bf/src/web/zerolanPlugin.ts#L44-L90) · [目标地址](https://github.com/AkagawaTsurunaki/KonekoMinecraftBot/blob/b582ef3073bcb62c2fdfea7a9bfd9dffd472d7bf/src/web/zerolanPlugin.ts#L114-L118)

主仓默认代码有更早的阻断点。`exec_instruction` 对绑定的工具执行同步 `invoke`，工具同步方法 `_run` 直接抛 `NotImplementedError("Call _arun instead")`。离线直接执行该方法复现了异常。即使改走异步，当前 `_arun` 还用 `protocol_obj=` 调用签名为 `emit(self, event)` 的同步 emitter。这里分别是方法级重现和静态签名检查，未验证成功执行游戏命令。照搬这条链无法支撑非触屏事件的动画通过判定。[调用方](https://github.com/AkagawaTsurunaki/ZerolanLiveRobot/blob/aad29d093295eef351da03a0bbe6ffac5539716d/services/game/minecraft/app.py#L60-L74) · [同步与异步实现](https://github.com/AkagawaTsurunaki/ZerolanLiveRobot/blob/aad29d093295eef351da03a0bbe6ffac5539716d/services/game/minecraft/instrcution/tool.py#L26-L34) · [emitter 签名](https://github.com/AkagawaTsurunaki/ZerolanLiveRobot/blob/aad29d093295eef351da03a0bbe6ffac5539716d/event/event_emitter.py#L246-L250)

## 复现离线检查

将主仓 `aad29d0`、live2d-py 的 `v0.5.0` 标签分别检出到同一目录下的 `ZerolanLiveRobot/` 和 `live2d-py/`。下例从检出的源文件抽取原方法并断言上表，在 Python 3 与 NumPy 环境运行。它用桩计数到达的设备调用，因此无法量测音频输出延迟或显示刷新率。

```python
import ast
from pathlib import Path
import runpy
from unittest.mock import Mock, patch

import numpy as np

def original_method(path, class_name, method_name):
    tree = ast.parse(Path(path).read_text())
    cls = next(n for n in tree.body if isinstance(n, ast.ClassDef) and n.name == class_name)
    method = next(n for n in cls.body if getattr(n, "name", "") == method_name)
    namespace = {"AudioFileType": str, "save_audio": Mock(), "logger": Mock()}
    for arg in method.args.args:
        arg.annotation = None
    method.returns = None
    exec(compile(ast.Module([method], []), path, "exec"), namespace)
    return namespace[method_name]

play = original_method("ZerolanLiveRobot/bot.py", "ZerolanLiveRobot", "play_tts")
event = Mock()
event.prediction.audio_type = "wav"
for configured, connected, expected in [
    (False, False, (1, 1, 0)), (True, False, (1, 0, 0)), (True, True, (1, 0, 1))
]:
    bot = Mock()
    remote = bot.playground
    remote.is_connected = connected
    if not configured:
        bot.playground = None
    play(bot, event)
    assert (bot.live2d_viewer.sync_lip.call_count, bot.speaker.enqueue_sound.call_count,
            remote.play_speech.call_count) == expected

module = runpy.run_path("live2d-py/package/live2d/utils/lipsync.py")
wav = module["WavHandler"]()
wav.pcmData = np.array([[0.5] * 4])
wav.numFrames = wav.sampleRate = 4
wav.startTime = 10.0
with patch("time.time", return_value=11.0):
    assert (wav.Update(), wav.GetRms(), wav.Update(), wav.GetRms()) == (True, 0.5, False, 0.5)

run_tool = original_method("ZerolanLiveRobot/services/game/minecraft/instrcution/tool.py",
                           "KonekoInstructionTool", "_run")
try:
    run_tool(None)
except NotImplementedError as error:
    assert str(error) == "Call _arun instead"
else:
    raise AssertionError("预期同步入口报告异常")
```
