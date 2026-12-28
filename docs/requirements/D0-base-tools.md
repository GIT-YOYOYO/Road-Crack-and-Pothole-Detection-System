# D0 底层工具：任务需求说明

| 项 | 内容 |
| --- | --- |
| 文档编号 | RDD-REQ-D0 |
| 版本 | 1.0 |
| 状态 | 已批准 |
| 编写 / 审核 / 批准 | 开发 / 自审 / 课程要求 |
| 优先级 | P0：后续数据准备、训练、评估、推理的前提 |
| 依赖 | 无 |
| 基线标签 | `d0` |
| 设计决策 | ADR 0001～0006 |

## 1. 背景

后续数据准备、划分、训练、评估、推理都要反复做路径定位、命名、文件读写、日志、运行记录、计时和错误处理。统一放进 `src/road_damage/common/`，避免每个阶段各写一套。

## 2. 目标

1. 新电脑装好 uv 和 git，克隆后 `uv sync` 得到一致环境。
2. 唯一命令入口 `rdd`；错误显示说明与提示，退出码统一。
3. 目录结构只有一个地方知道；测试不碰真实数据。
4. 每次运行一个目录，日志、配置、产物、状态都在里面。
5. 依赖方向由测试自动检查；规则写入 AGENTS.md。

## 3. 范围

**包含**：uv 骨架、src 布局、`rdd` 命令与 `--version`、错误与退出码、路径常量、名称规则与运行编号、文件读写、日志、运行记录、计时、架构测试、README、AGENTS.md、ADR、CHANGELOG。

**不包含**：数据清洗与划分细节（D1 完成）、模型训练调参（D2 完成）、评估指标（D3 完成）。

## 4. 功能需求

| 编号 | 级别 | 需求 |
| --- | --- | --- |
| FR-1 | 必须 | uv 管理 Python 3.13 与依赖；`uv.lock` 提交；src 布局，项目名 `road-damage`，包名 `road_damage` |
| FR-2 | 必须 | 唯一命令入口 `rdd`，支持 `-V/--version` |
| FR-3 | 必须 | `RoadDamageError` 带说明与提示；退出码 0 成功、1 用户可处理错误、2 用法错误、130 中断 |
| FR-4 | 必须 | 路径常量集中在 `common/paths.py`；测试使用临时目录 |
| FR-5 | 必须 | 名称只许小写字母、数字、`-`、`_`，以字母或数字开头，1～64 字符 |
| FR-6 | 必须 | 运行编号格式 `YYYYMMDD_HHMMSS_<model>_<tag>` |
| FR-7 | 必须 | 文本读写统一走 `io_utils.py`；JSON 写入带缩进；自动创建父目录 |
| FR-8 | 必须 | 日志只在入口配置；`run.log` 记录完整信息 |
| FR-9 | 必须 | 运行目录 `runs/<数据集>/<阶段>/<运行编号>/`，含 `run.json`、`run.log`、`config.yaml` |
| FR-10 | 必须 | 计时工具 `timed` 写入日志，并可记录到 `run.json` |
| FR-11 | 必须 | `tests/test_architecture.py` 检查基础层不反向依赖业务层 |

## 5. 非功能需求

| 类别 | 要求 |
| --- | --- |
| 可复现 | 任何人 `uv sync` 装到的版本一致 |
| 可移植 | Windows/macOS/Linux 行为一致 |
| 可靠 | 写文件不会留下半截文件 |
| 可测试 | 无显卡也能 1 分钟内跑完测试，不碰真实工作区 |

## 6. 验收标准

| 编号 | 前提 | 操作 | 预期 |
| --- | --- | --- | --- |
| AC-1 | 新电脑 | `uv sync` | 自动准备 Python 3.13 并安装依赖 |
| AC-2 | 已完成 AC-1 | `uv run rdd --version` | 输出 `rdd 0.1.0` |
| AC-3 | 已完成 AC-1 | `uv run ruff check .`、`uv run pytest` | 全部通过 |
| AC-4 | 项目根目录 | `uv run python src/road_damage/data/prepare.py` | 生成 `data/processed` 与 `dataset.yaml` |
| AC-5 | 已完成 AC-4 | `uv run python run_train.py` | 开始训练，生成 run 目录 |
| AC-6 | 缺失数据时 | 运行 prepare/train | 显示错误说明与提示，退出码 1，无堆栈 |
| AC-7 | 全部完成 | `git log --oneline` / `git tag` | 提交符合规范，有标签 `d0` |

## 7. 完成定义

- [ ] AC-1 至 AC-7 全部通过
- [ ] 验收测试全部通过
- [ ] AGENTS.md 已包含规则
- [ ] ADR、README、架构说明已更新
- [ ] 已打标签 `d0`
