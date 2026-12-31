"""检测报告文件生成器：PDF / Word / Excel / Markdown。

报告内容是统一的数据结构（见 store.py 归一化后的 report），
本模块只负责把同一份报告渲染成四种可交付文件。
"""
from __future__ import annotations

import base64
import io
from datetime import datetime
from pathlib import Path
from typing import Any
from xml.sax.saxutils import escape as xml_escape

TYPE_LABELS = {
    "single": "单张图像检测",
    "batch": "批量图像检测",
    "video": "视频追踪检测",
}
TYPE_SHORT = {"single": "单图", "batch": "批量", "video": "视频"}
DEFAULT_CLASSES = [
    {"code": "D00", "zh": "纵向裂缝", "color": "#b45309"},
    {"code": "D10", "zh": "横向裂缝", "color": "#0369a1"},
    {"code": "D20", "zh": "龟裂", "color": "#6d28d9"},
    {"code": "D40", "zh": "坑槽", "color": "#b91c1c"},
    {"code": "Repair", "zh": "路面修补", "color": "#4d7c0f"},
]
INK = "#14262b"
INK_2 = "#42555b"
MUTED = "#758287"
TEAL = "#0f766e"
AMBER = "#b45309"
LINE = "#e7e1d5"
PAPER = "#fbf9f4"
PAPER_2 = "#f4f0e7"


# ---------------------------------------------------------------------------
# 通用工具
# ---------------------------------------------------------------------------


def _esc(value: Any) -> str:
    return xml_escape(str(value if value is not None else ""))


def _pct(value: Any) -> str:
    try:
        return f"{float(value) * 100:.1f}%"
    except (TypeError, ValueError):
        return "—"


def _fmt_seconds(value: Any) -> str:
    try:
        seconds = float(value)
    except (TypeError, ValueError):
        return "—"
    minutes, rest = divmod(max(0.0, seconds), 60.0)
    return f"{int(minutes):02d}:{rest:05.2f}"


def _fmt_datetime(value: Any) -> str:
    if not value:
        return "—"
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return parsed.strftime("%Y-%m-%d %H:%M:%S")
    except ValueError:
        return str(value)


def data_url_bytes(value: Any) -> bytes | None:
    """把 data:image/...;base64,... 解码为字节；非法值返回 None。"""
    if not isinstance(value, str) or not value.startswith("data:") or "," not in value:
        return None
    header, payload = value.split(",", 1)
    if ";base64" not in header:
        return None
    try:
        return base64.b64decode(payload)
    except (ValueError, TypeError):
        return None


def _image_size(data: bytes) -> tuple[int, int]:
    try:
        from PIL import Image as PILImage

        with PILImage.open(io.BytesIO(data)) as image:
            return image.size
    except Exception:
        return (1024, 768)


def _image_data(image: dict[str, Any], prefer: str = "annotated") -> bytes | None:
    order = [prefer, "original"] if prefer == "annotated" else [prefer, "annotated"]
    for key in order:
        data = data_url_bytes(image.get(key))
        if data:
            return data
    data = data_url_bytes(image.get("src"))
    return data


def _class_list(report: dict[str, Any]) -> list[dict[str, Any]]:
    classes = report.get("classes")
    if isinstance(classes, list) and classes:
        return classes
    return DEFAULT_CLASSES


def _class_label(code: str, report: dict[str, Any]) -> str:
    for item in _class_list(report):
        if item.get("code") == code:
            return str(item.get("zh") or code)
    return code


def _summary(report: dict[str, Any]) -> dict[str, Any]:
    return report.get("summary") or {}


def _summary_cards(report: dict[str, Any]) -> list[tuple[str, str]]:
    summary = _summary(report)
    kind = report.get("type", "single")
    if kind == "video":
        return [
            ("视频时长", _fmt_seconds(summary.get("duration"))),
            ("独立病害", f"{summary.get('damage_tracks', 0)} 处"),
            ("轨迹总数", f"{summary.get('unique_tracks', 0)} 条"),
            ("平均置信度", _pct(summary.get("avg_conf"))),
        ]
    if kind == "batch":
        return [
            ("图像数量", f"{summary.get('image_count', len(report.get('images') or []))} 张"),
            ("检出目标", f"{summary.get('total', 0)} 处"),
            ("含病害图像", f"{summary.get('images_with_damage', 0)} 张"),
            ("平均置信度", _pct(summary.get("avg_conf"))),
        ]
    return [
        ("检出目标", f"{summary.get('total', 0)} 处"),
        ("病害类型", f"{summary.get('class_kinds', 0)} 类"),
        ("风险等级", str(summary.get("risk") or "低风险")),
        ("平均置信度", _pct(summary.get("avg_conf"))),
    ]


def _class_rows(report: dict[str, Any]) -> list[tuple[str, str, int]]:
    counts = _summary(report).get("class_counts") or {}
    rows = []
    for item in _class_list(report):
        code = str(item.get("code") or "")
        rows.append((code, str(item.get("zh") or code), int(counts.get(code, 0) or 0)))
    return rows


def _class_count_label(report: dict[str, Any]) -> str:
    return "独立轨迹数" if report.get("type") == "video" else "检出数量"


def _advice_items(report: dict[str, Any]) -> list[dict[str, Any]]:
    items = report.get("advice")
    if not isinstance(items, list):
        return []
    return [item for item in items if isinstance(item, dict)]


def _notes(report: dict[str, Any]) -> list[str]:
    notes = report.get("notes")
    if isinstance(notes, list) and notes:
        return [str(n) for n in notes]
    return [
        "风险等级与养护建议为基于检出类型与数量的启发式参考，并非正式道路养护评定结论。",
        "检测结果受图像质量、拍摄角度、光照和模型精度影响，请结合现场复核综合判断。",
    ]


def _meta_rows(report: dict[str, Any]) -> list[tuple[str, str]]:
    model = report.get("model") or {}
    params = report.get("params") or {}
    kind = report.get("type", "single")
    target = report.get("source_name") or ""
    if not target:
        images = report.get("images") or []
        if kind == "single" and images:
            target = images[0].get("name", "")
        elif kind == "batch":
            target = f"{len(images)} 张图像"
        else:
            target = "巡检视频"
    rows = [
        ("报告编号", str(report.get("id") or "—")),
        ("报告类型", TYPE_LABELS.get(kind, kind)),
        ("生成时间", _fmt_datetime(report.get("createdAt"))),
        ("检测对象", str(target)),
        ("模型版本", f"{model.get('name', 'YOLOv8n')} · {model.get('version', '五类模型')}"),
        (
            "模型输入 / 格式",
            f"{model.get('input', '512 × 512')} · {model.get('format', 'ONNX (opset 12)')}",
        ),
    ]
    if kind == "video":
        rows.append(
            (
                "追踪器 / 分析帧率",
                f"{params.get('trackerLabel', params.get('tracker', 'ByteTrack'))} · "
                f"{params.get('fps', '—')} FPS",
            )
        )
    rows.append(
        (
            "检测参数",
            f"置信度 {params.get('conf', '—')} · NMS IoU {params.get('iou', '—')}"
            + (f" · 分析帧率 {params.get('fps')} FPS" if kind == "video" else ""),
        )
    )
    return rows


