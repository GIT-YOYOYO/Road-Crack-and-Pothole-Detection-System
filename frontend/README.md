# 路眸 RoadEye · 道路病害智能检测前端

这是“道路裂缝与坑洞检测系统”的前端页面，也是本仓库的一部分。前端支持 **单张检测、批量检测、视频追踪** 三种形态，页面会在浏览器本地调用本项目训练的 YOLOv8n（ONNX）模型，识别以下 5 类目标：

- **D00** 纵向裂缝
- **D10** 横向裂缝
- **D20** 龟裂
- **D40** 坑槽
- **Repair** 路面修补

单张与批量图像推理在浏览器内完成；视频追踪、报告生成与 AI 助手由本机 `serve.py` 服务提供。所有数据都只在本机处理。

![单张检测页面](../docs/preview-frontend.png)

## 三种检测模式

| 模式 | 输入 | 输出 |
| --- | --- | --- |
| 单张检测 | 拖拽/选择 1 张图片，或点击示例图像 | 检测框、明细表、标注图下载、JSON、单张报告 |
| 批量检测 | 多张图片或选择整个文件夹（≤ 40 张） | 类别分布、风险统计、汇总表、CSV、标注图 ZIP、批量报告 |
| 视频追踪 | 上传视频（≤ 300 MB）或摄像头录制（≤ 30 秒） | 标注视频、关键帧、独立病害/轨迹统计、轨迹总览、JSON、视频报告 |

### 单张检测

- 支持 JPG / PNG / WEBP，单张最大 20 MB
- 模型加载完成后自动检测，也可手动点击“开始检测”
- 可调整置信度阈值与 NMS IoU 阈值
- 检测结果支持隐藏标注、下载带框图片、导出 JSON、生成报告
- 检测记录保存在浏览器 `localStorage` 中

![批量检测页面](../docs/preview-batch.png)

### 批量检测

- 一次选择多张图片，或点击“选择文件夹”后递归读取其中的图像
- 批量推理在浏览器内逐张顺序执行，页面展示当前进度与每张图像状态
- 汇总卡片展示：完成图像数、检出目标数、含病害图像、平均置信度
- 类别分布柱状图与高/中/低风险数量
- 汇总表包含缩略图、检出数量、主要类别、平均置信度、风险和标注预览
- 可导出 CSV 汇总表、打包下载全部标注图（ZIP），或生成批量报告（PDF / Word / Excel / Markdown）

### 视频追踪

![视频追踪页面](../docs/preview-video.png)

- 支持上传 MP4 / WebM / MOV / M4V / AVI / MKV，或使用摄像头实时录制
- 视频分析由本机 Python 服务完成，使用 Ultralytics 原生 **ByteTrack**（默认）或 **BoT-SORT**
- 逐帧检测并给病害分配 Track ID；页面展示标注视频、关键帧与轨迹总览
- 独立病害数：命中帧数 ≥ 2 且类别不是 `Repair` 的轨迹数量
- 轨迹表展示：Track ID、类别、出现时间、持续时长、命中帧、平均置信度、迷你轨迹图
- 支持下载标注视频、导出追踪 JSON、生成视频报告
- 摄像头录制：开启摄像头 → 开始录制 → 停止并分析；最长 30 秒，录制完成后自动上传到本机服务分析

## 检测报告

- 单张检测、批量检测、视频追踪都可生成检测报告
- 支持导出 **PDF / Word / Excel / Markdown** 四种格式
- 报告自动编号：`RD-YYYYMMDD-NNNN`
- 报告编号、生成时间、模型版本、检测参数、检出数量、类别统计、检测明细、图像、养护建议、风险说明均会写入报告
- 单张报告包含原始图像与检测标注对照；批量报告包含图像汇总、标注图与检测明细；视频报告包含关键帧、轨迹统计与标注视频附件
- 报告保存在项目根目录 `reports/<报告编号>/`，可在「报告中心」重新下载或删除

报告中心：

![报告中心](../docs/preview-reports.png)

## 启动

### 推荐方式

在项目根目录双击 `start_frontend.bat`，或执行：

```bash
uv run python frontend/serve.py
```

脚本会自动打开 `http://127.0.0.1:8000/`。如果 8000 被占用，会自动尝试 8001、8002 等端口。

首次运行前请先安装依赖：

```bash
uv sync
```

也可以手动指定端口：

```bash
uv run python frontend/serve.py --port 8010 --no-browser
```

