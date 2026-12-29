from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any


@dataclass
class ToolSpec:
    name: str
    description: str
    parameters: dict[str, Any]
    func: Callable[..., Any]

@dataclass
class AgentResult:
    answer: str
    steps: int
    tool_trace: list[dict[str, Any]] = field(default_factory=list)