# ---------------------------------------------------------------------------
# PDF
# ---------------------------------------------------------------------------


def _register_pdf_fonts() -> tuple[str, str]:
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.cidfonts import UnicodeCIDFont
    from reportlab.pdfbase.ttfonts import TTFont

    regular_candidates = [
        ("RoadEyeCJK", "C:/Windows/Fonts/msyh.ttc", 0),
        ("RoadEyeCJK", "C:/Windows/Fonts/simhei.ttf", 0),
        ("RoadEyeCJK", "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", 0),
        ("RoadEyeCJK", "/System/Library/Fonts/PingFang.ttc", 0),
    ]
    bold_candidates = [
        ("RoadEyeCJK-Bold", "C:/Windows/Fonts/msyhbd.ttc", 0),
        ("RoadEyeCJK-Bold", "C:/Windows/Fonts/simhei.ttf", 0),
        ("RoadEyeCJK-Bold", "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc", 0),
    ]
    regular = None
    for name, path, index in regular_candidates:
        if not Path(path).exists():
            continue
        try:
            pdfmetrics.registerFont(TTFont(name, path, subfontIndex=index))
            regular = name
            break
        except Exception:
            continue
    bold = None
    for name, path, index in bold_candidates:
        if not Path(path).exists():
            continue
        try:
            pdfmetrics.registerFont(TTFont(name, path, subfontIndex=index))
            bold = name
            break
        except Exception:
            continue
    if regular is None:
        pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
        regular = "STSong-Light"
    if bold is None:
        bold = regular
    return regular, bold


def _pdf_image(data: bytes, max_width: float) -> Any:
    from reportlab.platypus import Image as RLImage

    width, height = _image_size(data)
    ratio = min(1.0, max_width / max(1, width), 520.0 / max(1, height))
    return RLImage(io.BytesIO(data), width=width * ratio, height=height * ratio)


