import json
from typing import Any

from .config import AgentConfig
from .llm_client import LLMClient
from .prompt import build_messages
from .schemas import AgentResult
from .tools import build_tool_registry


def _to_openai_tools(registry):
    return [
        {
            "type": "function",
            "function": {
                "name": spec.name,
                "description": spec.description,
                "parameters": spec.parameters,
            },
        }
        for spec in registry.values()
    ]


def run_agent(user_input: str, cfg: AgentConfig | None = None, context: str | None = None) -> AgentResult:
    cfg = cfg or AgentConfig()
    registry = build_tool_registry(cfg.yolo_weights, cfg.stats_csv)
    client = LLMClient(cfg)
    messages: list[dict[str, Any]] = build_messages(user_input, context)
    trace: list[dict[str, Any]] = []
    call_cache: dict[str, Any] = {}

    for step in range(1, cfg.max_steps + 1):
        msg = client.chat(messages, _to_openai_tools(registry))

        if not msg.tool_calls:
            return AgentResult(answer=msg.content or "", steps=step, tool_trace=trace)

        messages.append({
            "role": "assistant",
            "content": msg.content,
            "tool_calls": [
                {
                    "id": tc.id,
                    "type": "function",
                    "function": {
                        "name": tc.function.name,
                        "arguments": tc.function.arguments,
                    },
                }
                for tc in msg.tool_calls
            ],
        })

        for tc in msg.tool_calls:
            name = tc.function.name
            try:
                args = json.loads(tc.function.arguments or "{}")
            except json.JSONDecodeError:
                args = {}
            cache_key = name + ":" + json.dumps(args, ensure_ascii=False, sort_keys=True)
            if cache_key in call_cache:
                result = call_cache[cache_key]
            else:
                spec = registry.get(name)
                if spec is None:
                    result = {"error": f"unknown tool: {name}"}
                else:
                    try:
                        result = spec.func(**args)
                    except Exception as e:
                        result = {"error": f"{type(e).__name__}: {e}"}
                call_cache[cache_key] = result
                trace.append({"step": step, "tool": name, "args": args, "result": result})
            messages.append({
                "role": "tool",
                "tool_call_id": tc.id,
                "content": json.dumps(result, ensure_ascii=False),
            })

    return AgentResult(
        answer="达到最大步数仍未完成，请补充信息或检查工具。",
        steps=cfg.max_steps,
        tool_trace=trace,
    )
