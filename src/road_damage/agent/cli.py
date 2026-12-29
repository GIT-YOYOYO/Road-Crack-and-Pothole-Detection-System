# ruff: noqa: T201
import argparse
import json

from .config import AgentConfig
from .loop import run_agent


def main():
    parser = argparse.ArgumentParser(description="Road damage lightweight agent")
    parser.add_argument("query", help="用户问题，例如：检测 images/site.jpg 并给养护建议")
    args = parser.parse_args()

    res = run_agent(args.query, AgentConfig())
    print("\n=== Answer ===")
    print(res.answer)
    print("\n=== Tool Trace ===")
    print(json.dumps(res.tool_trace, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
