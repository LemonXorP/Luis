# 杏栗 · 相邻帧与脸型稳定性评测

用真实播放器分别按 30、60 Hz 重放摸头与左右揉脸，再逐帧测量屏幕外轮廓、头部配准后的下颌、下巴和眼距。首轮的三条留出轨迹中，组合门限在每个帧率抓到 45/45 个注入事件，6 个阴性均无告警。

追加的独立轨迹在每个帧率检出 14/15 个故障，2 个阴性均通过。漏报发生在 1200 ms 的 12 px 单帧跳位。外轮廓仍然可见，但全组共用的跟踪有效位把这一帧标为待复核。此版保留发现记录和可复现代码。[报告](results/report.json) · [证据页](index.html) · [分层与绑定](../../rigging-workflow.md)

从本目录用 Node、Playwright/Chromium 运行采集，用 Python、NumPy、SciPy 和 Pillow 运行评分。

```sh
node capture.mjs --out /tmp/luis-temporal-captures
python3 run.py --captures /tmp/luis-temporal-captures
python3 -m unittest discover -v
```