def generate_pdf(report: dict[str, Any], path: Path) -> None:
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.platypus import (
        HRFlowable,
        KeepTogether,
        PageBreak,
        Paragraph,
        SimpleDocTemplate,
        Spacer,
        Table,
        TableStyle,
    )

    regular, bold = _register_pdf_fonts()
    report_id = str(report.get("id") or "")
    title = str(report.get("title") or "道路病害检测报告")
    kind = report.get("type", "single")
    model = report.get("model") or {}

    ink = colors.HexColor(INK)
    ink2 = colors.HexColor(INK_2)
    muted = colors.HexColor(MUTED)
    teal = colors.HexColor(TEAL)
    amber = colors.HexColor(AMBER)
    line = colors.HexColor(LINE)
    paper = colors.HexColor(PAPER)

    def paragraph_style(size: float, leading: float, color: Any, font: str, **kwargs: Any):
        return ParagraphStyle(
            f"p-{size}-{font}-{id(kwargs)}",
            fontName=font,
            fontSize=size,
            leading=leading,
            textColor=color,
            spaceAfter=kwargs.pop("spaceAfter", 0),
            **kwargs,
        )

    s_eyebrow = paragraph_style(8, 11, teal, bold, spaceAfter=4, charSpace=1.2)
    s_title = paragraph_style(23, 29, ink, bold, spaceBefore=2, spaceAfter=5)
    s_meta = paragraph_style(8.5, 13, muted, regular)
    s_h2 = paragraph_style(13, 18, ink, bold, spaceBefore=16, spaceAfter=7)
    s_body = paragraph_style(9.2, 15, ink2, regular, spaceAfter=3)
    s_small = paragraph_style(7.6, 11.5, muted, regular)
    s_cell = paragraph_style(8.4, 12, ink2, regular)
    s_cell_strong = paragraph_style(8.4, 12, ink, bold)
    s_caption = paragraph_style(8, 12, muted, regular, alignment=1, spaceBefore=3, spaceAfter=10)

    story: list[Any] = []
    story.append(Spacer(1, 2))
    story.append(Paragraph("ROAD INSPECTION REPORT", s_eyebrow))
    story.append(Paragraph(_esc(title), s_title))
    story.append(
        Paragraph(
            f"报告编号 <b>{_esc(report_id)}</b> &nbsp;·&nbsp; {_esc(TYPE_LABELS.get(kind, kind))}"
            f" &nbsp;·&nbsp; 生成时间 {_esc(_fmt_datetime(report.get('createdAt')))}",
            s_meta,
        )
    )
    story.append(Spacer(1, 10))
    story.append(HRFlowable(width="100%", thickness=1, color=line, spaceAfter=12))

    cards = _summary_cards(report)
    card_cells = [
        Paragraph(
            f'<font size="7.6" color="{MUTED}">{_esc(label)}</font><br/>'
            f'<font size="16" color="{INK}"><b>{_esc(value)}</b></font>',
            s_cell,
        )
        for label, value in cards
    ]
    summary_table = Table([card_cells], colWidths=["25%"] * len(card_cells))
    summary_table.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, -1), paper),
                ("BOX", (0, 0), (-1, -1), 0.6, line),
                ("INNERGRID", (0, 0), (-1, -1), 0.6, line),
                ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                ("TOPPADDING", (0, 0), (-1, -1), 9),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 9),
                ("LEFTPADDING", (0, 0), (-1, -1), 11),
                ("RIGHTPADDING", (0, 0), (-1, -1), 8),
            ]
        )
    )
    story.append(summary_table)

    # 一、概况
    story.append(Paragraph(f'<font color="{TEAL}">●</font> 一、检测概况', s_h2))
    meta = _meta_rows(report)
    half = (len(meta) + 1) // 2
    left_rows = meta[:half]
    right_rows = meta[half:]
    kv_data = []
    padded_right = right_rows + [("", "")] * (len(left_rows) - len(right_rows))
    for left, right in zip(left_rows, padded_right, strict=True):
        kv_data.append(
            [
                Paragraph(f'<font color="{MUTED}" size="7.6">{_esc(left[0])}</font>', s_cell),
                Paragraph(f"<b>{_esc(left[1])}</b>", s_cell),
                Paragraph(f'<font color="{MUTED}" size="7.6">{_esc(right[0])}</font>', s_cell),
                Paragraph(f"<b>{_esc(right[1])}</b>", s_cell),
            ]
        )
    kv_table = Table(kv_data, colWidths=[55, 200, 55, 200])
    kv_table.setStyle(
        TableStyle(
            [
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("TOPPADDING", (0, 0), (-1, -1), 5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
                ("LINEBELOW", (0, 0), (-1, -1), 0.4, line),
                ("LEFTPADDING", (0, 0), (-1, -1), 0),
                ("RIGHTPADDING", (0, 0), (-1, -1), 6),
            ]
        )
    )
    story.append(kv_table)

    # 二、类别统计
    story.append(Paragraph(f'<font color="{TEAL}">●</font> 二、类别统计', s_h2))
    rows = _class_rows(report)
    class_data = [
        [
            Paragraph("类别代码", s_cell_strong),
            Paragraph("类别名称", s_cell_strong),
            Paragraph(_class_count_label(report), s_cell_strong),
        ]
    ]
    for code, zh, count in rows:
        class_data.append([Paragraph(_esc(code), s_cell), Paragraph(_esc(zh), s_cell), Paragraph(str(count), s_cell)])
    class_table = Table(class_data, colWidths=[130, 220, 160], repeatRows=1)
    class_table.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, 0), ink),
                ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                ("BACKGROUND", (0, 1), (-1, -1), paper),
                ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, paper]),
                ("BOX", (0, 0), (-1, -1), 0.5, line),
                ("INNERGRID", (0, 0), (-1, -1), 0.35, line),
                ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                ("TOPPADDING", (0, 0), (-1, -1), 6),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
                ("LEFTPADDING", (0, 0), (-1, -1), 10),
                ("RIGHTPADDING", (0, 0), (-1, -1), 10),
            ]
        )
    )
    story.append(class_table)
    if kind == "video":
        story.append(
            Paragraph(
                "说明：独立病害数为命中不少于 2 帧的轨迹数（不含 Repair），轨迹总数包含所有稳定分配的 Track ID。",
                s_small,
            )
        )

    # 批量图像汇总
    if kind == "batch" and report.get("perImage"):
        story.append(Paragraph(f'<font color="{TEAL}">●</font> 三、图像汇总', s_h2))
        per_data = [
            [
                Paragraph("图像", s_cell_strong),
                Paragraph("检出", s_cell_strong),
                Paragraph("主要类别", s_cell_strong),
                Paragraph("平均置信度", s_cell_strong),
                Paragraph("风险", s_cell_strong),
            ]
        ]
        for item in report["perImage"][:80]:
            per_data.append(
                [
                    Paragraph(_esc(item.get("name", "")), s_cell),
                    Paragraph(str(item.get("total", 0)), s_cell),
                    Paragraph(_esc(item.get("classesText", "—")), s_cell),
                    Paragraph(_pct(item.get("avgConf")), s_cell),
                    Paragraph(_esc(item.get("risk", "—")), s_cell),
                ]
            )
        per_table = Table(per_data, colWidths=[175, 45, 170, 65, 55], repeatRows=1)
        per_table.setStyle(
            TableStyle(
                [
                    ("BACKGROUND", (0, 0), (-1, 0), ink),
                    ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                    ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, paper]),
                    ("BOX", (0, 0), (-1, -1), 0.5, line),
                    ("INNERGRID", (0, 0), (-1, -1), 0.35, line),
                    ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                    ("TOPPADDING", (0, 0), (-1, -1), 5),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
                    ("LEFTPADDING", (0, 0), (-1, -1), 8),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 8),
                ]
            )
        )
        story.append(per_table)

    # 图像
    images = report.get("images") or []
    if images:
        section_no = "四" if kind == "batch" else ("四" if kind == "video" else "三")
        story.append(Paragraph(f'<font color="{TEAL}">●</font> {section_no}、检测图像', s_h2))
        for index, image in enumerate(images):
            name = str(image.get("name") or f"图像 {index + 1}")
            caption = str(image.get("caption") or name)
            original = data_url_bytes(image.get("original"))
            annotated = data_url_bytes(image.get("annotated"))
            if original and annotated:
                img_table = Table(
                    [
                        [_pdf_image(original, 235), _pdf_image(annotated, 235)],
                        [Paragraph("原始图像", s_caption), Paragraph("检测标注", s_caption)],
                    ],
                    colWidths=[250, 250],
                )
                img_table.setStyle(
                    TableStyle(
                        [
                            ("ALIGN", (0, 0), (-1, -1), "CENTER"),
                            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                            ("LEFTPADDING", (0, 0), (-1, -1), 3),
                            ("RIGHTPADDING", (0, 0), (-1, -1), 3),
                            ("TOPPADDING", (0, 0), (-1, -1), 2),
                            ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
                        ]
                    )
                )
                story.append(KeepTogether([Paragraph(f"<b>{_esc(caption)}</b>", s_body), img_table]))
            elif annotated or original:
                story.append(
                    KeepTogether(
                        [
                            Paragraph(f"<b>{_esc(caption)}</b>", s_body),
                            _pdf_image(annotated or original, 430),
                            Paragraph(f"图像与检测框 · {_esc(name)}", s_caption),
                        ]
                    )
                )
            if index < len(images) - 1 and kind == "batch":
                story.append(PageBreak())

    # 轨迹统计
    tracks = report.get("tracks") or []
    if kind == "video" and tracks:
        story.append(Paragraph(f'<font color="{TEAL}">●</font> 五、轨迹统计', s_h2))
        track_rows = [
            [
                Paragraph("Track ID", s_cell_strong),
                Paragraph("类别", s_cell_strong),
                Paragraph("首次出现", s_cell_strong),
                Paragraph("持续", s_cell_strong),
                Paragraph("命中帧", s_cell_strong),
                Paragraph("平均置信度", s_cell_strong),
            ]
        ]
        for track in tracks[:80]:
            label = f"#{track.get('id')} {track.get('class', '')}"
            track_rows.append(
                [
                    Paragraph(_esc(label), s_cell),
                    Paragraph(_esc(track.get("classZh", "")), s_cell),
                    Paragraph(_fmt_seconds(track.get("firstSeen")), s_cell),
                    Paragraph(_fmt_seconds(track.get("duration")), s_cell),
                    Paragraph(str(track.get("hits", 0)), s_cell),
                    Paragraph(_pct(track.get("avgConf")), s_cell),
                ]
            )
        track_table = Table(track_rows, colWidths=[95, 90, 75, 65, 50, 90], repeatRows=1)
        track_table.setStyle(
            TableStyle(
                [
                    ("BACKGROUND", (0, 0), (-1, 0), ink),
                    ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                    ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, paper]),
                    ("BOX", (0, 0), (-1, -1), 0.5, line),
                    ("INNERGRID", (0, 0), (-1, -1), 0.35, line),
                    ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                    ("TOPPADDING", (0, 0), (-1, -1), 5),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
                    ("LEFTPADDING", (0, 0), (-1, -1), 8),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 8),
                ]
            )
        )
        story.append(track_table)
        if len(tracks) > 80:
            story.append(Paragraph(f"仅列出前 80 条轨迹，共 {len(tracks)} 条。", s_small))

    # 检测明细（单张 / 批量）
    detections = report.get("detections") or []
    if kind in {"single", "batch"} and detections:
        story.append(Paragraph(f'<font color="{TEAL}">●</font> 检测明细', s_h2))
        det_rows = [
            [
                Paragraph("#", s_cell_strong),
                Paragraph("图像", s_cell_strong),
                Paragraph("类别", s_cell_strong),
                Paragraph("置信度", s_cell_strong),
                Paragraph("框选占比", s_cell_strong),
            ]
        ]
        for index, item in enumerate(detections[:160]):
            box = item.get("box") or [0, 0, 0, 0]
            area = max(0.0, float(box[2]) - float(box[0])) * max(0.0, float(box[3]) - float(box[1]))
            det_rows.append(
                [
                    Paragraph(str(index + 1), s_cell),
                    Paragraph(_esc(item.get("image", "—"))[:38], s_cell),
                    Paragraph(_esc(f"{item.get('class', '')} {item.get('classZh', '')}"), s_cell),
                    Paragraph(_pct(item.get("conf")), s_cell),
                    Paragraph(f"{area * 100:.1f}%", s_cell),
                ]
            )
        det_table = Table(det_rows, colWidths=[28, 175, 125, 65, 65], repeatRows=1)
        det_table.setStyle(
            TableStyle(
                [
                    ("BACKGROUND", (0, 0), (-1, 0), ink),
                    ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                    ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, paper]),
                    ("BOX", (0, 0), (-1, -1), 0.5, line),
                    ("INNERGRID", (0, 0), (-1, -1), 0.35, line),
                    ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                    ("TOPPADDING", (0, 0), (-1, -1), 4.5),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 4.5),
                    ("LEFTPADDING", (0, 0), (-1, -1), 7),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 7),
                ]
            )
        )
        story.append(det_table)
        if len(detections) > 160:
            story.append(Paragraph(f"仅列出前 160 条检测明细，共 {len(detections)} 条。", s_small))

    # 养护建议
    advice = _advice_items(report)
    if advice:
        story.append(Paragraph(f'<font color="{TEAL}">●</font> 养护建议', s_h2))
        advice_data = []
        for item in advice:
            advice_data.append(
                [
                    Paragraph(f"<b>{_esc(item.get('title') or '')}</b>", s_cell),
                    Paragraph(_esc(item.get("advice") or ""), s_cell),
                ]
            )
        advice_table = Table(advice_data, colWidths=[145, 355])
        advice_table.setStyle(
            TableStyle(
                [
                    ("BACKGROUND", (0, 0), (-1, -1), paper),
                    ("BOX", (0, 0), (-1, -1), 0.5, line),
                    ("INNERGRID", (0, 0), (-1, -1), 0.35, line),
                    ("VALIGN", (0, 0), (-1, -1), "TOP"),
                    ("TOPPADDING", (0, 0), (-1, -1), 8),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
                    ("LEFTPADDING", (0, 0), (-1, -1), 9),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 9),
                    ("TEXTCOLOR", (0, 0), (0, -1), amber),
                ]
            )
        )
        story.append(advice_table)

    # 模型与说明
    story.append(Paragraph(f'<font color="{TEAL}">●</font> 模型与说明', s_h2))
    model_rows = [
        ("模型", f"{model.get('name', 'YOLOv8n')} · {model.get('version', '五类模型')}"),
        ("训练数据", str(model.get("dataset", "RDD2022 China_MotorBike"))),
        ("运行后端", str(model.get("provider", "ONNX Runtime Web 1.19 · WASM"))),
        (
            "验证集指标",
            f"mAP@50 {model.get('mAP50', 88.07)}% · mAP@50-95 {model.get('mAP50_95', 58.38)}% · "
            f"Precision {model.get('precision', 87.94)}% · Recall {model.get('recall', 83.1)}%",
        ),
        ("应用版本", str(model.get("appVersion", "RoadEye v2.0"))),
    ]
    model_table = Table(
        [[Paragraph(f'<font color="{MUTED}" size="7.6">{_esc(k)}</font>', s_cell), Paragraph(_esc(v), s_cell)] for k, v in model_rows],
        colWidths=[100, 400],
    )
    model_table.setStyle(
        TableStyle(
            [
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("TOPPADDING", (0, 0), (-1, -1), 5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
                ("LINEBELOW", (0, 0), (-1, -1), 0.4, line),
                ("LEFTPADDING", (0, 0), (-1, -1), 0),
                ("RIGHTPADDING", (0, 0), (-1, -1), 6),
            ]
        )
    )
    story.append(model_table)
    story.append(Spacer(1, 10))
    for note in _notes(report):
        story.append(Paragraph(f"· {_esc(note)}", s_small))
    story.append(Spacer(1, 8))
    story.append(
        Paragraph(
            f"本报告由路眸 RoadEye 自动生成 · 报告编号 {_esc(report_id)} · 检测数据与图像仅保存在本机。",
            s_small,
        )
    )

    # 页眉页脚
    def draw_header_footer(canvas: Any, doc: Any) -> None:
        canvas.saveState()
        width, height = A4
        canvas.setStrokeColor(line)
        canvas.setLineWidth(0.5)
        canvas.line(40, height - 34, width - 40, height - 34)
        canvas.setFont(regular, 7.2)
        canvas.setFillColor(muted)
        canvas.drawString(40, height - 25, "路眸 RoadEye · 道路病害智能检测报告")
        canvas.drawRightString(width - 40, height - 25, report_id)
        canvas.line(40, 32, width - 40, 32)
        canvas.drawString(40, 21, "本地推理 · 自动编号 · 数据不出本机")
        canvas.drawRightString(width - 40, 21, f"第 {doc.page} 页")
        canvas.restoreState()

    doc = SimpleDocTemplate(
        str(path),
        pagesize=A4,
        leftMargin=40,
        rightMargin=40,
        topMargin=50,
        bottomMargin=46,
        title=title,
        author="路眸 RoadEye",
        subject=f"{report_id} {TYPE_LABELS.get(kind, kind)}",
    )
    doc.build(story, onFirstPage=draw_header_footer, onLaterPages=draw_header_footer)


# ---------------------------------------------------------------------------
# Word
# ---------------------------------------------------------------------------


def _set_run_font(run: Any, name: str, size: float | None = None, bold: bool | None = None, color: str | None = None) -> None:
    from docx.oxml.ns import qn
    from docx.shared import Pt, RGBColor

    run.font.name = name
    run._element.rPr.rFonts.set(qn("w:eastAsia"), name)
    if size is not None:
        run.font.size = Pt(size)
    if bold is not None:
        run.bold = bold
    if color:
        run.font.color.rgb = RGBColor.from_string(color.lstrip("#"))


def _docx_shade(cell: Any, fill: str) -> None:
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn

    tc_pr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), fill)
    tc_pr.append(shd)


