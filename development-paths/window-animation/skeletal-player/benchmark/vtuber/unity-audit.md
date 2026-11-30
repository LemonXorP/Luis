# ZerolanPlayground 的一帧如何驱动 Live2D

**结论**　可借鉴的是各个输入分别驱动的参数及其时间尺度。公开客户端能装载 Cubism 模型、播放动作片段、眨眼、摆动身体、跟随指针、按音量张嘴。它没有定义头顶和左右脸的触区，也没有绑定独立脸颊、头发、手指和窗沿。将 AR、摄像头注视或自然揉脸当作同一个已验证能力，会选错播放器方案。

本次核对 Playground 的提交 `fb23d1e`（2025-07-01）。作者要求手工导入 Cubism，没有给出版本。下文 SDK 行为以该提交之前最近的官方正式标签 **Cubism SDK for Unity 5-r.4**（2025-05-29，`55c48dd`）为对照。项目、场景、官方实现的静态核对已完成。Unity Player、Vuforia 跟踪和实际模型画面未实测。[项目安装说明][setup] · [SDK 对照版本][sdkversion]

## 从消息走到模型

1. `Application.Start` 创建并注入 handlers，管理器按 `OnProtocolReceived` 注册 action 并将消息反序列化为 handler 声明的类型。`load_live2d_model` 的输入是模型包的文件 ID。客户端异步下载 ZIP 到本地，按 `persistentDataPath/fileId` 解压。目录已存在就复用。两个事件若在下载完成前先后进入，都可能通过 `_model == null` 检查。四个行为在各自的 `Start` 又从全场景找第一个 CubismModel，多实例时归属不确定。[注册][register] · [加载器][load]
2. 递归按文件名包含 `.model3.json` 过滤。零个或多个候选都会抛错。唯一候选用自定义文件加载器读字节、文本和贴图，再执行 `CubismModel3Json.ToModel()`。模型必须预先有可变形网格和参数，单张 PNG 没有这样的运行时数据。[模型选择与实例化][util] · [资源读取][readfile]
3. 另建 Unity Legacy `Animation`，按文件遍历顺序收集路径包含 `.motion3.json` 的文件，转成 legacy clip，用仅去掉最后一个扩展名的文件名注册，再播放列表第 0 项。SDK 可依该 clip 的 `Meta.Loop` 设定循环。该入口没有按 `Idle` 组挑选、手势指定片段或设置片段优先级。无 motion 时访问空列表抛错，外层仅记录异常，随后继续挂控制器、调整相机、发「Live2D加载完毕」。这条日志不能用于验收动作是否播放。[片段注册][clips] · [文件枚举][walk] · [循环设置][loop] · [错误边界][load]
4. `Root → ImageTarget → Live2D Root → 加载的模型` 是已提交场景里的父子链。前三个 Transform 的 fileID 依次为 `845079655 / 249234704 / 586575967`。ImageTarget 的名字是 `ZerolanPlaygroundQRCodeImageTarget`，引用 `Vuforia/MetaChara.xml`。相机预制体在场景覆盖中被标为 `MainCamera`。2D 模式重设相机及 ImageTarget 姿态，按子 MeshRenderer 包围盒拟合取景；AR 模式启用 Vuforia。AR 移动会改变相机与整个人物的相对姿态，用画面绝对坐标测脸型前须消掉这个全局变化。[场景靶标][target] · [模型父节点][livetransform] · [相机覆盖][cameraprefab] · [切换与取景][camera]

## 每条控制通道实际写什么

