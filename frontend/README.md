# 路眸 RoadEye · 道路病害智能检测前端

这是“道路裂缝与坑洞检测系统”的前端页面，也是本仓库的一部分。上传道路图像后，页面会在浏览器本地调用本项目训练的 YOLOv8n（ONNX）模型，识别以下 5 类目标：

- **D00** 纵向裂缝
- **D10** 横向裂缝
- **D20** 龟裂
- **D40** 坑槽
- **Repair** 路面修补

页面展示检测框、置信度、检测明细、历史记录与统计分析。检测推理在浏览器内完成，图片不会上传到服务器；新增的「AI 助手」页面会通过本机服务把检测文本上下文发送给本地 Ollama agent，不调用外部模型服务。

## 启动

在项目根目录双击 `start_frontend.bat`，或执行：

```bash
uv run python frontend/serve.py
```

脚本会自动打开 `http://127.0.0.1:8000/`。如果 8000 被占用，会自动尝试 8001、8002 等端口。

如果只使用检测、历史和数据分析页面，也可以用 `python -m http.server 8000 --directory frontend` 提供静态文件；但 AI 助手依赖 `serve.py` 提供的 `/api/agent/*` 接口，因此要使用 AI 助手请用上面的启动方式。

> 请通过 http 服务访问页面，不要直接双击 `frontend/index.html`。浏览器在 `file://` 下会限制 ONNX / WASM 资源的加载。

## 功能

- **检测中心**：拖拽或选择 JPG / PNG / WEBP 图片，模型加载完成后自动检测；支持调整置信度阈值与 NMS IoU 阈值。
- **检测结果**：原图与检测框叠加展示，可隐藏标注、下载带标注的图片、导出 JSON。
- **检测明细**：按置信度列出病害类型、代码、置信度、框选占比与相对位置；点击明细行或检测框可以互相定位。
- **检测历史**：记录保存在浏览器 `localStorage` 中，支持搜索、按类别或风险筛选、查看、删除、清空与导出 CSV。
- **数据分析**：目标类型分布环形图、最近检测趋势、类别平均置信度与养护建议。
- **AI 助手**：本地 Ollama 对话页面，自动附带当前检测结果与历史统计；支持快捷问题、工具调用轨迹、服务健康检查。
- **模型信息**：模型指标、推理流程、类别性能与来源说明。
- **响应式布局**：桌面端固定侧边栏，窄屏自动切换为抽屉导航。

## 技术栈

- 原生 HTML / CSS / JavaScript，无构建步骤
- [ONNX Runtime Web](https://onnxruntime.ai/) 1.19.2（WASM 后端，单线程）
- 本项目训练的 YOLOv8n ONNX 模型，输入 `512 × 512`，5 类目标检测
- AI 助手：本机 [Ollama](https://ollama.com/) + OpenAI 兼容接口 + `src/road_damage/agent/` 轻量工具链

## 文件结构

```text
frontend/
├─ index.html
├─ serve.py            # 静态服务 + Agent API
├─ README.md
├─ THIRD_PARTY_NOTICES.md
├─ css/
│  └─ style.css
├─ js/
│  ├─ data.js          # 类别、模型指标、示例记录
│  ├─ detector.js      # 浏览器端 ONNX 推理与 NMS
│  └─ app.js           # 页面交互、历史与分析
└─ assets/
   ├─ model/
   │  └─ road-damage-yolov8n.onnx
   ├─ ort/             # onnxruntime-web 运行时文件
   ├─ samples/         # RDD2022 示例图像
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

### 重新训练 / 替换模型

重新训练后，可执行：

```bash
yolo export model=best.pt format=onnx imgsz=512 opset=12
```

然后用导出的文件覆盖 `frontend/assets/model/road-damage-yolov8n.onnx`，并同步更新 `frontend/js/data.js` 中的类别名称、颜色、模型指标与示例记录。如果输入尺寸或类别数量发生变化，还需要同步修改 `frontend/js/detector.js` 中的 `INPUT_SIZE`。

## AI 助手（轻量 Agent）

- 页面入口：侧边栏「AI 助手」。
- 前端通过 `/api/agent/chat` 调用 `src/road_damage/agent/` 中的 agent；`/api/agent/health` 用于显示 Ollama 与模型状态。
- 请求默认附带当前检测结果（图像名称、类别统计、检测明细、风险与阈值）和浏览器历史统计；可在输入框上方关闭。
- agent 可用工具：`detect_damage`、`get_damage_stats`、`query_maintenance_spec`；回答下方会显示工具调用轨迹和耗时。
- `detect_damage` 使用本项目五类 ONNX 模型；图片路径可相对项目根目录输入。
- 养护规范来自 `src/road_damage/agent/maintenance_spec.json`。

运行前提：

- 本机 Ollama 已启动，默认地址 `http://127.0.0.1:11434/v1`。
- 默认模型 `modelscope.cn/Qwen/Qwen2.5-7B-Instruct-GGUF:latest` 已存在。
- 已执行 `uv sync`，安装 `openai`、`onnxruntime` 等依赖。

可通过 `AGENT_MODEL`、`AGENT_BASE_URL`、`AGENT_API_KEY`、`AGENT_YOLO_WEIGHTS`、`AGENT_STATS_CSV` 等环境变量覆盖 agent 配置，完整字段见 `src/road_damage/agent/config.py`。未启动 Ollama 时，检测和历史页面仍可使用，AI 助手会显示“AI 不可用”。

## 页面中的启发式说明

- 页面中的“风险等级”和“养护建议”是根据目标类型与检出数量计算的演示性参考，不是道路养护规范中的正式评定结论。
- `Repair` 是路面修补目标，不计入病害风险数量；其他目标的优先级会高于它。
- 若阈值调低，可能检出更多低置信度目标，建议结合现场复核判断。
- “示例”记录来自 RDD2022 测试集，通过本项目模型在 0.25 置信度 / 0.45 IoU 下推理得到。

## 来源与许可

- 模型结构与训练工具：Ultralytics YOLOv8，许可为 AGPL-3.0。
- 数据集：RDD2022（Road Damage Dataset），图像许可为 CC BY-SA 4.0。
- 模型权重：由本项目在 RDD2022 China_MotorBike 数据集上训练得到。
- 推理运行时：ONNX Runtime Web 1.19.2，MIT License。
- AI 助手客户端：OpenAI Python SDK，Apache-2.0 License；本地模型服务：Ollama（MIT），默认模型 Qwen2.5-7B-Instruct（以模型卡许可为准）。
- RDD2022 论文：Arya et al., *RDD2022: A multi-national image dataset for automatic Road Damage Detection*, arXiv:2209.08538。

第三方组件与素材的完整说明见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。

如果用于公开发布或商业场景，请遵循 AGPL-3.0 与 CC BY-SA 4.0 的要求；论文中引用时请注明来源。