def _docx_cell_text(cell: Any, text: Any, bold: bool = False, size: float = 9, color: str = INK_2) -> None:
    cell.text = ""
    paragraph = cell.paragraphs[0]
    run = paragraph.add_run(str(text if text is not None else ""))
    _set_run_font(run, "Microsoft YaHei", size=size, bold=bold, color=color)


def _docx_table(doc: Any, rows: list[list[Any]], widths: list[float] | None = None, header: bool = True) -> Any:
    from docx.enum.table import WD_TABLE_ALIGNMENT
    from docx.shared import Cm

    table = doc.add_table(rows=len(rows), cols=len(rows[0]))
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = True
    for r_index, row in enumerate(rows):
        for c_index, value in enumerate(row):
            cell = table.cell(r_index, c_index)
            _docx_cell_text(
                cell,
                value,
                bold=header and r_index == 0,
                size=8.5,
                color="#ffffff" if header and r_index == 0 else INK_2,
            )
            if header and r_index == 0:
                _docx_shade(cell, "14262B")
            elif r_index % 2 == 0:
                _docx_shade(cell, "FBF9F4")
            if widths and c_index < len(widths):
                cell.width = Cm(widths[c_index])
    return table


def generate_docx(report: dict[str, Any], path: Path) -> None:
    from docx import Document
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    from docx.oxml.ns import qn
    from docx.shared import Cm, Pt

    doc = Document()
    section = doc.sections[0]
    section.top_margin = Cm(1.7)
    section.bottom_margin = Cm(1.6)
    section.left_margin = Cm(1.7)
    section.right_margin = Cm(1.7)
    normal = doc.styles["Normal"]
    normal.font.name = "Microsoft YaHei"
    normal.font.size = Pt(9.5)
    normal._element.rPr.rFonts.set(qn("w:eastAsia"), "Microsoft YaHei")
    normal.paragraph_format.line_spacing = 1.35
    normal.paragraph_format.space_after = Pt(4)

    report_id = str(report.get("id") or "")
    kind = report.get("type", "single")
    model = report.get("model") or {}

    def add_text(text: str, size: float = 9.5, bold: bool = False, color: str = INK_2, space_after: float = 3, align: Any = None) -> Any:
        paragraph = doc.add_paragraph()
        if align is not None:
            paragraph.alignment = align
        paragraph.paragraph_format.space_after = Pt(space_after)
        run = paragraph.add_run(text)
        _set_run_font(run, "Microsoft YaHei", size=size, bold=bold, color=color)
        return paragraph

    def add_heading(text: str) -> None:
        paragraph = doc.add_paragraph()
        paragraph.paragraph_format.space_before = Pt(12)
        paragraph.paragraph_format.space_after = Pt(5)
        run = paragraph.add_run(f"● {text}")
        _set_run_font(run, "Microsoft YaHei", size=13, bold=True, color=TEAL)

    add_text("ROAD INSPECTION REPORT", size=8, bold=True, color=TEAL, space_after=2)
    add_text(str(report.get("title") or "道路病害检测报告"), size=22, bold=True, color=INK, space_after=4)
    add_text(
        f"报告编号 {report_id}  ·  {TYPE_LABELS.get(kind, kind)}  ·  {_fmt_datetime(report.get('createdAt'))}",
        size=8.5,
        color=MUTED,
        space_after=10,
    )

    cards = _summary_cards(report)
    summary_rows = [[label for label, _ in cards], [value for _, value in cards]]
    summary_table = _docx_table(doc, summary_rows, widths=[4.3] * len(cards), header=False)
    for cell in summary_table.rows[0].cells:
        _docx_cell_text(cell, cell.text, bold=False, size=8, color=MUTED)
        _docx_shade(cell, "F7F4ED")
    for cell in summary_table.rows[1].cells:
        _docx_cell_text(cell, cell.text, bold=True, size=16, color=INK)
        _docx_shade(cell, "F7F4ED")

    add_heading("一、检测概况")
    rows = _meta_rows(report)
    _docx_table(doc, [[k, v] for k, v in rows], widths=[4.2, 12.4], header=False)
    for row in doc.tables[-1].rows:
        _docx_cell_text(row.cells[0], row.cells[0].text, bold=False, size=8, color=MUTED)

    add_heading("二、类别统计")
    class_rows = [["类别代码", "类别名称", _class_count_label(report)]]
    class_rows += [[code, zh, str(count)] for code, zh, count in _class_rows(report)]
    _docx_table(doc, class_rows, widths=[4.2, 7.4, 5.0])

    if kind == "batch" and report.get("perImage"):
        add_heading("三、图像汇总")
        rows = [["图像", "检出", "主要类别", "平均置信度", "风险"]]
        for item in report["perImage"][:80]:
            rows.append(
                [
                    item.get("name", ""),
                    str(item.get("total", 0)),
                    item.get("classesText", "—"),
                    _pct(item.get("avgConf")),
                    item.get("risk", "—"),
                ]
            )
        _docx_table(doc, rows, widths=[5.2, 1.4, 5.5, 2.2, 2.1])

    images = report.get("images") or []
    if images:
        add_heading("检测图像")
        for index, image in enumerate(images):
            caption = str(image.get("caption") or image.get("name") or f"图像 {index + 1}")
            add_text(caption, size=9, bold=True, color=INK, space_after=2)
            for label, key in (("原始图像", "original"), ("检测标注", "annotated")):
                data = data_url_bytes(image.get(key))
                if not data:
                    continue
                if key == "original" and not data_url_bytes(image.get("annotated")):
                    label = "原始图像与标注"
                add_text(label, size=7.5, color=MUTED, space_after=2)
                try:
                    doc.add_picture(io.BytesIO(data), width=Cm(12.2 if key == "original" and data_url_bytes(image.get("annotated")) else 15.0))
                    doc.paragraphs[-1].alignment = WD_ALIGN_PARAGRAPH.CENTER
                except Exception:
                    add_text("（图片无法嵌入）", size=8, color=MUTED)
            if index < len(images) - 1:
                doc.add_page_break()

    tracks = report.get("tracks") or []
    if kind == "video" and tracks:
        add_heading("三、轨迹统计")
        rows = [["Track ID", "类别", "首次出现", "持续", "命中帧", "平均置信度"]]
        for track in tracks[:80]:
            rows.append(
                [
                    f"#{track.get('id')} {track.get('class', '')}",
                    track.get("classZh", ""),
                    _fmt_seconds(track.get("firstSeen")),
                    _fmt_seconds(track.get("duration")),
                    str(track.get("hits", 0)),
                    _pct(track.get("avgConf")),
                ]
            )
        _docx_table(doc, rows, widths=[3.4, 3.2, 2.8, 2.5, 1.9, 3.0])

    detections = report.get("detections") or []
    if kind in {"single", "batch"} and detections:
        add_heading("检测明细")
        rows = [["#", "图像", "类别", "置信度", "框选占比"]]
        for index, item in enumerate(detections[:160]):
            box = item.get("box") or [0, 0, 0, 0]
            area = max(0.0, float(box[2]) - float(box[0])) * max(0.0, float(box[3]) - float(box[1]))
            rows.append(
                [
                    str(index + 1),
                    str(item.get("image", "—"))[:36],
                    f"{item.get('class', '')} {item.get('classZh', '')}",
                    _pct(item.get("conf")),
                    f"{area * 100:.1f}%",
                ]
            )
        _docx_table(doc, rows, widths=[1.0, 5.6, 4.4, 2.6, 2.8])

    advice = _advice_items(report)
    if advice:
        add_heading("养护建议")
        for item in advice:
            add_text(str(item.get("title") or ""), size=9.5, bold=True, color=AMBER, space_after=1)
            add_text(str(item.get("advice") or ""), size=9, color=INK_2, space_after=6)

    add_heading("模型与说明")
    rows = [
        ["模型", f"{model.get('name', 'YOLOv8n')} · {model.get('version', '五类模型')}"],
        ["训练数据", str(model.get("dataset", "RDD2022 China_MotorBike"))],
        ["运行后端", str(model.get("provider", "ONNX Runtime Web 1.19 · WASM"))],
        [
            "验证集指标",
            f"mAP@50 {model.get('mAP50', 88.07)}% · mAP@50-95 {model.get('mAP50_95', 58.38)}% · "
            f"Precision {model.get('precision', 87.94)}% · Recall {model.get('recall', 83.1)}%",
        ],
    ]
    _docx_table(doc, rows, widths=[3.6, 13.0], header=False)
    for row in doc.tables[-1].rows:
        _docx_cell_text(row.cells[0], row.cells[0].text, bold=False, size=8, color=MUTED)
    for note in _notes(report):
        add_text(f"· {note}", size=8, color=MUTED, space_after=2)
    add_text(
        f"本报告由路眸 RoadEye 自动生成 · 报告编号 {report_id} · 检测数据与图像仅保存在本机。",
        size=7.8,
        color=MUTED,
    )

    footer_paragraph = section.footer.paragraphs[0]
    footer_paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    footer_run = footer_paragraph.add_run(f"路眸 RoadEye · 道路病害智能检测报告 · {report_id}")
    _set_run_font(footer_run, "Microsoft YaHei", size=7.5, color=MUTED)

    doc.core_properties.title = str(report.get("title") or "道路病害检测报告")
    doc.core_properties.subject = f"{report_id} {TYPE_LABELS.get(kind, kind)}"
    doc.core_properties.author = "路眸 RoadEye"
    doc.core_properties.keywords = "道路病害, 检测报告, YOLOv8, RDD2022"
    doc.save(str(path))