| 行为 | 项目里写入的东西 | 对本播放器的影响 |
|---|---|---|
| 眨眼 | 左右眼 `ParamEyeLOpen / ParamEyeROpen` 用 Override。自动输入的间隔是 2.5 ± 2 秒均匀抽样。对照 SDK 的闭合、停闭、张开时长为 1 / 0.5 / 1.5 个内部时间单位，以 Timescale=10 推进，名义时长约 100 / 50 / 150 ms，实际受逐帧状态切换影响。空闲倒计时使用普通 deltaTime。 | 眨眼可以叠在揉脸表情上。给眼睑定义唯一最终开合值，并检查持续按压时是否突然睁眼。[项目眨眼][blink] · [SDK 相位][autoblink] |
| 呼吸 | 只写 `ParamBodyAngleY`。Centric、通道 0、速度 1、中心 0.5、范围 0.5、周期 4 秒。SDK 用参数上下界计算中心和振幅；对于对称参数范围，以上设定覆盖从下界到上界的完整正弦周期。 | 同一组常数遇到大幅度身体 keyform 会摇晃过头。杏栗应按颈肩实际投影位移验收，同时把扒窗的手指固定。[项目呼吸][breath] · [SDK 振幅][harmonic] |
| 注视 | 项目寻找 Demo 的 `CubismLookTarget`，缺少则挂到场景相机。对照实现只在鼠标左键按下时读 `mousePosition`，映射成 viewport × 2 − 1，松开返回零向量，`IsActive()` 始终为真。SDK 对输入做 `InverseTransformPoint`、减去中心、用默认 0.15 秒 SmoothDamp，再按 X/Y 乘 Factor。项目给头部角度和眼球 `ParamAngleX/Y、ParamEyeBallX/Y` 全部设置 Override、Factor=50。 | 相机提供屏幕投影；驱动输入来自指针。若模型无旋转、缩放、平移，眼球参数非重复、范围 [-1,1]，稳定局部横坐标 0.02 即到上限；同样输入给 ±30 的头只写入 1。两者不能照抄同一个增益。AR 下还要检查父级变换，松手返回的世界零点可能映射为非零局部目标。[项目注视][look] · [SDK 输入][looktarget] · [坐标与阻尼][lookctrl] · [因子][lookparam] · [写入界限][blend] |
| 嘴部 | `play_speech` 按文件 ID 与类型下载音频，完成后入队，SpeechController 按队列取 clip，用自身 AudioSource 播放，并单独按消息 duration 显示字幕。MouthController 则全场景找 AudioSource 绑定，未显式持有刚才的语音源。High、Gain=10、Smoothing=1。对照 SDK 默认/High 分支使用 256 个样本，读取通道 0，算 RMS × 10，夹到 [0,1]，按 0.1 秒 SmoothDamp，再用 `ParamMouthOpenY` 驱动张嘴。 | 这是振幅口型。原始 RMS ≥0.1 时平滑前已饱和；相同音量的不同元音会给出相同目标。包里只有文本和时长不能还原音素。如果引入音频，绑定实际播放源，记录采样时间、音频时钟及嘴部参数。异步请求完成顺序也可能与消息到达顺序不同。[消息][speechhandler] · [播放队列][speech] · [项目嘴部][mouth] · [SDK 音频采样][rms] |

## 谁最后写眼睛、物理与遮罩

- 在对照 SDK 中，裸 `ToModel()` 的 `shouldImportAsOriginalWorkflow` 默认 false。Original Workflow 分支才集中添加 UpdateController、ParameterStore、Pose、Expression、Fade；物理则在该分支外检查 `FileReferences.Physics` 并据此构造 PhysicsRig。故引用有效 `.physics3.json` 的模型可以有发梢摆动，幅度、输入、输出仍取决于包内 rig。公开树里没有模型样本可验证是哪几缕头发。[ToModel 默认参数][tomodel] · [工作流与物理条件][physics]
- `model3.json` 的 EyeBlink/LipSync 组已可让导入器添加对应控制器及参数标记；Playground 四个包装器仍调用 `AddComponent`，再用 `GetComponent` 配置其中一个。SDK 的参数收集会取到每个参数对象上的所有同类标记。对带这两组的包，会有重复注册风险。同一目标被同值覆盖仍可能看起来正常，所以要打印各类型实例数、每个参数的写入者、顺序及最终值，不能只看画面。反过来，包缺少包装器硬编码要求的参数 ID 时，该包装器会抛异常，前面完成的其他绑定可能还在运行。[导入时注册][groups] · [项目眨眼][blink] · [项目嘴部][mouth] · [参数收集][collect]
- SDK 的确定性排序表给出 Expression 300 → EyeBlink 400 → Mouth 500 → Harmonic 600 → Look 700 → Physics 800 → Render 10000 → Mask 10100。这是 **有 CubismUpdateController 并由它分发时** 的顺序。此项目的默认导入路径和四个包装器未显式添加该管理器；例如 LookController 在缺少管理器时自行执行 LateUpdate。输入采样和输出写入也分属不同回调，音量在 Update 采样，自动眨眼在 LateUpdate 写 EyeOpening。此源码不足以证明所有控制器每帧都按排序表执行。[调度器][order] · [排序与委托][update] · [回退与刷新][fallback]
- 模型的 HitAreas 在 SDK 可生成 hit drawable 和 raycastable。本项目公开 handler 的 action 列表和 Live2D 包装器没有把命中结果连到头顶、左右脸颊或手势状态机。`SettingController` 有 TouchPhase 和 UI raycast，服务的是设置面板。SDK 内部裁剪遮罩控制 drawables 的可见部分；脸颊压缩的网格、头发遮挡后面的补画、保持手指和窗沿固定，仍须在模型包中制作并做极值检查。[HitAreas 导入][hits] · [协议 action][routes] · [UI 触摸][settings]

