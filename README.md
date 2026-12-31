# Road Crack and Pothole Detection System

基于 Python、YOLOv8 与 ONNX Runtime 的道路裂缝与坑洞检测系统。

把“数据接入 → 质检 → 划分 → 训练 → 评估 → 推理 → 交付”这条链路做成可复现、可追溯、可扩展的工程。当前仓库同时包含：

- RDD2022 China_MotorBike 数据集准备与划分
- YOLOv8n 五类模型（D00 / D10 / D20 / D40 / Repair）训练与 ONNX 导出
- 单张 / 批量 / 视频追踪三种检测形态
- PDF / Word / Excel / Markdown 检测报告与自动编号归档
- 本地 Ollama 轻量 AI 养护助手

![单张检测页面](docs/preview-frontend.png)

## 功能概览

- **单张检测**：浏览器本地 ONNX 推理，支持检测框、置信度、框选占比与相对位置明细
- **批量检测**：一次选择多张图片或整个文件夹（最多 40 张），逐张推理并汇总类别、风险与置信度
- **视频追踪**：上传巡检视频或使用摄像头录制，服务端逐帧检测，使用原生 ByteTrack / BoT-SORT 分配 Track ID
- **独立病害统计**：统计独立病害数量、出现时间、持续时长、命中帧数、运动轨迹
- **标注视频导出**：输出带检测框、Track ID 与运动轨迹的 WebM 视频
- **报告中心**：自动编号归档，支持 PDF、Word、Excel、Markdown 四种报告，可重新下载或删除
- **AI 助手**：结合当前检测结果、历史统计与其他模式上下文，调用检测、统计、养护规范工具
- **浅色公路巡检界面**：暖白纸面、深青主色与安全琥珀点缀，适配桌面与移动端

## 三种检测模式

| 模式 | 输入 | 推理位置 | 主要输出 |
| --- | --- | --- | --- |
| 单张检测 | 1 张 JPG / PNG / WEBP（≤ 20 MB） | 浏览器 WASM | 检测框、明细表、标注图、JSON、单张报告 |
| 批量检测 | 多张图片或整个文件夹（≤ 40 张） | 浏览器 WASM | 汇总表、类别分布、CSV、标注图 ZIP、批量报告 |
| 视频追踪 | MP4 / WebM / MOV 等（≤ 300 MB），或摄像头录制片段（≤ 30 秒） | 本机 Python 服务 | 标注视频、关键帧、轨迹统计、轨迹图、JSON、视频报告 |

批量模式一次最多处理 40 张图像，单张图像限制 20 MB；视频文件上限 300 MB。浏览器会逐张顺序推理，页面会显示实时进度。

## 检测类别

| 类别 | 含义 |
| --- | --- |
| D00 | 纵向裂缝 |
| D10 | 横向裂缝 |
| D20 | 龟裂 |
| D40 | 坑槽 |
| Repair | 路面修补 |

`Repair` 表示已修补区域，不计入“病害风险”数量；养护建议会提示核对修补范围与边缘密实度。

## 系统架构

```mermaid
flowchart LR
    A[道路图像 / 批量图像] --> B[浏览器前端<br/>YOLOv8n · ONNX Runtime Web]
    B --> C[检测框 / 明细 / 历史]
    B --> D[批量汇总 / ZIP / CSV]
    V[巡检视频 / 摄像头录制] --> S[本地视频服务<br/>Ultralytics ByteTrack / BoT-SORT]
    S --> T[标注视频 / 轨道 / 轨迹 / 关键帧]
    C --> R[报告服务<br/>PDF / Word / Excel / Markdown]
    D --> R
    T --> R
    R --> H[报告中心<br/>自动编号 · 本机归档]
    C -. 上下文 .-> AI[轻量 AI 助手<br/>Ollama + 工具链]
    D -. 上下文 .-> AI
    T -. 上下文 .-> AI
    E[RDD2022 数据] --> F[数据准备]
    F --> G[YOLOv8n 训练]
    G --> H2[ONNX 导出]
    H2 --> B
    H2 --> S
```

## 视频检测与追踪

视频追踪由 `src/road_damage/video_tracking/` 提供，使用 Ultralytics 原生追踪器：

- **算法**：ByteTrack（默认）或 BoT-SORT，可在页面切换
- **模型**：项目训练的五类 YOLOv8n ONNX 权重（`frontend/assets/model/road-damage-yolov8n.onnx`）
- **流程**：逐帧推理 → 双阶段关联 → Track ID 分配 → 轨迹聚合 → 标注视频导出
- **界面**：上传本地视频，或开启摄像头录制后自动上传分析；页面显示实时进度、标注视频、关键帧、轨迹总览与轨迹表
- **统计口径**：
  - 独立病害数：命中帧数 ≥ 2 且类别不是 `Repair` 的轨迹数量
  - Track ID 总数：包含所有稳定分配的轨迹
  - 出现时间：轨迹第一次被命中的时间；持续时长 = 最后命中时间 − 首次命中时间
  - 运动轨迹：检测框中心点按时间归一化后的坐标序列；轨迹表提供迷你轨迹图，详情页提供轨迹总览 SVG 与 PNG
