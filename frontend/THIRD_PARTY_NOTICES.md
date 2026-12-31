# 第三方组件与素材说明

本前端、视频追踪、报告导出与 AI 助手包含以下第三方组件与素材，提交或发布时请保留相应署名与许可声明。

| 组件 / 素材 | 用途 | 许可 | 来源 |
| --- | --- | --- | --- |
| ONNX Runtime Web 1.19.2 | 浏览器端 ONNX 推理（`assets/ort/`） | MIT License | <https://github.com/microsoft/onnxruntime> |
| ONNX Runtime (Python) 1.32.0 | Agent `detect_damage` 工具的 ONNX 推理 | MIT License | <https://github.com/microsoft/onnxruntime> |
| OpenAI Python SDK | Agent 的 OpenAI 兼容客户端 | Apache-2.0 | <https://github.com/openai/openai-python> |
| Ollama | 本机大模型服务 | MIT License | <https://ollama.com/> |
| Qwen2.5-7B-Instruct | AI 助手默认本地对话模型 | 以模型卡许可为准 | <https://github.com/QwenLM/Qwen2.5> |
| Ultralytics YOLOv8 | 检测模型架构、训练与导出工具 | AGPL-3.0 | <https://github.com/ultralytics/ultralytics> |
| ByteTrack / BoT-SORT（Ultralytics 实现） | 视频多目标追踪 | AGPL-3.0 | <https://github.com/ultralytics/ultralytics> |
| lap | ByteTrack / BoT-SORT 的线性分配关联 | BSD-2-Clause | <https://github.com/gatagat/lap> |
| OpenCV | 服务端视频解码、逐帧绘制与标注视频编码 | Apache-2.0 | <https://opencv.org/> |
| ReportLab | PDF 检测报告生成 | BSD License | <https://www.reportlab.com/> |
| python-docx | Word 检测报告生成 | MIT License | <https://python-docx.readthedocs.io/> |
| openpyxl | Excel 检测报告生成 | MIT License | <https://openpyxl.readthedocs.io/> |
| 本项目训练的 YOLOv8n 权重 | 当前附带的路面病害检测模型（`assets/model/road-damage-yolov8n.onnx`） | AGPL-3.0（作为 Ultralytics 衍生权重） | 本项目 `RDD2022 China_MotorBike` 训练结果 |
| RDD2022（Road Damage Dataset） | `assets/samples/` 中的示例道路图像 | CC BY-SA 4.0 | <https://huggingface.co/datasets/dronefreak/RDD2022> |
| 示例巡检视频 `assets/samples/sample-video.webm` | 由本项目示例道路图像制作的 8 秒演示视频 | 图像素材 CC BY-SA 4.0 | 本项目由 RDD2022 示例图像生成 |
| RDD2022 论文 | 数据集引用 | 论文引用 | Arya et al., arXiv:2209.08538 |

## AI 模型许可提示

AI 助手的默认本地模型为 Qwen2.5-7B-Instruct，模型权重由 Ollama 单独管理，许可条款以模型卡为准；本项目不随仓库分发该模型权重。使用或再分发模型前请核对其许可。

## 模型许可提示

当前附带模型是在 Ultralytics YOLOv8n 基础上、使用本项目训练流程得到的权重，许可为 **AGPL-3.0**。如果本系统将被公开发布或用于商业场景，需要遵守 AGPL-3.0 的相应条款；更稳妥的做法是在正式提交前替换为自己训练并获得授权的模型权重。

## 数据集许可提示

示例道路图像来自 RDD2022，许可为 **CC BY-SA 4.0**。公开发布时请署名并以相同方式共享；毕业论文中引用时请注明数据集与论文来源。

## 个人学习 / 答辩使用

如仅在个人电脑上展示毕业设计，上述第三方素材用于学习、研究与演示目的；建议在论文与答辩材料中明确标注模型和数据集的来源。