## 接入前能复核的故障

| 条件 | 已核查的边界与应做的测试 |
|---|---|
| 新拉取工程直接 Build | EditorBuildSettings 唯一启用场景是 `Assets/SamplesResources/Scenes/0-Main.unity`，GUID `a09cb257d566c489595b16ab37547666`；树中唯一场景是 `Assets/Scenes/Main Scene.unity`，GUID `9fc0d4010bbf28b4594072e72b8655ab`。部署前明确选用场景并生成构建日志。公开树没有上述图像靶标 XML、模型包、Vuforia 本地 tgz；安装指南另外要求手工取得 Cubism、Vuforia、DOTween、TriLib 等。检查模型和 SDK 各自的授权。此提交的仓库根目录未提供 LICENSE。[构建清单][build] · [真实场景 GUID][guid] · [包清单][manifest] · [安装说明][setup] |
| 默认输入后台 | 该工程 `activeInputHandler: 1`，依赖 Unity Input System 1.14.0。Unity 的枚举把 1 映射为仅启用新输入系统，前述 Demo 的注视却调用旧 `UnityEngine.Input.GetMouseButton`。复现时同时查 Player 的输入选项与运行日志；应在目标平台验证按下、滑动和取消，或者适配新输入 API。[工程设置][inputconfig] · [Unity 官方映射][inputmap] · [旧输入调用][looktarget] |
| 空动作包、缺失 ID 或重复参数组 | 用 A 包配置空 Motion，B 包去掉右眼 ID，C 包同时指定 EyeBlink 与 LipSync 组。分别记录成功消息、真实活动 clip、控制器数、标记数和每帧最终值。可以把「加载成功、有底图」与「所需动作能播放」分别断言。[加载器][load] · [导入时注册][groups] |
| 指针移动、AR、音频混合 | 先在固定姿态下输入局部轴 0 / 0.01 / 0.02 / 0.2，再对旋转和平移后的靶标重复；同时记录目标位置、四个参数、模型矩阵。为语音测试设置一个无声语音源和一个独立有声源，验证 mouth 的 AudioSource 实例等于语音播放源。SDK 引擎所选确切版本和模型须写入采样记录。 |

在 Playground 固定提交的仓库根目录，可用以下命令重查三个边界。它们检查公开资源和接线，不能代替 Unity 播放测试。

```sh
git ls-files '*.unity' '*.moc3' '*.model3.json' '*.motion3.json' '*.physics3.json' '*MetaChara.xml'
rg -n 'path:|guid:' ProjectSettings/EditorBuildSettings.asset 'Assets/Scenes/Main Scene.unity.meta'
rg -n 'activeInputHandler' ProjectSettings/ProjectSettings.asset
rg -n 'Live2D Root|mTrackableName|mDataSetPath|value: MainCamera' 'Assets/Scenes/Main Scene.unity'
```

## 杏栗的落点

触点先从屏幕逆变换到母版坐标，在头顶、左脸、右脸分别锁定命中对象。局部接触决定受力的眼睑和脸颊，头与身体吸收较小的整体位移，发梢从头运动取得有延迟的输入。手和窗沿继承固定父层。每帧记录触点时间、模型坐标、每个通道的目标和实际值、夹限/饱和、各部位变换、渲染帧号。这样可区分指针采样丢点、通道冲突、头发跟随延迟、以及角色整体被相机带动。若以后采用 Cubism 后端，还需用同一包和同一组手势实测；当前 WebGL 数值与 iOS 录屏不能替代这一步。杏栗当前实现及已执行的 benchmark 见[同目录记录](README.md)。

