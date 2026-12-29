# Road Crack and Pothole Detection System

基于 Python 与 YOLOv8 的道路裂缝与坑洞检测系统。

把“数据接入 → 质检 → 划分 → 训练 → 评估 → 推理”这条链路做成可复现、可追溯、可扩展的工程。当前仓库同时包含：

- RDD2022 China_MotorBike 数据集准备与划分
- YOLOv8n 五类模型（D00 / D10 / D20 / D40 / Repair）训练与 ONNX 导出
- 浏览器端 ONNX 推理前端、检测历史与统计分析
- 可调用本地 Ollama 与工具链的轻量 AI 助手

![前端检测页面](docs/preview-frontend.png)

## 功能概览

- **训练管线**：数据扫描与划分、YOLOv8n 训练、模型导出、测试与依赖锁定
- **浏览器端推理**：前端通过 ONNX Runtime Web 加载本项目训练的 5 类模型，图片不上传服务器
- **检测结果**：检测框、类别、置信度、框选占比与相对位置，可导出标注图与 JSON
- **检测历史**：保存在浏览器本地，支持搜索、筛选、删除和 CSV 导出
- **数据分析**：类别分布、最近检测趋势、各类平均置信度与养护建议
- **AI 助手**：本地 Ollama 对话，可结合当前检测结果与历史统计，并调用检测、统计和养护规范工具
- **响应式界面**：桌面与移动端均可使用

## 检测类别

| 类别 | 含义 |
| --- | --- |
| D00 | 纵向裂缝 |
| D10 | 横向裂缝 |
| D20 | 龟裂 |
| D40 | 坑槽 |
| Repair | 路面修补 |

## 系统架构

```mermaid
flowchart LR
    A[道路图像] --> B[前端页面<br/>YOLOv8n · ONNX Runtime Web]
    B --> C[检测框 / 类别 / 置信度]
    B --> D[检测历史与统计分析]
    B --> E[AI 助手页面]
    E --> F[轻量 Agent<br/>Ollama · 工具链]
    C -.-> F
    D -.-> F
    F --> G[detect_damage / get_damage_stats / query_maintenance_spec]
    H[RDD2022 数据] --> I[数据准备]
    I --> J[YOLOv8n 训练]
    J --> K[ONNX 导出]
    K --> B
```

## 模型指标

前端使用本项目训练的 `YOLOv8n` 权重，输入尺寸为 `512 × 512`。在 RDD2022 China_MotorBike 验证集（208 张图像）上的评估结果：

| 指标 | 数值 |
| --- | ---: |
| Precision | 87.94% |
| Recall | 83.10% |
| mAP@50 | 88.07% |
| mAP@50-95 | 58.38% |

各类别指标：

| 类别 | mAP@50 | mAP@50-95 |
| --- | ---: | ---: |
| D00 | 83.29 | 55.54 |
| D10 | 81.30 | 48.79 |
| D20 | 87.55 | 54.01 |
| D40 | 94.06 | 48.41 |
| Repair | 94.14 | 85.14 |

前端功能与实现说明见 [前端 README](frontend/README.md)。

## 快速开始

### 启动前端

在 Windows 上双击根目录的 [start_frontend.bat](start_frontend.bat)，或在项目根目录执行：

```bash
uv run python frontend/serve.py
```

然后访问 <http://127.0.0.1:8000/>。前端模型已随仓库提供，首次打开需要加载约 12MB 的 ONNX 模型，等待顶部显示“模型就绪”即可。AI 助手另需要本机 Ollama 正在运行；未启动 Ollama 时，检测、历史和数据分析仍可正常使用。

### 训练与导出

项目要求 Python 3.13，依赖使用 [`pyproject.toml`](pyproject.toml) 与 [`uv.lock`](uv.lock) 管理：

```bash
uv sync
uv run rdd prepare
uv run python run_train.py
uv run python export_model.py
```

