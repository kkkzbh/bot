# QQBot 配套服务

`services/` 保存 QQBot 管理的配套服务源码、依赖清单和就绪检查。所有服务随 QQBot 一起部署。

| 目录 | 服务 | 入口与依赖 |
| --- | --- | --- |
| [hbu/](hbu/) | 河北大学 WebVPN、教务与学工代理、短信接收和本机短信同步 | `main.mjs` 与 [短信启动脚本](../scripts/runtime/hbu/)；JavaScript 依赖统一由仓库根目录管理 |
| [voice-tts/](voice-tts/) | GPT-SoVITS 语音合成网关，生产监听 `127.0.0.1:5162` | `app.py` 提供 `/synthesize` 和 `/healthz`；`upstream.py` 启动推理进程；网关与推理依赖分别在 `requirements-gateway.txt`、`requirements-upstream.txt` |
| [voice-asr/](voice-asr/) | sherpa-onnx / SenseVoice 语音识别，生产监听 `127.0.0.1:5161` | `app.py` 提供 `/transcribe` 和 `/healthz`；依赖在 `requirements.txt` |

两个服务均通过 `uvicorn app:APP --app-dir <服务目录>` 启动，`wait-ready.py` 供 systemd 等待模型就绪。TTS 启动脚本位于 [scripts/runtime/voice-tts/](../scripts/runtime/voice-tts/)，生产服务单元由 [systemd 生成器](../scripts/deploy/systemd/render-systemd.mjs) 管理。

环境模板由 `config/` 管理。模型、参考音频、上游推理代码与 Python 环境保存在持久运行目录中，部署路径、准备步骤和运维入口见 [部署说明](../scripts/deploy/README.md#cpu-语音合成)。
