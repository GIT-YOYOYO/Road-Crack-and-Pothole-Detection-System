from typing import Any

from openai import OpenAI

from .config import AgentConfig


class LLMClient:
    def __init__(self, cfg: AgentConfig):
        self.cfg = cfg
        self.client = OpenAI(base_url=cfg.base_url, api_key=cfg.api_key)

    def chat(self, messages: list[dict[str, Any]], tools: list[dict[str, Any]]):
        resp = self.client.chat.completions.create(
            model=self.cfg.model,
            messages=messages,
            tools=tools,
            temperature=self.cfg.temperature,
        )
        return resp.choices[0].message
