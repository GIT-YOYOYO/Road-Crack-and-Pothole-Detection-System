import os
from dataclasses import dataclass
from pathlib import Path

# The agent uses the project's ONNX Runtime environment; avoid Ultralytics'
# automatic runtime package installation attempts.
os.environ.setdefault("YOLO_AUTOINSTALL", "false")

PROJECT_ROOT = Path(__file__).resolve().parents[3]


@dataclass
class AgentConfig:
    # 修改了模型名称，对应你 Ollama 中的模型
    model: str = os.getenv("AGENT_MODEL", "modelscope.cn/Qwen/Qwen2.5-7B-Instruct-GGUF:latest")

    # 修改了端口，Ollama 默认使用 11434 端口，并加上 /v1 兼容 OpenAI 格式
    base_url: str = os.getenv("AGENT_BASE_URL", "http://127.0.0.1:11434/v1")

    # Ollama 本地运行不需要真实的 Key，保持 "EMPTY" 即可
    api_key: str = os.getenv("AGENT_API_KEY", "EMPTY")

    max_steps: int = int(os.getenv("AGENT_MAX_STEPS", "5"))
    temperature: float = float(os.getenv("AGENT_TEMPERATURE", "0.2"))
    tool_timeout: float = float(os.getenv("AGENT_TOOL_TIMEOUT", "30"))
    yolo_weights: str = os.getenv(
        "AGENT_YOLO_WEIGHTS",
        str(PROJECT_ROOT / "frontend" / "assets" / "model" / "road-damage-yolov8n.onnx"),
    )
    stats_csv: str = os.getenv(
        "AGENT_STATS_CSV",
        str(PROJECT_ROOT / "output" / "detections.csv"),
    )