> 请通过 `serve.py` 启动页面。单张/批量检测也可以使用普通静态文件服务器，但视频追踪、报告生成和 AI 助手依赖 `serve.py` 提供的本地接口，普通静态服务器无法提供这些能力。

## 技术栈

- 原生 HTML / CSS / JavaScript，无构建步骤
- [ONNX Runtime Web](https://onnxruntime.ai/) 1.19.2（WASM 后端，单线程）
- 本项目训练的 YOLOv8n ONNX 模型，输入 `512 × 512`，5 类目标检测
- 视频追踪：Ultralytics + ONNX Runtime（本机 Python 服务）、ByteTrack / BoT-SORT、OpenCV
- 报告生成：ReportLab（PDF）、python-docx（Word）、openpyxl（Excel）、Markdown
- AI 助手：本机 [Ollama](https://ollama.com/) + OpenAI 兼容接口 + `src/road_damage/agent/` 轻量工具链
- 主题：暖白纸面 + 深青主色 + 安全琥珀点缀的浅色公路巡检界面

## 文件结构

```text
frontend/
├─ index.html
├─ serve.py                # 静态服务 + agent / 视频 / 报告 API
├─ README.md
├─ THIRD_PARTY_NOTICES.md
├─ css/
│  ├─ style.css            # 基础布局与原有组件
│  ├─ light-theme.css      # 浅色公路巡检主题覆盖
│  └─ features.css         # 批量 / 视频 / 报告组件
├─ js/
│  ├─ data.js              # 类别、模型指标、示例记录
│  ├─ detector.js          # 浏览器端 ONNX 推理与 NMS
│  ├─ app.js               # 单张检测、历史、分析、AI 助手
│  └─ features.js          # 批量、视频、报告中心与报告对话框
└─ assets/
   ├─ model/
   │  └─ road-damage-yolov8n.onnx
   ├─ ort/                 # onnxruntime-web 运行时文件
   ├─ samples/             # RDD2022 示例图像与示例巡检视频
   └─ favicon.svg
```

## 模型说明

- 当前前端使用的是本项目训练得到的 5 类 YOLOv8n 权重，训练数据为 `RDD2022 China_MotorBike`。
- 模型在验证集（208 张图像、输入 `512 × 512`）上的整体指标为：Precision 87.94%、Recall 83.10%、mAP@50 88.07%、mAP@50-95 58.38%。
- 各类别指标：

  | 类别 | mAP@50 | mAP@50-95 |
  | --- | ---: | ---: |
  | D00 | 83.29 | 55.54 |
  | D10 | 81.30 | 48.79 |
  | D20 | 87.55 | 54.01 |
  | D40 | 94.06 | 48.41 |
  | Repair | 94.14 | 85.14 |

- 浏览器推理输入固定为 `512 × 512`。推理输出由 `detector.js` 按 YOLOv8 检测头格式解析，类别数量来自 `data.js` 中的 `CLASSES`。
- 视频追踪同样加载该 ONNX 权重，由 `src/road_damage/video_tracking/service.py` 在服务端完成逐帧推理和追踪。

### 重新训练 / 替换模型

重新训练后，可执行：

```bash
yolo export model=best.pt format=onnx imgsz=512 opset=12
```

然后用导出的文件覆盖 `frontend/assets/model/road-damage-yolov8n.onnx`，并同步更新 `frontend/js/data.js` 中的类别名称、颜色、模型指标与示例记录。如果输入尺寸或类别数量发生变化，还需要同步修改 `frontend/js/detector.js` 中的 `INPUT_SIZE`。

## 视频追踪实现说明

- 后端接口：`POST /api/video/jobs` 接收视频二进制，返回任务 ID；`GET /api/video/jobs/{id}` 轮询状态与结果。
- 追踪器配置：`bytetrack.yaml` / `botsort.yaml`（Ultralytics 原生）。
- 输出视频：优先 WebM（VP9），不可用时回退 MP4（mp4v）；WebM 在 Edge / Chrome 中可直接播放。
- 结果字段：`summary`（独立病害、轨迹总数、类别计数、平均置信度、风险）、`tracks`（Track ID、类别、首次出现、持续时长、命中帧、轨迹点）、`detections`（逐帧检测明细）、`keyframes`、`trajectory`、`video`。
- 保存位置：任务缓存位于 `reports/.video_jobs/<任务ID>/`，生成视频报告后标注视频会复制到 `reports/<报告编号>/`。

## 本地接口（前端使用）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/health` | 报告与视频功能依赖检查 |
| GET | `/api/agent/health` | Ollama 与模型状态 |
| POST | `/api/agent/chat` | 调用轻量 agent |
| GET | `/api/reports` | 报告列表 |
| POST | `/api/reports` | 生成并归档报告 |
| GET | `/api/reports/{id}/download?format=pdf\|docx\|xlsx\|md` | 下载报告 |
| GET | `/api/reports/{id}/thumb` | 报告缩略图 |
| GET | `/api/reports/{id}/video` | 视频报告附带视频 |
| DELETE | `/api/reports/{id}` | 删除报告 |
| POST | `/api/video/jobs` | 创建视频追踪任务 |
| GET | `/api/video/jobs/{id}` | 查询视频任务 |
| GET | `/api/video/jobs/{id}/video` | 标注视频（支持 Range） |
| GET | `/api/video/jobs/{id}/trajectory.png` | 轨迹总览图 |
| GET | `/api/video/jobs/{id}/frames/key-XX.jpg` | 关键帧 |

## AI 助手（轻量 Agent）

![AI 助手页面](../docs/preview-agent.png)

- 页面入口：侧边栏「AI 助手」。
- 前端通过 `/api/agent/chat` 调用 `src/road_damage/agent/` 中的 agent；`/api/agent/health` 用于显示 Ollama 与模型状态。
- 请求默认附带当前检测结果（图像名称、类别统计、检测明细、风险与阈值）、浏览器历史统计，以及最近的批量/视频检测摘要；可在输入框上方关闭附带上下文。
- agent 可用工具：`detect_damage`、`get_damage_stats`、`query_maintenance_spec`；回答下方会显示工具调用轨迹和耗时。
- 养护规范来自 `src/road_damage/agent/maintenance_spec.json`。

运行前提：

- 本机 Ollama 已启动，默认地址 `http://127.0.0.1:11434/v1`。
- 默认模型 `modelscope.cn/Qwen/Qwen2.5-7B-Instruct-GGUF:latest` 已存在。
- 已执行 `uv sync`，安装 `openai`、`onnxruntime` 等依赖。

可通过 `AGENT_MODEL`、`AGENT_BASE_URL`、`AGENT_API_KEY`、`AGENT_YOLO_WEIGHTS`、`AGENT_STATS_CSV` 等环境变量覆盖 agent 配置，完整字段见 `src/road_damage/agent/config.py`。未启动 Ollama 时，检测、批量、视频与报告功能仍可正常使用，AI 助手会显示“AI 不可用”。

## 页面中的启发式说明

- 页面中的“风险等级”和“养护建议”是根据目标类型与检出数量计算的演示性参考，不是道路养护规范中的正式评定结论。
- `Repair` 是路面修补目标，不计入病害风险数量；其他目标的优先级会高于它。
- 若阈值调低，可能检出更多低置信度目标，建议结合现场复核判断。
- “示例”记录来自 RDD2022 测试集，通过本项目模型在 0.25 置信度 / 0.45 IoU 下推理得到。
- 视频独立病害数按“命中帧数 ≥ 2 且非 Repair 的轨迹”统计；快速运动、遮挡或镜头切换可能导致 Track ID 分段。

## 来源与许可

- 模型结构与训练工具：Ultralytics YOLOv8，许可为 AGPL-3.0。
- 数据集：RDD2022（Road Damage Dataset），图像许可为 CC BY-SA 4.0。
- 模型权重：由本项目在 RDD2022 China_MotorBike 数据集上训练得到。
- 推理运行时：ONNX Runtime Web 1.19.2，MIT License。
- 视频追踪：Ultralytics ByteTrack / BoT-SORT；关联使用 `lap`；OpenCV 负责视频读写。
- 报告生成：ReportLab、python-docx、openpyxl。
- AI 助手客户端：OpenAI Python SDK，Apache-2.0 License；本地模型服务：Ollama（MIT），默认模型 Qwen2.5-7B-Instruct（以模型卡许可为准）。
- RDD2022 论文：Arya et al., *RDD2022: A multi-national image dataset for automatic Road Damage Detection*, arXiv:2209.08538。

第三方组件与素材的完整说明见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。

如果用于公开发布或商业场景，请遵循 AGPL-3.0 与 CC BY-SA 4.0 的要求；论文中引用时请注明来源。