# ---------------------------------------------------------------------------
# Excel
# ---------------------------------------------------------------------------


def _xlsx_style_sheet(ws: Any, widths: list[float], title: str, subtitle: str = "") -> int:
    from openpyxl.styles import Alignment, Font

    ws.sheet_view.showGridLines = False
    for index, width in enumerate(widths, start=1):
        ws.column_dimensions[ws.cell(row=1, column=index).column_letter].width = width
    ws.merge_cells(start_row=1, start_column=1, end_row=1, end_column=max(1, len(widths)))
    cell = ws.cell(row=1, column=1, value=title)
    cell.font = Font(name="Microsoft YaHei", size=16, bold=True, color="FFFFFF")
    cell.fill = _xlsx_fill("14262B")
    cell.alignment = Alignment(vertical="center", horizontal="left", indent=1)
    ws.row_dimensions[1].height = 32
    if subtitle:
        ws.merge_cells(start_row=2, start_column=1, end_row=2, end_column=max(1, len(widths)))
        sub = ws.cell(row=2, column=1, value=subtitle)
        sub.font = Font(name="Microsoft YaHei", size=9, color="758287")
        sub.alignment = Alignment(vertical="center", indent=1)
        ws.row_dimensions[2].height = 20
        return 4
    return 3


def _xlsx_fill(color: str) -> Any:
    from openpyxl.styles import PatternFill

    return PatternFill("solid", fgColor=color.lstrip("#"))