数据准备脚本默认读取 `data/raw/China_MotorBike` 下的原始图片与标签，并生成 `data/processed` 中的 train / val / test 划分。`run_train.py` 使用 `data/processed/dataset.yaml` 训练 50 个 epoch；`export_model.py` 将最佳权重导出为 ONNX。

> 重新训练后，请根据实际输出目录更新导出脚本中的权重路径，并把导出的 ONNX 覆盖到 `frontend/assets/model/road-damage-yolov8n.onnx`，同时同步前端的类别与指标配置。

## AI 助手（轻量 Agent）

![AI 助手页面](docs/preview-agent.png)

页面侧边栏的「AI 助手」通过本地 `frontend/serve.py` 提供的 `/api/agent/chat` 接口调用 `src/road_damage/agent/` 中的轻量 agent。agent 使用 OpenAI 兼容 API 连接本机 Ollama，并注册了三类工具：

- `detect_damage`：使用项目中的五类 ONNX 模型检测指定图片，图片路径可相对项目根目录
- `get_damage_stats`：读取 `output/detections.csv`（存在时）的历史检测统计
- `query_maintenance_spec`：检索 `src/road_damage/agent/maintenance_spec.json` 的养护规范

页面会自动把当前检测结果和浏览器历史统计作为上下文发送给 agent，也可以在输入框上方关闭“附带当前检测结果与历史统计”。回答下方会显示工具调用轨迹与耗时。

运行要求：

- 本机 Ollama 已启动，默认地址为 `http://127.0.0.1:11434/v1`
- 配置的模型已存在（默认 `modelscope.cn/Qwen/Qwen2.5-7B-Instruct-GGUF:latest`）
- 已执行 `uv sync`，包含 `openai`、`onnxruntime` 等 agent 依赖

可通过环境变量覆盖模型、地址和工具配置，具体见 [`src/road_damage/agent/config.py`](src/road_damage/agent/config.py)。也可以直接用命令行测试 agent：

```bash
uv run python -m road_damage.agent.cli "D40 坑槽应该如何处理？"
```

## 项目结构

```text
.
├─ src/road_damage/        # 数据准备、CLI、公共模块与轻量 agent
├─ tests/                  # 单元测试
├─ docs/                   # 架构决策、任务说明与页面预览
├─ frontend/               # 浏览器端检测前端与 AI 助手页面
├─ data/                   # 本地数据集（不入库）
├─ runs/                   # 训练与验证输出（不入库）
├─ run_train.py            # 训练入口
├─ export_model.py         # ONNX 导出脚本
├─ start_frontend.bat      # 前端启动脚本
├─ pyproject.toml
├─ uv.lock
└─ README.md
```

前端内部结构、检测参数说明与页面功能见 [frontend/README.md](frontend/README.md) 和 [frontend/THIRD_PARTY_NOTICES.md](frontend/THIRD_PARTY_NOTICES.md)。

## 数据与训练产物说明

`.venv/`、`data/`、`runs/`、`.idea/` 与各类缓存目录已通过项目 `.gitignore` 排除：

- `data/` 可通过数据准备流程从原始数据集重新生成
- `runs/` 包含训练日志、验证指标与权重，体积较大，保留在本地
- 前端只需要仓库内已提供的 ONNX 模型即可运行，不依赖 `runs/`

## 许可与致谢

- 检测框架：[Ultralytics YOLOv8](https://github.com/ultralytics/ultralytics)（AGPL-3.0）
- 数据集：[RDD2022](https://huggingface.co/datasets/dronefreak/RDD2022)（CC BY-SA 4.0）
- 浏览器推理运行时：[ONNX Runtime Web](https://onnxruntime.ai/)（MIT）
- 轻量 Agent 客户端：[OpenAI Python SDK](https://github.com/openai/openai-python)（Apache-2.0）
- 本地模型服务：[Ollama](https://ollama.com/)（MIT）；默认模型 Qwen2.5-7B-Instruct（以模型卡许可为准）
- RDD2022 论文：Arya et al., *RDD2022: A multi-national image dataset for automatic Road Damage Detection*, arXiv:2209.08538