[setup]: https://github.com/AkagawaTsurunaki/ZerolanPlayground/blob/fb23d1ed7345d51c73e82d72b1f27750c2e62961/README.md#L6-L38
[register]: https://github.com/AkagawaTsurunaki/ZerolanPlayground/blob/fb23d1ed7345d51c73e82d72b1f27750c2e62961/Assets/Scripts/Framework/HandlersManager.cs#L91-L128
[load]: https://github.com/AkagawaTsurunaki/ZerolanPlayground/blob/fb23d1ed7345d51c73e82d72b1f27750c2e62961/Assets/Scripts/Handlers/Live2DHandler.cs#L27-L103
[util]: https://github.com/AkagawaTsurunaki/ZerolanPlayground/blob/fb23d1ed7345d51c73e82d72b1f27750c2e62961/Assets/Scripts/Util/Live2DUtil.cs#L17-L54
[readfile]: https://github.com/AkagawaTsurunaki/ZerolanPlayground/blob/fb23d1ed7345d51c73e82d72b1f27750c2e62961/Assets/Scripts/Util/Live2DUtil.cs#L89-L107
[clips]: https://github.com/AkagawaTsurunaki/ZerolanPlayground/blob/fb23d1ed7345d51c73e82d72b1f27750c2e62961/Assets/Scripts/Util/Live2DUtil.cs#L56-L80
[walk]: https://github.com/AkagawaTsurunaki/ZerolanPlayground/blob/fb23d1ed7345d51c73e82d72b1f27750c2e62961/Assets/Scripts/Util/FileUtil.cs#L15-L29
[target]: https://github.com/AkagawaTsurunaki/ZerolanPlayground/blob/fb23d1ed7345d51c73e82d72b1f27750c2e62961/Assets/Scenes/Main%20Scene.unity#L718-L818
[livetransform]: https://github.com/AkagawaTsurunaki/ZerolanPlayground/blob/fb23d1ed7345d51c73e82d72b1f27750c2e62961/Assets/Scenes/Main%20Scene.unity#L2151-L2181
[cameraprefab]: https://github.com/AkagawaTsurunaki/ZerolanPlayground/blob/fb23d1ed7345d51c73e82d72b1f27750c2e62961/Assets/Scenes/Main%20Scene.unity#L982-L1004
[camera]: https://github.com/AkagawaTsurunaki/ZerolanPlayground/blob/fb23d1ed7345d51c73e82d72b1f27750c2e62961/Assets/Scripts/Controller/CameraController.cs#L24-L86
[blink]: https://github.com/AkagawaTsurunaki/ZerolanPlayground/blob/fb23d1ed7345d51c73e82d72b1f27750c2e62961/Assets/Scripts/Controller/Live2D/EyeBlinkController.cs#L13-L47
[breath]: https://github.com/AkagawaTsurunaki/ZerolanPlayground/blob/fb23d1ed7345d51c73e82d72b1f27750c2e62961/Assets/Scripts/Controller/Live2D/BreathController.cs#L15-L49
[look]: https://github.com/AkagawaTsurunaki/ZerolanPlayground/blob/fb23d1ed7345d51c73e82d72b1f27750c2e62961/Assets/Scripts/Controller/Live2D/LookAtController.cs#L16-L71
[mouth]: https://github.com/AkagawaTsurunaki/ZerolanPlayground/blob/fb23d1ed7345d51c73e82d72b1f27750c2e62961/Assets/Scripts/Controller/Live2D/MouthController.cs#L15-L55
[speechhandler]: https://github.com/AkagawaTsurunaki/ZerolanPlayground/blob/fb23d1ed7345d51c73e82d72b1f27750c2e62961/Assets/Scripts/Handlers/SpeechHandler.cs#L22-L33
[speech]: https://github.com/AkagawaTsurunaki/ZerolanPlayground/blob/fb23d1ed7345d51c73e82d72b1f27750c2e62961/Assets/Scripts/Controller/SpeechController.cs#L42-L82
[routes]: https://github.com/AkagawaTsurunaki/ZerolanPlayground/blob/fb23d1ed7345d51c73e82d72b1f27750c2e62961/Assets/Scripts/Data/Route.cs#L5-L19
[settings]: https://github.com/AkagawaTsurunaki/ZerolanPlayground/blob/fb23d1ed7345d51c73e82d72b1f27750c2e62961/Assets/Scripts/Controller/SettingController.cs#L38-L65
[build]: https://github.com/AkagawaTsurunaki/ZerolanPlayground/blob/fb23d1ed7345d51c73e82d72b1f27750c2e62961/ProjectSettings/EditorBuildSettings.asset#L7-L10
[guid]: https://github.com/AkagawaTsurunaki/ZerolanPlayground/blob/fb23d1ed7345d51c73e82d72b1f27750c2e62961/Assets/Scenes/Main%20Scene.unity.meta#L1-L3
[manifest]: https://github.com/AkagawaTsurunaki/ZerolanPlayground/blob/fb23d1ed7345d51c73e82d72b1f27750c2e62961/Packages/manifest.json#L2-L16
[inputconfig]: https://github.com/AkagawaTsurunaki/ZerolanPlayground/blob/fb23d1ed7345d51c73e82d72b1f27750c2e62961/ProjectSettings/ProjectSettings.asset#L1071-L1075
[loop]: https://github.com/Live2D/CubismUnityComponents/blob/55c48ddcc8c765e7af3d0f7d541e12a987ae3a03/Assets/Live2D/Cubism/Framework/Json/CubismMotion3Json.cs#L222-L243
[autoblink]: https://github.com/Live2D/CubismUnityComponents/blob/55c48ddcc8c765e7af3d0f7d541e12a987ae3a03/Assets/Live2D/Cubism/Framework/CubismAutoEyeBlinkInput.cs#L88-L246
[harmonic]: https://github.com/Live2D/CubismUnityComponents/blob/55c48ddcc8c765e7af3d0f7d541e12a987ae3a03/Assets/Live2D/Cubism/Framework/HarmonicMotion/CubismHarmonicMotionParameter.cs#L109-L147
[looktarget]: https://github.com/Live2D/CubismUnityComponents/blob/55c48ddcc8c765e7af3d0f7d541e12a987ae3a03/Assets/Live2D/Cubism/Samples/OriginalWorkflow/Demo/CubismLookTarget.cs#L14-L41
[lookctrl]: https://github.com/Live2D/CubismUnityComponents/blob/55c48ddcc8c765e7af3d0f7d541e12a987ae3a03/Assets/Live2D/Cubism/Framework/LookAt/CubismLookController.cs#L159-L196
[lookparam]: https://github.com/Live2D/CubismUnityComponents/blob/55c48ddcc8c765e7af3d0f7d541e12a987ae3a03/Assets/Live2D/Cubism/Framework/LookAt/CubismLookParameter.cs#L70-L92
[blend]: https://github.com/Live2D/CubismUnityComponents/blob/55c48ddcc8c765e7af3d0f7d541e12a987ae3a03/Assets/Live2D/Cubism/Framework/CubismParameterExtensionMethods.cs#L58-L110
[rms]: https://github.com/Live2D/CubismUnityComponents/blob/55c48ddcc8c765e7af3d0f7d541e12a987ae3a03/Assets/Live2D/Cubism/Framework/MouthMovement/CubismAudioMouthInput.cs#L90-L176
[tomodel]: https://github.com/Live2D/CubismUnityComponents/blob/55c48ddcc8c765e7af3d0f7d541e12a987ae3a03/Assets/Live2D/Cubism/Framework/Json/CubismModel3Json.cs#L357-L378
[physics]: https://github.com/Live2D/CubismUnityComponents/blob/55c48ddcc8c765e7af3d0f7d541e12a987ae3a03/Assets/Live2D/Cubism/Framework/Json/CubismModel3Json.cs#L586-L648
[groups]: https://github.com/Live2D/CubismUnityComponents/blob/55c48ddcc8c765e7af3d0f7d541e12a987ae3a03/Assets/Live2D/Cubism/Framework/Json/CubismModel3Json.cs#L468-L495
[collect]: https://github.com/Live2D/CubismUnityComponents/blob/55c48ddcc8c765e7af3d0f7d541e12a987ae3a03/Assets/Live2D/Cubism/Framework/ComponentExtensionMethods.cs#L26-L53
[order]: https://github.com/Live2D/CubismUnityComponents/blob/55c48ddcc8c765e7af3d0f7d541e12a987ae3a03/Assets/Live2D/Cubism/Framework/CubismUpdateExecutionOrder.cs#L18-L29
[update]: https://github.com/Live2D/CubismUnityComponents/blob/55c48ddcc8c765e7af3d0f7d541e12a987ae3a03/Assets/Live2D/Cubism/Framework/CubismUpdateController.cs#L26-L66
[fallback]: https://github.com/Live2D/CubismUnityComponents/blob/55c48ddcc8c765e7af3d0f7d541e12a987ae3a03/Assets/Live2D/Cubism/Framework/LookAt/CubismLookController.cs#L206-L232
[hits]: https://github.com/Live2D/CubismUnityComponents/blob/55c48ddcc8c765e7af3d0f7d541e12a987ae3a03/Assets/Live2D/Cubism/Framework/Json/CubismModel3Json.cs#L441-L460
[sdkversion]: https://github.com/Live2D/CubismUnityComponents/tree/55c48ddcc8c765e7af3d0f7d541e12a987ae3a03
[inputmap]: https://github.com/Unity-Technologies/InputSystem/blob/5ac6cb14e03a4e4e5faf7bd8fbd915105ae3ff55/Packages/com.unity.inputsystem/InputSystem/Editor/Settings/EditorPlayerSettingHelpers.cs