def _xlsx_header(ws: Any, row: int, headers: list[str]) -> None:
    from openpyxl.styles import Alignment, Border, Font, Side

    thin = Side(style="thin", color="E7E1D5")
    for column, value in enumerate(headers, start=1):
        cell = ws.cell(row=row, column=column, value=value)
        cell.font = Font(name="Microsoft YaHei", size=9.5, bold=True, color="FFFFFF")
        cell.fill = _xlsx_fill("0F766E")
        cell.alignment = Alignment(horizontal="left", vertical="center", wrap_text=True)
        cell.border = Border(bottom=thin, top=thin, left=thin, right=thin)
    ws.row_dimensions[row].height = 22


def _xlsx_row(ws: Any, row: int, values: list[Any], bold: bool = False, zebra: bool = False) -> None:
    from openpyxl.styles import Alignment, Border, Font, Side

    thin = Side(style="thin", color="EEE8DC")
    for column, value in enumerate(values, start=1):
        cell = ws.cell(row=row, column=column, value=value)
        cell.font = Font(name="Microsoft YaHei", size=9, bold=bold, color="14262B")
        cell.alignment = Alignment(vertical="top", wrap_text=True)
        cell.border = Border(bottom=thin, left=thin, right=thin, top=thin)
        if zebra:
            cell.fill = _xlsx_fill("FBF9F4")


