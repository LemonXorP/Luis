# Qwen 原生工作流尝试

两个输入均来自仓库原本公开的角色参考图与匿名姿势图。目标是用原模型验证社区姿势迁移方法。在 1152 × 960 的画布上测试，关闭随机种子和提示词改写。原文改编为杏栗的黑背景、头顶余量、双手和身份标识。[本次提交给服务的提示词](prompt.txt)

| 部署与操作 | 实际结果 |
| --- | --- |
| [linoyts 的固定版本](https://huggingface.co/spaces/linoyts/Qwen-Image-Edit-2511-AnyPose/blob/924c4614907b6054143387d2ccf4edaf6a0ccb51/app.py) | 上传两份 PNG 后取得 GPU。worker 返回 RuntimeError，未出图。[队列结果](results/anypose-42101.json) |
| [同工作流的 abidlabs 版本](https://huggingface.co/spaces/abidlabs/Qwen-Image-Edit-2511-AnyPose/blob/563ac898069a0c0ad19badc140b5420392ab27ef/app.py) | 同底模、同三个适配器及权重，第二个种子，worker 也返回 RuntimeError。[队列结果](results/anypose-fork-42102.json) |
| [Qwen 官方 2509](https://huggingface.co/spaces/Qwen/Qwen-Image-Edit-2509/blob/757d88f5bcaf8959f3e2c3e5d6052c22df2c7b8c/app.py) | 在原生多图工作流上使用同一份趴窗描述，40 步，true CFG 4。服务以 GPU 时长超过允许上限结束请求。[队列结果](results/qwen2509-42101.json) |

[AnyPose 作者说明](https://huggingface.co/lilylilith/AnyPose/blob/27c4b1f7688940d39767e652fe8d87faf44a0881/README.md)要求图 1 为身份、图 2 为动作，底模为 Qwen-Image-Edit-2511，叠加同代 Lightning 4 步，AnyPose base 与 helper 各为 0.7。作者范例要求沿用图 1 的背景；本试验的参考肖像背景是浅色，工单明确替换为图 2 的黑窗和窗沿。模型卡分别列明 [2511](https://huggingface.co/Qwen/Qwen-Image-Edit-2511)、[AnyPose](https://huggingface.co/lilylilith/AnyPose) 和 [2509](https://huggingface.co/Qwen/Qwen-Image-Edit-2509) 的 Apache-2.0 许可。2509 这个独立对照使用其原生图像编辑管线。

从本目录用 Python、requests 和 Pillow 运行 `python replay.py anypose 42101 /tmp/luis-qwen-replay`。其余两种入口为 `anypose-fork`、`qwen2509`。重跑会记录服务实际 revision、种子和退出结果。这里的版本与结果不预测公共队列以后的可用性。三项均没有产出可评分图，质量栏维持未测。