- **导出**：标注视频（WebM）、关键帧、轨迹图、JSON、视频报告
- **示例**：`frontend/assets/samples/sample-video.webm` 为仓库内置的 8 秒演示视频，可直接点击“使用示例视频”体验

> 摄像头访问需要浏览器允许权限；通过 `http://127.0.0.1` 本地服务访问即可满足安全上下文。录制片段会上传到本机服务处理，不会离开本机。

## 检测报告

报告服务位于 `src/road_damage/reporting/`，生成与归档在报告中心完成。

- **格式**：PDF、Word（.docx）、Excel（.xlsx）、Markdown（.md）
- **自动编号**：`RD-YYYYMMDD-NNNN`，例如 `RD-20261231-0003`
- **保存位置**：`reports/<报告编号>/`
- **报告内容**：报告编号、生成时间、检测对象、模型版本、检测参数、检出数量、类别统计、检测明细、标注图（单张含原图与标注图对照）、养护建议、风险说明、模型指标与验证集信息
- **视频报告额外包含**：关键帧、轨迹统计表、独立病害与风险摘要，并保留标注视频附件
- **批量报告**：图像汇总表 + 每张图像的标注图 + 全量检测明细 + Excel 数据表与内嵌缩略图
- **历史管理**：报告中心列出所有报告，可按格式重新下载、删除；报告编号与内容保存在本机

报告中心页面预览：

![报告中心](docs/preview-reports.png)

报告由服务端生成，依赖已在 `pyproject.toml` 中声明：`reportlab`、`python-docx`、`openpyxl`。

## 模型指标

前端与服务端视频追踪均使用本项目训练的 `YOLOv8n` 权重，输入尺寸为 `512 × 512`。在 RDD2022 China_MotorBike 验证集（208 张图像）上的评估结果：

| 指标 | 数值 |
| --- | ---: |
| Precision | 88.00% |
| Recall | 83.09% |
| mAP@50 | 88.07% |
| mAP@50-95 | 58.38% |

各类别指标：

| 类别 | mAP@50 | mAP@50-95 |
| --- | ---: | ---: |
| D00 | 83.28 | 55.54 |
| D10 | 81.29 | 48.78 |
| D20 | 87.57 | 54.03 |
| D40 | 94.06 | 48.41 |
| Repair | 94.14 | 85.14 |

## 快速开始

### 环境与依赖

项目要求 Python 3.13，依赖使用 [`pyproject.toml`](pyproject.toml) 与 [`uv.lock`](uv.lock) 管理：

```bash
uv sync
```

除训练与推理依赖外，当前还包含视频追踪（`lap`、`opencv-python`、`ultralytics`、`onnxruntime`）、报告生成（`reportlab`、`python-docx`、`openpyxl`）和 AI 助手（`openai`）所需依赖。

### 启动前端与本地服务

在 Windows 上双击根目录的 [start_frontend.bat](start_frontend.bat)，或在项目根目录执行：

```bash
uv run python frontend/serve.py
```

然后访问 <http://127.0.0.1:8000/>。也可以指定端口：

```bash
uv run python frontend/serve.py --port 8010 --no-browser
```

单张与批量检测、历史和数据分析只需要浏览器；视频追踪、报告生成和 AI 助手依赖本机 Python 服务，因此请使用 `start_frontend.bat` 或 `frontend/serve.py` 启动，不要用普通静态文件服务器。

### 训练与导出

```bash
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

页面会自动把当前单张检测结果、浏览器历史统计，以及最近的批量/视频检测摘要作为上下文发送给 agent。回答下方会显示工具调用轨迹与耗时。

运行要求：

- 本机 Ollama 已启动，默认地址为 `http://127.0.0.1:11434/v1`
- 配置的模型已存在（默认 `modelscope.cn/Qwen/Qwen2.5-7B-Instruct-GGUF:latest`）
- 已执行 `uv sync`

可通过环境变量覆盖模型、地址和工具配置，具体见 [`src/road_damage/agent/config.py`](src/road_damage/agent/config.py)。也可以直接用命令行测试 agent：

```bash
uv run python -m road_damage.agent.cli "D40 坑槽应该如何处理？"
```

## 项目结构