def generate_xlsx(report: dict[str, Any], path: Path) -> None:
    from openpyxl import Workbook
    from openpyxl.drawing.image import Image as XLImage
    from openpyxl.styles import Alignment, Font

    wb = Workbook()
    report_id = str(report.get("id") or "")
    kind = report.get("type", "single")
    model = report.get("model") or {}

    # 概览
    ws = wb.active
    ws.title = "概览"
    row = _xlsx_style_sheet(
        ws,
        [24, 26, 22, 22],
        str(report.get("title") or "道路病害检测报告"),
        f"报告编号 {report_id} · {TYPE_LABELS.get(kind, kind)} · {_fmt_datetime(report.get('createdAt'))}",
    )
    cards = _summary_cards(report)
    _xlsx_header(ws, row, [label for label, _ in cards])
    row += 1
    for column, (_, value) in enumerate(cards, start=1):
        cell = ws.cell(row=row, column=column, value=value)
        cell.font = Font(name="Microsoft YaHei", size=18, bold=True, color="0F766E")
        cell.alignment = Alignment(vertical="center", horizontal="left", indent=1)
        cell.fill = _xlsx_fill("F7F4ED")
    ws.row_dimensions[row].height = 34
    row += 2

    sections: list[tuple[str, list[tuple[str, Any]]]] = []
    sections.append(("一、检测概况", [(k, v) for k, v in _meta_rows(report)]))
    sections.append(("二、类别统计", [(f"{code} {zh}", count) for code, zh, count in _class_rows(report)]))
    if kind == "batch" and report.get("perImage"):
        sections.append(
            (
                "三、图像汇总",
                [
                    (
                        str(item.get("name", "")),
                        f"{item.get('total', 0)} 处 · {item.get('classesText', '—')} · {item.get('risk', '—')} · 平均 {_pct(item.get('avgConf'))}",
                    )
                    for item in report["perImage"]
                ],
            )
        )
    for title, items in sections:
        ws.cell(row=row, column=1, value=title).font = Font(name="Microsoft YaHei", size=12, bold=True, color="0F766E")
        row += 1
        for label, value in items:
            _xlsx_row(ws, row, [label, value, "", ""], zebra=row % 2 == 0)
            row += 1
        row += 1

    # 检测明细
    detections = report.get("detections") or []
    if detections:
        ws_det = wb.create_sheet("检测明细")
        row = _xlsx_style_sheet(ws_det, [8, 28, 12, 16, 12, 14, 12, 12, 12, 12], "检测明细", f"{report_id} · 共 {len(detections)} 条")
        headers = ["序号", "图像", "Track ID", "类别代码", "类别", "置信度", "x1", "y1", "x2", "y2"]
        _xlsx_header(ws_det, row, headers)
        row += 1
        for index, item in enumerate(detections):
            box = item.get("box") or [0, 0, 0, 0]
            values = [
                index + 1,
                item.get("image", "—"),
                item.get("trackId") if item.get("trackId") is not None else "—",
                item.get("class", ""),
                item.get("classZh", ""),
                round(float(item.get("conf", 0)) * 100, 1),
                round(float(box[0]), 4),
                round(float(box[1]), 4),
                round(float(box[2]), 4),
                round(float(box[3]), 4),
            ]
            _xlsx_row(ws_det, row, values, zebra=index % 2 == 1)
            row += 1
        ws_det.freeze_panes = "A5"
        _xlsx_autofilter(ws_det, 4, row - 1, 10)

    # 轨迹统计
    tracks = report.get("tracks") or []
    if kind == "video" and tracks:
        ws_tr = wb.create_sheet("轨迹统计")
        row = _xlsx_style_sheet(ws_tr, [12, 12, 16, 12, 12, 14, 10, 12], "轨迹统计", f"{report_id} · 共 {len(tracks)} 条轨迹")
        _xlsx_header(ws_tr, row, ["Track ID", "类别代码", "类别", "首次出现(s)", "结束(s)", "持续(s)", "命中帧", "平均置信度"])
        row += 1
        for index, track in enumerate(tracks):
            _xlsx_row(
                ws_tr,
                row,
                [
                    f"#{track.get('id')}",
                    track.get("class", ""),
                    track.get("classZh", ""),
                    round(float(track.get("firstSeen", 0) or 0), 2),
                    round(float(track.get("lastSeen", 0) or 0), 2),
                    round(float(track.get("duration", 0) or 0), 2),
                    track.get("hits", 0),
                    round(float(track.get("avgConf", 0) or 0) * 100, 1),
                ],
                zebra=index % 2 == 1,
            )
            row += 1
        ws_tr.freeze_panes = "A5"
        _xlsx_autofilter(ws_tr, 4, row - 1, 8)

    # 图像（内嵌标注图缩略图）
    images = report.get("images") or []
    if images:
        ws_img = wb.create_sheet("图像")
        row = _xlsx_style_sheet(ws_img, [34, 26], "检测图像", f"{report_id} · 内嵌标注图与原始图")
        current_row = row
        for index, image in enumerate(images):
            caption = str(image.get("caption") or image.get("name") or f"图像 {index + 1}")
            ws_img.cell(row=current_row, column=1, value=caption).font = Font(name="Microsoft YaHei", size=10, bold=True, color="14262B")
            ws_img.cell(row=current_row, column=2, value="标注图 / 原始图").font = Font(name="Microsoft YaHei", size=8, color="758287")
            current_row += 1
            for key in ("annotated", "original"):
                data = data_url_bytes(image.get(key))
                if not data:
                    continue
                try:
                    xl_image = XLImage(io.BytesIO(data))
                    max_w, max_h = 220, 170
                    ratio = min(max_w / xl_image.width, max_h / xl_image.height, 1.0)
                    xl_image.width = int(xl_image.width * ratio)
                    xl_image.height = int(xl_image.height * ratio)
                    ws_img.add_image(xl_image, f"A{current_row}")
                except Exception:
                    continue
                current_row += 10
            current_row += 1
        ws_img.column_dimensions["A"].width = 34
        ws_img.column_dimensions["B"].width = 26

    # 养护建议
    advice = _advice_items(report)
    if advice:
        ws_adv = wb.create_sheet("养护建议")
        row = _xlsx_style_sheet(ws_adv, [28, 90], "养护建议", f"{report_id} · 基于检出类型的启发式参考")
        _xlsx_header(ws_adv, row, ["类别 / 项目", "养护建议"])
        row += 1
        for index, item in enumerate(advice):
            _xlsx_row(ws_adv, row, [item.get("title", ""), item.get("advice", "")], zebra=index % 2 == 1)
            ws_adv.row_dimensions[row].height = 36
            row += 1

    # 模型信息
    ws_model = wb.create_sheet("模型信息")
    row = _xlsx_style_sheet(ws_model, [24, 90], "模型信息", f"{report_id} · 模型版本与说明")
    model_rows = [
        ("模型", f"{model.get('name', 'YOLOv8n')} · {model.get('version', '五类模型')}"),
        ("输入尺寸", str(model.get("input", "512 × 512"))),
        ("模型格式", str(model.get("format", "ONNX (opset 12)"))),
        ("运行后端", str(model.get("provider", "ONNX Runtime Web 1.19 · WASM"))),
        ("训练数据", str(model.get("dataset", "RDD2022 China_MotorBike"))),
        ("mAP@50", f"{model.get('mAP50', 88.07)}%"),
        ("mAP@50-95", f"{model.get('mAP50_95', 58.38)}%"),
        ("Precision", f"{model.get('precision', 87.94)}%"),
        ("Recall", f"{model.get('recall', 83.1)}%"),
        ("应用版本", str(model.get("appVersion", "RoadEye v2.0"))),
    ]
    _xlsx_header(ws_model, row, ["项目", "内容"])
    row += 1
    for index, (label, value) in enumerate(model_rows):
        _xlsx_row(ws_model, row, [label, value], zebra=index % 2 == 1)
        row += 1
    row += 1
    for note in _notes(report):
        _xlsx_row(ws_model, row, ["说明", note])
        ws_model.row_dimensions[row].height = 30
        row += 1

    wb.save(str(path))


def _xlsx_autofilter(ws: Any, header_row: int, last_row: int, last_col: int) -> None:
    if last_row <= header_row:
        return
    from openpyxl.utils import get_column_letter

    ws.auto_filter.ref = f"A{header_row}:{get_column_letter(last_col)}{last_row}"


# ---------------------------------------------------------------------------
# Markdown
# ---------------------------------------------------------------------------


def _md_cell(value: Any) -> str:
    return str(value if value is not None else "").replace("|", "\\|").replace("\n", " ")


def _md_table(headers: list[str], rows: list[list[Any]]) -> list[str]:
    lines = ["| " + " | ".join(headers) + " |", "| " + " | ".join(["---"] * len(headers)) + " |"]
    for row in rows:
        lines.append("| " + " | ".join(_md_cell(value) for value in row) + " |")
    return lines


def generate_markdown(report: dict[str, Any], path: Path) -> None:
    report_id = str(report.get("id") or "")
    kind = report.get("type", "single")
    model = report.get("model") or {}
    lines: list[str] = []
    lines.append(f"# {report.get('title') or '道路病害检测报告'}")
    lines.append("")
    lines.append(f"> 报告编号：**{report_id}** · 类型：{TYPE_LABELS.get(kind, kind)} · 生成时间：{_fmt_datetime(report.get('createdAt'))}")
    lines.append("")
    lines.append("## 一、检测概况")
    lines.append("")
    lines.extend(_md_table(["指标", "数值"], [[label, value] for label, value in _summary_cards(report)]))
    lines.append("")
    lines.extend(_md_table(["字段", "内容"], [[label, value] for label, value in _meta_rows(report)]))
    lines.append("")
    lines.append("## 二、类别统计")
    lines.append("")
    lines.extend(
        _md_table(
            ["类别代码", "类别名称", _class_count_label(report)],
            [[code, zh, count] for code, zh, count in _class_rows(report)],
        )
    )
    lines.append("")
    if kind == "video":
        lines.append("> 独立病害数为命中不少于 2 帧的轨迹数（不含 Repair）；轨迹总数包含所有稳定分配的 Track ID。")
        lines.append("")
    if kind == "batch" and report.get("perImage"):
        lines.append("## 三、图像汇总")
        lines.append("")
        lines.extend(
            _md_table(
                ["图像", "检出", "主要类别", "平均置信度", "风险"],
                [
                    [
                        item.get("name", ""),
                        item.get("total", 0),
                        item.get("classesText", "—"),
                        _pct(item.get("avgConf")),
                        item.get("risk", "—"),
                    ]
                    for item in report["perImage"]
                ],
            )
        )
        lines.append("")

    images = report.get("images") or []
    if images:
        lines.append("## 检测图像")
        lines.append("")
        for index, image in enumerate(images):
            caption = str(image.get("caption") or image.get("name") or f"图像 {index + 1}")
            lines.append(f"### {index + 1}. {caption}")
            lines.append("")
            annotated = image.get("annotated")
            original = image.get("original")
            if annotated:
                lines.append("**检测标注：**")
                lines.append("")
                lines.append(f"![{caption} 标注图]({annotated})")
                lines.append("")
            if original:
                lines.append("**原始图像：**")
                lines.append("")
                lines.append(f"![{caption} 原图]({original})")
                lines.append("")

    tracks = report.get("tracks") or []
    if kind == "video" and tracks:
        lines.append("## 轨迹统计")
        lines.append("")
        lines.extend(
            _md_table(
                ["Track ID", "类别", "首次出现(s)", "持续(s)", "命中帧", "平均置信度"],
                [
                    [
                        f"#{track.get('id')} {track.get('class', '')}",
                        track.get("classZh", ""),
                        f"{float(track.get('firstSeen', 0) or 0):.2f}",
                        f"{float(track.get('duration', 0) or 0):.2f}",
                        track.get("hits", 0),
                        _pct(track.get("avgConf")),
                    ]
                    for track in tracks
                ],
            )
        )
        lines.append("")

    detections = report.get("detections") or []
    if kind in {"single", "batch"} and detections:
        lines.append("## 检测明细")
        lines.append("")
        lines.extend(
            _md_table(
                ["#", "图像", "类别", "置信度", "框选占比"],
                [
                    [
                        index + 1,
                        item.get("image", "—"),
                        f"{item.get('class', '')} {item.get('classZh', '')}",
                        _pct(item.get("conf")),
                        f"{max(0.0, float((item.get('box') or [0, 0, 0, 0])[2]) - float((item.get('box') or [0, 0, 0, 0])[0])) * max(0.0, float((item.get('box') or [0, 0, 0, 0])[3]) - float((item.get('box') or [0, 0, 0, 0])[1])) * 100:.1f}%",
                    ]
                    for index, item in enumerate(detections)
                ],
            )
        )
        lines.append("")

    advice = _advice_items(report)
    if advice:
        lines.append("## 养护建议")
        lines.append("")
        for item in advice:
            lines.append(f"### {item.get('title') or ''}")
            lines.append("")
            lines.append(str(item.get("advice") or ""))
            lines.append("")

    lines.append("## 模型与说明")
    lines.append("")
    lines.extend(
        _md_table(
            ["项目", "内容"],
            [
                ["模型", f"{model.get('name', 'YOLOv8n')} · {model.get('version', '五类模型')}"],
                ["训练数据", model.get("dataset", "RDD2022 China_MotorBike")],
                ["运行后端", model.get("provider", "ONNX Runtime Web 1.19 · WASM")],
                [
                    "验证集指标",
                    f"mAP@50 {model.get('mAP50', 88.07)}% · mAP@50-95 {model.get('mAP50_95', 58.38)}% · "
                    f"Precision {model.get('precision', 87.94)}% · Recall {model.get('recall', 83.1)}%",
                ],
                ["应用版本", model.get("appVersion", "RoadEye v2.0")],
            ],
        )
    )
    lines.append("")
    for note in _notes(report):
        lines.append(f"- {note}")
    lines.append("")
    lines.append(f"*本报告由路眸 RoadEye 自动生成 · 报告编号 {report_id} · 检测数据与图像仅保存在本机。*")
    lines.append("")

    path.write_text("\n".join(lines), encoding="utf-8")