```text
.
├─ src/road_damage/
│  ├─ agent/               # 轻量 AI 助手、工具与养护规范
│  ├─ reporting/           # PDF / Word / Excel / Markdown 报告生成与归档
│  ├─ video_tracking/      # ByteTrack / BoT-SORT 视频追踪任务
│  ├─ data/                # 数据准备与划分
│  ├─ common/              # 工程公共模块
│  └─ cli.py
├─ frontend/
│  ├─ index.html
│  ├─ serve.py             # 静态服务 + agent / 视频 / 报告 API
│  ├─ css/                 # 浅色主题、组件与特性样式
│  ├─ js/                  # 推理、页面交互、批量/视频/报告逻辑
│  └─ assets/              # ONNX 模型、ORT WASM、示例图像与示例视频
├─ tests/
├─ docs/                   # 架构决策、任务说明与页面预览图
├─ reports/                # 本机报告与视频任务输出（不入库）
├─ data/                   # 本地数据集（不入库）
├─ runs/                   # 训练与验证输出（不入库）
├─ run_train.py
├─ export_model.py
├─ start_frontend.bat
├─ pyproject.toml
├─ uv.lock
└─ README.md
```

前端内部结构、检测参数说明与页面功能见 [frontend/README.md](frontend/README.md) 和 [frontend/THIRD_PARTY_NOTICES.md](frontend/THIRD_PARTY_NOTICES.md)。

## 本地接口

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/health` | 报告与视频功能依赖检查 |
| GET | `/api/agent/health` | Ollama 与模型状态 |
| POST | `/api/agent/chat` | 调用轻量 agent |
| GET | `/api/reports` | 报告列表 |
| POST | `/api/reports` | 生成并归档报告（单张/批量/视频） |
| GET | `/api/reports/{id}` | 报告详情 |
| GET | `/api/reports/{id}/download?format=pdf\|docx\|xlsx\|md` | 下载报告 |
| GET | `/api/reports/{id}/thumb` | 报告缩略图 |
| GET | `/api/reports/{id}/video` | 视频报告附带的标注视频 |
| DELETE | `/api/reports/{id}` | 删除报告 |
| POST | `/api/video/jobs` | 创建视频追踪任务（请求体为视频二进制） |
| GET | `/api/video/jobs/{id}` | 查询任务进度与结果 |
| GET | `/api/video/jobs/{id}/video` | 标注视频（支持 Range） |
| GET | `/api/video/jobs/{id}/trajectory.png` | 轨迹总览图 |
| GET | `/api/video/jobs/{id}/frames/key-XX.jpg` | 关键帧 |

接口仅监听 `127.0.0.1`，供本机前端使用。

## 数据与训练产物说明

`.venv/`、`data/`、`runs/`、`reports/`、`output/`、`.idea/` 与各类缓存目录已通过项目 `.gitignore` 排除：

- `data/` 可通过数据准备流程从原始数据集重新生成
- `runs/` 包含训练日志、验证指标与权重，体积较大，保留在本地
- `reports/` 包含自动编号的检测报告、导出文件与视频任务缓存，属于本机交付物
- 前端只需要仓库内已提供的 ONNX 模型即可运行，不依赖 `runs/`

## 说明与限制

- 页面中的“风险等级”和“养护建议”是启发式参考，不是道路养护规范中的正式评定结论
- 视频追踪基于画面坐标关联，快速运动、遮挡、镜头切换可能导致 Track ID 分段；独立病害统计口径已明确为命中 ≥ 2 帧且非 Repair 的轨迹
- 浏览器端单张/批量推理使用 ONNX Runtime Web WASM 单线程；视频追踪使用本机 Python 服务中的 Ultralytics + ONNX Runtime，处理速度受 CPU 与视频长度影响
- 标注视频以 WebM（VP9）为主，按浏览器兼容性回退为 MP4；建议使用最新版 Edge / Chrome
- 报告中的图像与文字内容仅在本机生成与保存，不上传云端

## 许可与致谢

- 检测框架：[Ultralytics YOLOv8](https://github.com/ultralytics/ultralytics)（AGPL-3.0）
- 数据集：[RDD2022](https://huggingface.co/datasets/dronefreak/RDD2022)（CC BY-SA 4.0）
- 浏览器推理运行时：[ONNX Runtime Web](https://onnxruntime.ai/)（MIT）
- 视频追踪：Ultralytics ByteTrack / BoT-SORT，关联使用 [lap](https://github.com/gatagat/lap)；视频读写使用 OpenCV
- 报告生成：[ReportLab](https://www.reportlab.com/)、[python-docx](https://python-docx.readthedocs.io/)、[openpyxl](https://openpyxl.readthedocs.io/)
- 轻量 Agent 客户端：[OpenAI Python SDK](https://github.com/openai/openai-python)（Apache-2.0）
- 本地模型服务：[Ollama](https://ollama.com/)（MIT）；默认模型 Qwen2.5-7B-Instruct（以模型卡许可为准）
- RDD2022 论文：Arya et al., *RDD2022: A multi-national image dataset for automatic Road Damage Detection*, arXiv:2209.08538

如果用于公开发布或商业场景，请遵循 AGPL-3.0 与 CC BY-SA 4.0 的共享相同方式要求；论文中引用时请注明来源。
