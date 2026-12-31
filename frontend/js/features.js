/* 路眸 RoadEye — 批量检测、视频追踪与报告中心 */
(function () {
  "use strict";

  const R = () => window.RoadApp || {};
  const DATA = window.RoadData || {};
  const CLASSES = DATA.CLASSES || [];
  const CLASS_BY_CODE = Object.fromEntries(CLASSES.map((item) => [item.code, item]));
  const MODEL_INFO = DATA.MODEL_INFO || {};
  const MAX_BATCH_FILES = 40;
  const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
  const MAX_VIDEO_BYTES = 300 * 1024 * 1024;
  const MAX_CAMERA_SECONDS = 30;
  const VIDEO_DEFAULTS = { conf: 0.25, iou: 0.45, tracker: "bytetrack" };

  const state = {
    mode: "single",
    batch: {
      files: [],
      results: [],
      busy: false,
      analyzed: false,
      conf: 0.25,
      iou: 0.45,
    },
    video: {
      source: "upload",
      file: null,
      objectUrl: null,
      busy: false,
      result: null,
      error: null,
      conf: VIDEO_DEFAULTS.conf,
      iou: VIDEO_DEFAULTS.iou,
      tracker: VIDEO_DEFAULTS.tracker,
      cameraStream: null,
      recorder: null,
      chunks: [],
      recording: false,
      cancelRecording: false,
      cameraActive: false,
      timer: null,
      recordStartedAt: 0,
      progressTimer: null,
    },
    reports: {
      list: [],
      loaded: false,
      loading: false,
      error: null,
    },
  };

  const els = {};

  const FORMAT_META = {
    pdf: { label: "PDF", sub: "打印 / 归档", icon: "PDF" },
    docx: { label: "Word", sub: "可编辑文档", icon: "DOC" },
    xlsx: { label: "Excel", sub: "数据与图像", icon: "XLS" },
    md: { label: "Markdown", sub: "纯文本交付", icon: "MD" },
  };

  /* =========================================================
     helpers
     ========================================================= */

  function $(selector, root) {
    return (root || document).querySelector(selector);
  }

  function $$(selector, root) {
    return Array.from((root || document).querySelectorAll(selector));
  }

  function esc(value) {
    const app = R();
    if (typeof app.escapeHtml === "function") return app.escapeHtml(value);
    return String(value == null ? "" : value).replace(/[&<>"']/g, (char) => {
      switch (char) {
        case "&":
          return "&amp;";
        case "<":
          return "&lt;";
        case ">":
          return "&gt;";
        case '"':
          return "&quot;";
        default:
          return "&#39;";
      }
    });
  }

  function icon(name, className) {
    return `<svg class="${className || "icon"}" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
  }

  function toast(message, type) {
    const app = R();
    if (typeof app.toast === "function") app.toast(message, type);
  }

  function pct(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return "—";
    return `${(number * 100).toFixed(1)}%`;
  }

  function formatSeconds(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return "—";
    const minutes = Math.floor(number / 60);
    const seconds = number - minutes * 60;
    return `${String(minutes).padStart(2, "0")}:${seconds.toFixed(1).padStart(4, "0")}`;
  }

  function formatBytes(value) {
    const app = R();
    if (typeof app.formatBytes === "function") return app.formatBytes(value);
    if (!Number.isFinite(Number(value))) return "—";
    return `${(Number(value) / (1024 * 1024)).toFixed(1)} MB`;
  }

  function sleep(ms) {
    return new Promise((resolve) => window.setTimeout(resolve, ms));
  }

  function todayKey() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  }

  function setButtonBusy(button, busy, label) {
    if (!button) return;
    if (busy) {
      if (!button.dataset.idleHtml) button.dataset.idleHtml = button.innerHTML;
      button.disabled = true;
      button.classList.add("is-busy");
      button.innerHTML = `<span class="btn-spinner" aria-hidden="true"></span><span>${esc(label || "处理中…")}</span>`;
    } else {
      button.disabled = false;
      button.classList.remove("is-busy");
      if (button.dataset.idleHtml) {
        button.innerHTML = button.dataset.idleHtml;
        delete button.dataset.idleHtml;
      }
    }
  }

  async function requestJson(url, options) {
    const response = await fetch(url, options);
    let data = {};
    try {
      data = await response.json();
    } catch (error) {
      data = {};
    }
    if (!response.ok || data.ok === false) {
      const detail =
        data.error ||
        (response.status === 404
          ? "接口不存在，请使用 start_frontend.bat 或 frontend/serve.py 启动本地服务。"
          : `请求失败（HTTP ${response.status}）`);
      const error = new Error(detail);
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function classOfCode(code) {
    return CLASS_BY_CODE[code] || { code, zh: code, color: "#0f766e" };
  }

  function classOf(detection) {
    const app = R();
    return app.CLASS_BY_ID ? app.CLASS_BY_ID[detection.cls] || CLASSES[0] : CLASSES[0];
  }

  function assessRisk(detections) {
    const app = R();
    if (typeof app.assessRisk === "function") return app.assessRisk(detections);
    const damage = (detections || []).filter((item) => item.cls !== 4);
    const potholes = damage.filter((item) => item.cls === 3).length;
    const alligators = damage.filter((item) => item.cls === 2).length;
    if (potholes || (alligators && damage.length >= 3)) return { key: "high", zh: "高风险" };
    if (alligators || damage.length >= 3) return { key: "medium", zh: "中风险" };
    return { key: "low", zh: "低风险" };
  }

  function classCountsByCode(detections) {
    const counts = {};
    CLASSES.forEach((item) => {
      counts[item.code] = 0;
    });
    (detections || []).forEach((detection) => {
      const meta = classOf(detection);
      if (meta && meta.code) counts[meta.code] = (counts[meta.code] || 0) + 1;
    });
    return counts;
  }

  function detectionsSummary(detections) {
    const list = detections || [];
    const counts = classCountsByCode(list);
    const average = list.length ? list.reduce((sum, item) => sum + item.conf, 0) / list.length : 0;
    const damageKinds = CLASSES.filter((item) => item.code !== "Repair" && counts[item.code] > 0).length;
    const damageCount = list.filter((item) => classOf(item).code !== "Repair").length;
    return {
      total: list.length,
      damage_count: damageCount,
      class_counts: counts,
      class_kinds: damageKinds,
      avg_conf: Number(average.toFixed(4)),
      risk: assessRisk(list).zh,
    };
  }

  function adviceForCounts(counts) {
    return CLASSES.filter((item) => (counts[item.code] || 0) > 0).map((item) => ({
      title: `${item.code} ${item.zh}`,
      severity: item.severity || "",
      advice: item.advice || "",
    }));
  }

  function classesPayload() {
    return CLASSES.map((item) => ({
      code: item.code,
      zh: item.zh,
      color: item.color,
      advice: item.advice,
      severity: item.severity || "",
    }));
  }

  function modelPayload() {
    return {
      name: MODEL_INFO.name || "YOLOv8n",
      version: "五类模型 · v2.0",
      input: MODEL_INFO.input || "512 × 512",
      format: MODEL_INFO.format || "ONNX (opset 12)",
      provider: MODEL_INFO.provider || "ONNX Runtime Web 1.19 · WASM",
      dataset: MODEL_INFO.dataset || "RDD2022 China_MotorBike",
      mAP50: MODEL_INFO.mAP50,
      mAP50_95: MODEL_INFO.mAP50_95,
      precision: MODEL_INFO.precision,
      recall: MODEL_INFO.recall,
      appVersion: "RoadEye v2.0",
    };
  }

  function fileKey(file) {
    return `${file.webkitRelativePath || file.name}|${file.size}|${file.lastModified}`;
  }

  function isImageFile(file) {
    const typeOk = ["image/jpeg", "image/png", "image/webp"].includes(file.type);
    const extOk = /\.(jpe?g|png|webp)$/i.test(file.name || "");
    return typeOk || extOk;
  }

  /* =========================================================
     canvas drawing
     ========================================================= */

  function roundRect(ctx, x, y, width, height, radius) {
    const r = Math.min(radius, width / 2, height / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + width, y, x + width, y + height, r);
    ctx.arcTo(x + width, y + height, x, y + height, r);
    ctx.arcTo(x, y + height, x, y, r);
    ctx.arcTo(x, y, x + width, y, r);
    ctx.closePath();
  }

  function drawAnnotatedCanvas(imageEl, detections, options) {
    const opts = options || {};
    const sourceWidth = imageEl.naturalWidth || imageEl.width || 1;
    const sourceHeight = imageEl.naturalHeight || imageEl.height || 1;
    const maxSide = opts.maxSide || 1000;
    const scale = Math.min(1, maxSide / Math.max(sourceWidth, sourceHeight));
    const width = Math.max(1, Math.round(sourceWidth * scale));
    const height = Math.max(1, Math.round(sourceHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#f4f0e7";
    ctx.fillRect(0, 0, width, height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(imageEl, 0, 0, width, height);

    const lineWidth = Math.max(2, Math.round(Math.min(width, height) * 0.004));
    const fontSize = Math.max(11, Math.round(Math.min(width, height) * 0.019));
    [...(detections || [])].reverse().forEach((detection) => {
      const meta = classOf(detection);
      const x = detection.box[0] * width;
      const y = detection.box[1] * height;
      const w = (detection.box[2] - detection.box[0]) * width;
      const h = (detection.box[3] - detection.box[1]) * height;
      ctx.strokeStyle = meta.color;
      ctx.lineWidth = lineWidth;
      ctx.strokeRect(x, y, w, h);

      const label = `${meta.code} ${Math.round(detection.conf * 100)}%`;
      ctx.font = `600 ${fontSize}px "Microsoft YaHei", "Segoe UI", sans-serif`;
      ctx.textBaseline = "middle";
      const textWidth = ctx.measureText(label).width;
      const padX = fontSize * 0.38;
      const padY = fontSize * 0.22;
      const labelWidth = textWidth + padX * 2;
      const labelHeight = fontSize + padY * 2;
      let labelX = x;
      let labelY = y - labelHeight - lineWidth;
      if (labelY < 0) labelY = y + lineWidth;
      if (labelX + labelWidth > width) labelX = Math.max(0, width - labelWidth);
      if (labelX < 0) labelX = 0;
      ctx.fillStyle = "rgba(255, 255, 255, 0.94)";
      roundRect(ctx, labelX, labelY, labelWidth, labelHeight, fontSize * 0.28);
      ctx.fill();
      ctx.strokeStyle = meta.color;
      ctx.lineWidth = Math.max(1, lineWidth * 0.65);
      roundRect(ctx, labelX, labelY, labelWidth, labelHeight, fontSize * 0.28);
      ctx.stroke();
      ctx.fillStyle = "#14262b";
      ctx.fillText(label, labelX + padX, labelY + labelHeight / 2);
    });

    if (opts.watermark) {
      const text = "RoadEye · YOLOv8n";
      const size = Math.max(9, Math.round(Math.min(width, height) * 0.017));
      ctx.font = `600 ${size}px "Segoe UI", "Microsoft YaHei", sans-serif`;
      const textWidth = ctx.measureText(text).width;
      const padX = size * 0.55;
      const boxW = textWidth + padX * 2;
      const boxH = size * 1.9;
      const bx = width - boxW - 9;
      const by = height - boxH - 9;
      ctx.fillStyle = "rgba(255, 255, 255, 0.9)";
      roundRect(ctx, bx, by, boxW, boxH, boxH / 2);
      ctx.fill();
      ctx.fillStyle = "#14262b";
      ctx.textBaseline = "middle";
      ctx.fillText(text, bx + padX, by + boxH / 2);
    }
    return canvas;
  }

  function imageToDataUrl(imageEl, options) {
    const opts = options || {};
    const sourceWidth = imageEl.naturalWidth || imageEl.width || 1;
    const sourceHeight = imageEl.naturalHeight || imageEl.height || 1;
    const maxSide = opts.maxSide || 1000;
    const scale = Math.min(1, maxSide / Math.max(sourceWidth, sourceHeight));
    const width = Math.max(1, Math.round(sourceWidth * scale));
    const height = Math.max(1, Math.round(sourceHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#f4f0e7";
    ctx.fillRect(0, 0, width, height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(imageEl, 0, 0, width, height);
    return canvas.toDataURL("image/jpeg", opts.quality || 0.84);
  }

  /* =========================================================
     report dialog
     ========================================================= */

  function reportSummaryTags(report) {
    const summary = report.summary || {};
    if (report.type === "video") {
      return [
        `独立病害 ${summary.damage_tracks != null ? summary.damage_tracks : 0} 处`,
        `轨迹 ${summary.unique_tracks != null ? summary.unique_tracks : 0} 条`,
        `时长 ${formatSeconds(summary.duration)}`,
        `追踪器 ${report.params && report.params.trackerLabel ? report.params.trackerLabel : "ByteTrack"}`,
      ];
    }
    if (report.type === "batch") {
      return [
        `图像 ${summary.image_count != null ? summary.image_count : 0} 张`,
        `检出 ${summary.total != null ? summary.total : 0} 处`,
        `风险 ${summary.risk || "—"}`,
        `平均置信度 ${pct(summary.avg_conf)}`,
      ];
    }
    return [
      `检出 ${summary.total != null ? summary.total : 0} 处`,
      `风险 ${summary.risk || "—"}`,
      `平均置信度 ${pct(summary.avg_conf)}`,
    ];
  }

  function showReportDialog(report) {
    if (!els.reportDialog) return;
    els.reportDialogNumber.textContent = `${report.id}  ·  ${report.typeLabel || ""}  ·  ${report.typeLabel ? report.createdAtText || "" : ""}`;
    els.reportDialogSummary.innerHTML = reportSummaryTags(report)
      .map((text) => `<span>${esc(text)}</span>`)
      .join("");
    const formats = report.formats || [];
    els.reportDialogFormats.innerHTML = ["pdf", "docx", "xlsx", "md"]
      .map((fmt) => {
        const meta = FORMAT_META[fmt];
        if (!formats.includes(fmt)) {
          return `<div class="report-format-card is-unavailable"><span class="format-icon">${esc(meta.icon)}</span><strong>${esc(meta.label)}</strong><span>生成失败</span></div>`;
        }
        return `<a class="report-format-card" href="/api/reports/${encodeURIComponent(report.id)}/download?format=${fmt}" download>
          <span class="format-icon">${esc(meta.icon)}</span>
          <strong>${esc(meta.label)}</strong>
          <span>${esc(meta.sub)}</span>
        </a>`;
      })
      .join("");
    const errors = report.generationErrors || {};
    const errorKeys = Object.keys(errors);
    if (errorKeys.length) {
      els.reportDialogNote.classList.add("is-error");
      els.reportDialogNote.textContent = `部分格式生成失败：${errorKeys.join("、")}。可重新生成或检查服务端依赖。`;
    } else {
      els.reportDialogNote.classList.remove("is-error");
      els.reportDialogNote.textContent = "报告已自动编号并保存到「报告中心」，可随时重新下载。";
    }
    if (typeof els.reportDialog.showModal === "function") els.reportDialog.showModal();
  }

  function closeReportDialog() {
    if (els.reportDialog && els.reportDialog.open) els.reportDialog.close();
  }

  async function createReport(payload, button, busyLabel) {
    setButtonBusy(button, true, busyLabel || "正在归档报告…");
    try {
      const data = await requestJson("/api/reports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      showReportDialog(data.report);
      await refreshReports(true);
      toast("检测报告已生成并归档", "success");
      return data.report;
    } catch (error) {
      console.error(error);
      toast(`报告生成失败：${error.message}`, "error");
      return null;
    } finally {
      setButtonBusy(button, false);
    }
  }

  /* =========================================================
     single report
     ========================================================= */

  async function singleReportPayload() {
    const app = R();
    const current = app.state && app.state.currentImage;
    const detections = app.state && Array.isArray(app.state.detections) ? app.state.detections : null;
    if (!current || !detections) {
      throw new Error("请先完成一张图像的检测，再生成报告");
    }
    let imageEl = current.el;
    if (!imageEl) imageEl = await app.loadImageElement(current.src);
    const original = imageToDataUrl(imageEl, { maxSide: 1100, quality: 0.82 });
    const annotated = drawAnnotatedCanvas(imageEl, detections, { maxSide: 1100, watermark: true }).toDataURL("image/jpeg", 0.84);
    const summary = detectionsSummary(detections);
    const payloadDetections = detections.map((item) => {
      const meta = classOf(item);
      return {
        image: current.name || "当前图像",
        class: meta.code,
        classZh: meta.zh,
        conf: item.conf,
        box: item.box,
      };
    });
    const params = app.state.settings || { conf: 0.25, iou: 0.45 };
    return {
      type: "single",
      title: `${current.name || "道路图像"} 检测报告`,
      source_name: current.name || "当前图像",
      images: [
        {
          name: current.name || "当前图像",
          caption: `${current.name || "当前图像"} · ${summary.total} 处目标 · ${summary.risk}`,
          original,
          annotated,
        },
      ],
      detections: payloadDetections,
      summary,
      advice: adviceForCounts(summary.class_counts),
      classes: classesPayload(),
      params: { conf: params.conf, iou: params.iou },
      model: modelPayload(),
      notes: [
        "风险等级与养护建议为基于检出类型与数量的启发式参考，并非正式道路养护评定结论。",
        "检测结果受图像质量、拍摄角度、光照和模型精度影响，请结合现场复核综合判断。",
      ],
    };
  }

  async function handleSingleReport() {
    const button = els.singleReportBtn;
    if (!button || button.disabled) return;
    try {
      setButtonBusy(button, true, "正在生成报告…");
      const payload = await singleReportPayload();
      await createReport(payload, button, "正在归档报告…");
    } catch (error) {
      console.error(error);
      toast(error.message || "无法生成报告", "error");
      setButtonBusy(button, false);
    }
  }

  /* =========================================================
     batch
     ========================================================= */

  function batchFileResult(key) {
    return state.batch.results.find((item) => item.key === key) || null;
  }

  function updateBatchRange(input, output, key) {
    const value = Number(input.value);
    state.batch[key] = value;
    if (output) output.textContent = value.toFixed(2);
    const min = Number(input.min);
    const max = Number(input.max);
    const percent = ((value - min) / (max - min)) * 100;
    input.style.setProperty("--range-pct", `${percent}%`);
  }

  function resetBatchResults() {
    state.batch.results = [];
    state.batch.analyzed = false;
    if (els.batchResultsPanel) els.batchResultsPanel.hidden = true;
    renderBatchSummary();
    renderBatchTable();
    updateBatchButton();
  }

  function addBatchFiles(fileList) {
    if (state.batch.busy) {
      toast("批量检测进行中，请稍候", "info");
      return;
    }
    const candidates = Array.from(fileList || []);
    if (!candidates.length) return;
    let added = 0;
    let skippedType = 0;
    let skippedSize = 0;
    let skippedDup = 0;
    const existing = new Set(state.batch.files.map((item) => item.key));
    candidates.forEach((file) => {
      if (state.batch.files.length >= MAX_BATCH_FILES) return;
      if (!isImageFile(file)) {
        skippedType += 1;
        return;
      }
      if (file.size > MAX_IMAGE_BYTES) {
        skippedSize += 1;
        return;
      }
      const key = fileKey(file);
      if (existing.has(key)) {
        skippedDup += 1;
        return;
      }
      existing.add(key);
      state.batch.files.push({
        key,
        name: file.webkitRelativePath || file.name || "未命名图像",
        displayName: file.name || "未命名图像",
        file,
        url: URL.createObjectURL(file),
      });
      added += 1;
    });
    if (state.batch.files.length > MAX_BATCH_FILES) {
      toast(`批量检测最多支持 ${MAX_BATCH_FILES} 张图像，超出部分未加入`, "info");
    }
    if (skippedType) toast(`已跳过 ${skippedType} 个非图像文件`, "info");
    if (skippedSize) toast(`已跳过 ${skippedSize} 张超过 20 MB 的图像`, "info");
    if (skippedDup) toast(`已跳过 ${skippedDup} 张重复图像`, "info");
    if (added) {
      resetBatchResults();
      renderBatchPreview();
      toast(`已加入 ${added} 张图像`, "success");
    }
  }

  function removeBatchFile(key) {
    if (state.batch.busy) {
      toast("批量检测进行中，请稍候", "info");
      return;
    }
    const index = state.batch.files.findIndex((item) => item.key === key);
    if (index < 0) return;
    const [removed] = state.batch.files.splice(index, 1);
    if (removed && removed.url) URL.revokeObjectURL(removed.url);
    resetBatchResults();
    renderBatchPreview();
  }

  function clearBatchFiles() {
    if (state.batch.busy) {
      toast("批量检测进行中，请稍候", "info");
      return;
    }
    state.batch.files.forEach((item) => {
      if (item.url) URL.revokeObjectURL(item.url);
    });
    state.batch.files = [];
    resetBatchResults();
    renderBatchPreview();
  }

  function updateBatchButton() {
    if (!els.batchDetectBtn) return;
    const ready = state.batch.files.length > 0 && !state.batch.busy;
    els.batchDetectBtn.disabled = !ready;
    const label = els.batchDetectBtnLabel;
    if (label) {
      label.textContent = state.batch.busy
        ? "批量检测中…"
        : state.batch.analyzed
          ? "重新批量检测"
          : "开始批量检测";
    }
    if (els.batchDetectSpinner) els.batchDetectSpinner.hidden = !state.batch.busy;
    if (els.batchClearBtn) els.batchClearBtn.hidden = !state.batch.files.length || state.batch.busy;
  }

  function renderBatchPreview() {
    if (!els.batchPreviewGrid) return;
    const selected = state.batch.files;
    const totalBytes = selected.reduce((sum, item) => sum + (item.file ? item.file.size : 0), 0);
    if (els.batchSelectedSummary) {
      els.batchSelectedSummary.textContent = selected.length
        ? `已选择 ${selected.length} 张图像 · ${formatBytes(totalBytes)}`
        : "尚未选择图像";
    }
    els.batchPreviewGrid.innerHTML = selected
      .map((item) => {
        const result = batchFileResult(item.key);
        let badge = "待分析";
        let className = "";
        if (result) {
          if (result.error) {
            badge = "失败";
            className = " is-error";
          } else {
            badge = `${result.total} 处`;
            className = " is-done";
          }
        } else if (state.batch.busy) {
          badge = "等待中";
        }
        return `<div class="batch-preview-item">
          <img src="${esc(item.url)}" alt="${esc(item.displayName)}" loading="lazy">
          <button type="button" class="batch-thumb-remove" data-batch-remove="${esc(item.key)}" aria-label="移除 ${esc(item.displayName)}" title="移除">×</button>
          <span class="batch-thumb-badge${className}" title="${esc(item.name)}">${esc(badge)}</span>
        </div>`;
      })
      .join("");
    updateBatchButton();
  }

  function renderBatchSummary() {
    if (!els.batchSummaryBody) return;
    const results = state.batch.results.filter((item) => !item.error);
    if (!results.length) {
      const busy = state.batch.busy;
      els.batchSummaryBody.innerHTML = `<div class="batch-summary-empty">
        <span class="batch-summary-empty-icon">${icon(busy ? "layers" : "chart")}</span>
        <strong style="color:#17272c;font-size:13px">${busy ? "正在逐张分析图像…" : "等待批量检测"}</strong>
        <span>${busy ? "结果会在这里实时汇总，分析完成后可生成 PDF / Excel 批量报告。" : "选择多张道路图像或整个文件夹后开始检测。这里会汇总检出目标、类别分布与风险统计。"}</span>
      </div>`;
      if (els.batchSummaryBadge) els.batchSummaryBadge.textContent = busy ? "分析中" : "等待检测";
      return;
    }
    const totalDetections = results.reduce((sum, item) => sum + item.total, 0);
    const imagesWithDamage = results.filter((item) => item.detections.some((d) => classOf(d).code !== "Repair")).length;
    const allDetections = results.flatMap((item) => item.detections);
    const avg = allDetections.length ? allDetections.reduce((sum, item) => sum + item.conf, 0) / allDetections.length : 0;
    const counts = {};
    CLASSES.forEach((item) => {
      counts[item.code] = 0;
    });
    allDetections.forEach((item) => {
      const code = classOf(item).code;
      counts[code] = (counts[code] || 0) + 1;
    });
    const maxCount = Math.max(1, ...Object.values(counts));
    const high = results.filter((item) => item.risk.key === "high").length;
    const medium = results.filter((item) => item.risk.key === "medium").length;
    const low = results.filter((item) => item.risk.key === "low").length;
    const failed = state.batch.results.length - results.length;
    els.batchSummaryBody.innerHTML = `
      <div class="batch-mini-stats">
        <div class="batch-mini-stat"><span>已完成图像</span><strong>${results.length}<small> / ${state.batch.files.length} 张</small></strong></div>
        <div class="batch-mini-stat"><span>检出目标</span><strong>${totalDetections}<small> 处</small></strong></div>
        <div class="batch-mini-stat"><span>含病害图像</span><strong>${imagesWithDamage}<small> 张</small></strong></div>
        <div class="batch-mini-stat"><span>平均置信度</span><strong>${pct(avg)}</strong></div>
      </div>
      <div class="batch-class-dist">
        ${CLASSES.map((item) => {
          const count = counts[item.code] || 0;
          return `<div class="batch-class-row">
            <span>${esc(item.code)} ${esc(item.zh)}</span>
            <span class="batch-class-bar"><i style="width:${(count / maxCount) * 100}%;--bar-color:${esc(item.color)}"></i></span>
            <b>${count}</b>
          </div>`;
        }).join("")}
      </div>
      <div class="video-result-meta">
        <span class="risk-pill risk-high">高风险 ${high}</span>
        <span class="risk-pill risk-medium">中风险 ${medium}</span>
        <span class="risk-pill risk-low">低风险 ${low}</span>
        ${failed ? `<span class="risk-pill" style="border-color:#fca5a5;background:#fef2f2;color:#b91c1c">失败 ${failed}</span>` : ""}
      </div>
    `;
    if (els.batchSummaryBadge) {
      els.batchSummaryBadge.textContent = state.batch.busy ? "分析中" : `完成 ${results.length} 张`;
    }
  }

  function riskPill(risk) {
    const key = risk && risk.key ? risk.key : "low";
    const zh = risk && risk.zh ? risk.zh : "低风险";
    return `<span class="risk-pill risk-${esc(key)}">${esc(zh)}</span>`;
  }

  function renderBatchTable() {
    if (!els.batchTableBody) return;
    const results = state.batch.results;
    const available = results.filter((item) => !item.error);
    if (!results.length) {
      if (els.batchResultsPanel) els.batchResultsPanel.hidden = true;
      if (els.batchTableCount) els.batchTableCount.textContent = "0";
      return;
    }
    if (els.batchResultsPanel) els.batchResultsPanel.hidden = false;
    if (els.batchTableCount) els.batchTableCount.textContent = String(results.length);
    els.batchTableBody.innerHTML = results
      .map((result, index) => {
        const file = state.batch.files.find((item) => item.key === result.key);
        const name = file ? file.name : result.name || "未命名图像";
        if (result.error) {
          return `<tr>
            <td>${index + 1}</td>
            <td><div class="batch-file-cell"><strong title="${esc(name)}">${esc(name)}</strong></div></td>
            <td colspan="5"><span class="risk-pill risk-high">分析失败：${esc(result.error)}</span></td>
          </tr>`;
        }
        const tags = CLASSES.filter((item) => result.classCounts[item.code] > 0)
          .map(
            (item) =>
              `<span class="batch-class-tag" style="color:${esc(item.color)}"><i></i>${esc(item.code)} ×${result.classCounts[item.code]}</span>`
          )
          .join("");
        const previewSrc = result.annotated || (file && file.url) || "";
        return `<tr>
          <td>${index + 1}</td>
          <td><div class="batch-file-cell">
            <img src="${esc((file && file.url) || result.annotated || "")}" alt="${esc(name)}" loading="lazy">
            <div><strong title="${esc(name)}">${esc(name)}</strong><span>${result.width} × ${result.height} · ${result.durationMs ? Math.round(result.durationMs) + " ms" : ""}</span></div>
          </div></td>
          <td><strong style="color:#17272c">${result.total}</strong></td>
          <td><div class="batch-class-tags">${tags || '<span class="batch-class-tag">未检出</span>'}</div></td>
          <td>${pct(result.average)}</td>
          <td>${riskPill(result.risk)}</td>
          <td><button type="button" class="batch-thumb-btn" data-batch-preview="${esc(result.key)}" title="查看标注预览" aria-label="查看 ${esc(name)} 的标注预览"><img src="${esc(previewSrc)}" alt="${esc(name)} 标注预览" loading="lazy"></button></td>
        </tr>`;
      })
      .join("");
    if (els.batchTableNote) {
      els.batchTableNote.textContent = `已完成 ${available.length}/${state.batch.files.length} 张 · 置信度 ${state.batch.conf.toFixed(2)} · NMS IoU ${state.batch.iou.toFixed(2)}`;
    }
    updateBatchExports();
  }

  function updateBatchExports() {
    const ok = state.batch.results.some((item) => !item.error) && !state.batch.busy;
    [els.batchExportCsvBtn, els.batchExportZipBtn, els.batchReportBtn].forEach((button) => {
      if (button) button.disabled = !ok;
    });
  }

  function setBatchProgress(progress, label) {
    if (!els.batchProgress) return;
    els.batchProgress.hidden = false;
    const value = Math.max(0, Math.min(1, progress));
    if (els.batchProgressBar) els.batchProgressBar.style.width = `${Math.round(value * 100)}%`;
    if (els.batchProgressValue) els.batchProgressValue.textContent = `${Math.round(value * 100)}%`;
    if (els.batchProgressLabel) els.batchProgressLabel.textContent = label || "正在检测…";
  }

  async function startBatchDetection() {
    if (state.batch.busy) return;
    if (!state.batch.files.length) {
      toast("请先选择要检测的图像", "info");
      return;
    }
    state.batch.busy = true;
    state.batch.analyzed = false;
    state.batch.results = [];
    updateBatchButton();
    updateBatchExports();
    if (els.batchResultsPanel) els.batchResultsPanel.hidden = true;
    renderBatchPreview();
    setBatchProgress(0.02, "正在准备检测模型…");
    renderBatchSummary();
    try {
      await R().waitForDetector(150000);
    } catch (error) {
      state.batch.busy = false;
      updateBatchButton();
      if (els.batchProgress) els.batchProgress.hidden = true;
      toast(error.message || "检测模型加载失败", "error");
      renderBatchSummary();
      return;
    }
    const detector = R().getDetector();
    const total = state.batch.files.length;
    for (let index = 0; index < total; index += 1) {
      const item = state.batch.files[index];
      setBatchProgress(0.05 + (index / total) * 0.9, `正在分析 ${index + 1}/${total}：${item.displayName}`);
      if (els.batchSummaryBadge) els.batchSummaryBadge.textContent = `分析中 ${index + 1}/${total}`;
      try {
        const imageEl = await R().loadImageElement(item.url);
        const result = await detector.detect(imageEl, { conf: state.batch.conf, iou: state.batch.iou });
        const detections = result.detections || [];
        const summary = detectionsSummary(detections);
        const annotated = drawAnnotatedCanvas(imageEl, detections, { maxSide: 960, watermark: true }).toDataURL("image/jpeg", 0.84);
        state.batch.results.push({
          key: item.key,
          name: item.name,
          width: result.imageWidth || imageEl.naturalWidth || 0,
          height: result.imageHeight || imageEl.naturalHeight || 0,
          detections,
          classCounts: summary.class_counts,
          total: summary.total,
          average: summary.avg_conf,
          risk: assessRisk(detections),
          durationMs: result.durationMs || 0,
          annotated,
          original: item.url,
          error: null,
        });
      } catch (error) {
        console.error(error);
        state.batch.results.push({
          key: item.key,
          name: item.name,
          error: error && error.message ? error.message : "检测失败",
        });
      }
      renderBatchPreview();
      renderBatchSummary();
      renderBatchTable();
      await sleep(20);
    }
    state.batch.busy = false;
    state.batch.analyzed = true;
    updateBatchButton();
    updateBatchExports();
    setBatchProgress(1, `批量检测完成 · ${state.batch.results.filter((item) => !item.error).length}/${total} 张`);
    renderBatchPreview();
    renderBatchSummary();
    renderBatchTable();
    updateBatchButton();
    window.setTimeout(() => {
      if (els.batchProgress && !state.batch.busy) els.batchProgress.hidden = true;
    }, 1800);
    const failed = state.batch.results.filter((item) => item.error).length;
    toast(failed ? `批量检测完成，${failed} 张失败` : `批量检测完成，共 ${total} 张`, failed ? "info" : "success");
  }

  function batchCsv() {
    const headers = ["序号", "图像", "检出总数", "D00", "D10", "D20", "D40", "Repair", "平均置信度", "风险", "耗时(ms)"];
    const escape = (value) => {
      const text = String(value == null ? "" : value);
      return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    const lines = [headers.join(",")];
    state.batch.results.forEach((result, index) => {
      if (result.error) {
        lines.push([index + 1, result.name, "", "", "", "", "", "", "", `检测失败：${result.error}`, ""].map(escape).join(","));
        return;
      }
      lines.push(
        [
          index + 1,
          result.name,
          result.total,
          result.classCounts.D00 || 0,
          result.classCounts.D10 || 0,
          result.classCounts.D20 || 0,
          result.classCounts.D40 || 0,
          result.classCounts.Repair || 0,
          pct(result.average),
          result.risk.zh,
          result.durationMs ? Math.round(result.durationMs) : "",
        ]
          .map(escape)
          .join(",")
      );
    });
    return `\uFEFF${lines.join("\r\n")}\r\n`;
  }

  function exportBatchCsv() {
    const ok = state.batch.results.filter((item) => !item.error);
    if (!ok.length) {
      toast("暂无可导出的检测结果", "info");
      return;
    }
    const stamp = R().formatFileStamp ? R().formatFileStamp() : Date.now();
    const blob = new Blob([batchCsv()], { type: "text/csv;charset=utf-8" });
    R().downloadBlob(blob, `batch-summary-${stamp}.csv`);
    toast("批量汇总表 CSV 已导出", "success");
  }

  // -------- minimal ZIP (store, UTF-8 names) --------

  let crcTable = null;

  function crc32(bytes) {
    if (!crcTable) {
      crcTable = new Uint32Array(256);
      for (let n = 0; n < 256; n += 1) {
        let c = n;
        for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        crcTable[n] = c >>> 0;
      }
    }
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i += 1) crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  }

  function dataUrlBytes(dataUrl) {
    const parts = String(dataUrl || "").split(",");
    if (parts.length < 2) return new Uint8Array();
    const binary = atob(parts[1]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  function buildZip(entries) {
    const encoder = new TextEncoder();
    const chunks = [];
    const central = [];
    let offset = 0;
    const now = new Date();
    const dosTime = ((now.getHours() & 0x1f) << 11) | ((now.getMinutes() & 0x3f) << 5) | ((now.getSeconds() >> 1) & 0x1f);
    const dosDate = (((now.getFullYear() - 1980) & 0x7f) << 9) | (((now.getMonth() + 1) & 0x0f) << 5) | (now.getDate() & 0x1f);
    entries.forEach((entry) => {
      const nameBytes = encoder.encode(entry.name);
      const data = entry.data;
      const crc = crc32(data);
      const local = new Uint8Array(30 + nameBytes.length);
      const lv = new DataView(local.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true);
      lv.setUint16(8, 0, true);
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, data.length, true);
      lv.setUint32(22, data.length, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      local.set(nameBytes, 30);
      chunks.push(local, data);

      const centralHeader = new Uint8Array(46 + nameBytes.length);
      const cv = new DataView(centralHeader.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, dosTime, true);
      cv.setUint16(14, dosDate, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, data.length, true);
      cv.setUint32(24, data.length, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      centralHeader.set(nameBytes, 46);
      central.push(centralHeader);
      offset += local.length + data.length;
    });
    const centralSize = central.reduce((sum, item) => sum + item.length, 0);
    const end = new Uint8Array(22);
    const ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);
    return new Blob([...chunks, ...central, end], { type: "application/zip" });
  }

  function exportBatchZip() {
    const ok = state.batch.results.filter((item) => !item.error && item.annotated);
    if (!ok.length) {
      toast("暂无可打包的标注图像", "info");
      return;
    }
    const entries = ok.map((result, index) => ({
      name: `${String(index + 1).padStart(2, "0")}-${String(result.name || "road-image")
        .replace(/[\\/:*?"<>|]+/g, "_")
        .replace(/\.[^.]+$/, "")}.jpg`,
      data: dataUrlBytes(result.annotated),
    }));
    const blob = buildZip(entries);
    const stamp = R().formatFileStamp ? R().formatFileStamp() : Date.now();
    R().downloadBlob(blob, `batch-annotated-${stamp}.zip`);
    toast(`已打包 ${entries.length} 张标注图`, "success");
  }

  function batchReportPayload() {
    const results = state.batch.results.filter((item) => !item.error);
    if (!results.length) throw new Error("暂无可生成报告的检测结果");
    const allDetections = results.flatMap((item) =>
      item.detections.map((detection) => {
        const meta = classOf(detection);
        return {
          image: item.name,
          class: meta.code,
          classZh: meta.zh,
          conf: detection.conf,
          box: detection.box,
        };
      })
    );
    const counts = {};
    CLASSES.forEach((item) => {
      counts[item.code] = 0;
    });
    allDetections.forEach((item) => {
      counts[item.class] = (counts[item.class] || 0) + 1;
    });
    const total = allDetections.length;
    const avg = total ? allDetections.reduce((sum, item) => sum + item.conf, 0) / total : 0;
    const imagesWithDamage = results.filter((item) => item.detections.some((d) => classOf(d).code !== "Repair")).length;
    const high = results.some((item) => item.risk.key === "high");
    const medium = results.some((item) => item.risk.key === "medium");
    return {
      type: "batch",
      title: `批量道路病害检测报告（${results.length} 张）`,
      source_name: `${results.length} 张图像`,
      images: results.map((item) => ({
        name: item.name,
        caption: `${item.name} · ${item.total} 处 · ${item.risk.zh}`,
        annotated: item.annotated,
      })),
      detections: allDetections,
      perImage: results.map((item) => {
        const tags = CLASSES.filter((cls) => item.classCounts[cls.code] > 0).map((cls) => `${cls.code}×${item.classCounts[cls.code]}`);
        return {
          name: item.name,
          total: item.total,
          classesText: tags.join(" ") || "—",
          avgConf: item.average,
          risk: item.risk.zh,
        };
      }),
      summary: {
        image_count: results.length,
        total,
        images_with_damage: imagesWithDamage,
        class_counts: counts,
        class_kinds: CLASSES.filter((item) => item.code !== "Repair" && counts[item.code] > 0).length,
        avg_conf: Number(avg.toFixed(4)),
        risk: high ? "高风险" : medium ? "中风险" : "低风险",
      },
      advice: adviceForCounts(counts),
      classes: classesPayload(),
      params: { conf: state.batch.conf, iou: state.batch.iou },
      model: modelPayload(),
      notes: [
        "批量报告中的图像为标注结果；检测明细与各类别统计见对应章节。",
        "风险等级与养护建议为基于检出类型与数量的启发式参考，并非正式道路养护评定结论。",
      ],
    };
  }

  async function handleBatchReport() {
    const button = els.batchReportBtn;
    if (!button || button.disabled) return;
    try {
      const payload = batchReportPayload();
      await createReport(payload, button, "正在生成批量报告…");
    } catch (error) {
      console.error(error);
      toast(error.message || "无法生成批量报告", "error");
    }
  }

  function openImagePreview(title, meta, src) {
    if (!els.imagePreviewDialog) return;
    els.imagePreviewTitle.textContent = title || "标注结果预览";
    els.imagePreviewMeta.textContent = meta || "";
    els.imagePreviewImg.src = src;
    if (typeof els.imagePreviewDialog.showModal === "function") els.imagePreviewDialog.showModal();
  }

  function closeImagePreview() {
    if (els.imagePreviewDialog && els.imagePreviewDialog.open) els.imagePreviewDialog.close();
  }

  /* =========================================================
     video
     ========================================================= */

  function updateVideoRange(input, output, key) {
    const value = Number(input.value);
    state.video[key] = value;
    if (output) output.textContent = value.toFixed(2);
    const min = Number(input.min);
    const max = Number(input.max);
    const percent = ((value - min) / (max - min)) * 100;
    input.style.setProperty("--range-pct", `${percent}%`);
  }

  function syncVideoParamsUI() {
    if (!els.videoConfRange) return;
    els.videoConfRange.value = String(state.video.conf);
    els.videoIouRange.value = String(state.video.iou);
    els.videoTrackerSelect.value = state.video.tracker;
    updateVideoRange(els.videoConfRange, els.videoConfValue, "conf");
    updateVideoRange(els.videoIouRange, els.videoIouValue, "iou");
  }

  function updateVideoButton() {
    if (!els.videoDetectBtn) return;
    const ready = Boolean(state.video.file) && !state.video.busy;
    els.videoDetectBtn.disabled = !ready;
    if (els.videoDetectBtnLabel) {
      els.videoDetectBtnLabel.textContent = state.video.busy ? "逐帧追踪中…" : state.video.result ? "重新逐帧追踪" : "开始逐帧追踪";
    }
    if (els.videoDetectSpinner) els.videoDetectSpinner.hidden = !state.video.busy;
  }

  function setVideoProgress(progress, label) {
    if (els.videoProgress) els.videoProgress.hidden = false;
    const value = Math.max(0, Math.min(1, Number(progress) || 0));
    if (els.videoProgressBar) els.videoProgressBar.value = value;
    if (els.videoProgressValue) els.videoProgressValue.textContent = `${Math.round(value * 100)}%`;
    if (els.videoProgressLabel) els.videoProgressLabel.textContent = label || "正在处理视频…";
  }

  function resetVideoResult() {
    state.video.result = null;
    state.video.error = null;
    if (els.videoTracksPanel) els.videoTracksPanel.hidden = true;
    if (els.videoResultBadge) els.videoResultBadge.textContent = "等待分析";
    renderVideoResult();
  }

  function renderVideoEmpty(errorMessage) {
    if (!els.videoResultBody) return;
    els.videoResultBody.innerHTML = `<div class="video-empty">
      <span class="video-empty-icon">${icon(errorMessage ? "alert" : "video")}</span>
      <strong>${errorMessage ? "视频追踪未完成" : "等待视频分析"}</strong>
      <p>${errorMessage ? esc(errorMessage) : "上传一段巡检视频，或使用摄像头录制。开始后会逐帧检测，使用 ByteTrack / BoT-SORT 分配 Track ID，并统计独立病害、出现时间与运动轨迹。"}</p>
      ${errorMessage ? `<button type="button" class="btn btn-ghost btn-sm" id="video-retry-btn">重试分析</button>` : ""}
    </div>`;
    if (els.videoResultBadge) els.videoResultBadge.textContent = errorMessage ? "分析失败" : state.video.file ? "待分析" : "等待分析";
  }

  function sparkline(points, color) {
    if (!Array.isArray(points) || points.length < 2) return `<span style="color:#a8b3b5">—</span>`;
    const width = 74;
    const height = 26;
    const pad = 3;
    const xs = points.map((point) => Number(point[1]) || 0);
    const ys = points.map((point) => Number(point[2]) || 0);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const sx = maxX - minX < 1e-6 ? width / 2 : (x) => pad + ((x - minX) / (maxX - minX)) * (width - pad * 2);
    const sy = maxY - minY < 1e-6 ? height / 2 : (y) => height - pad - ((y - minY) / (maxY - minY)) * (height - pad * 2);
    const polyline = points.map((point) => `${sx(Number(point[1]) || 0).toFixed(1)},${sy(Number(point[2]) || 0).toFixed(1)}`).join(" ");
    return `<svg class="track-sparkline" viewBox="0 0 ${width} ${height}" role="img" aria-label="轨迹缩略图"><polyline points="${polyline}" fill="none" stroke="${esc(color || "#0f766e")}" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/><circle cx="${sx(Number(points[0][1]) || 0).toFixed(1)}" cy="${sy(Number(points[0][2]) || 0).toFixed(1)}" r="2" fill="#fff" stroke="${esc(color || "#0f766e")}" stroke-width="1.4"/></svg>`;
  }

  function renderVideoTracks(result) {
    if (!els.videoTracksPanel) return;
    els.videoTracksPanel.hidden = false;
    if (els.videoTrackCount) {
      els.videoTrackCount.textContent = `${result.tracks.length} 条轨迹 · 独立病害 ${result.summary.damage_tracks} 处`;
    }
    if (els.videoTrajectoryMap) {
      els.videoTrajectoryMap.innerHTML = result.trajectory && result.trajectory.svg
        ? result.trajectory.svg
        : `<img src="${esc(result.trajectory ? result.trajectory.url : "")}" alt="轨迹总览">`;
    }
    if (els.videoTrackRows) {
      if (!result.tracks.length) {
        els.videoTrackRows.innerHTML = `<tr><td colspan="7" style="text-align:center;color:#758287;padding:24px">本段视频未形成稳定轨迹。</td></tr>`;
      } else {
        els.videoTrackRows.innerHTML = result.tracks
          .map((track) => {
            const meta = classOfCode(track.class);
            return `<tr>
              <td><span class="track-id">#${track.id}</span></td>
              <td><span class="track-class" style="color:${esc(meta.color || "#0f766e")}"><i></i>${esc(track.class)} ${esc(track.classZh)}</span></td>
              <td>${formatSeconds(track.firstSeen)}</td>
              <td>${formatSeconds(track.duration)}</td>
              <td>${track.hits}</td>
              <td>${pct(track.avgConf)}</td>
              <td>${sparkline(track.points, meta.color)}</td>
            </tr>`;
          })
          .join("");
      }
    }
  }

  function renderVideoResult() {
    if (!els.videoResultBody) return;
    const result = state.video.result;
    updateVideoButton();
    if (!result) {
      renderVideoEmpty(state.video.error);
      return;
    }
    const summary = result.summary || {};
    const keyframes = result.keyframes || [];
    if (els.videoResultBadge) {
      els.videoResultBadge.textContent = `已完成 · ${result.params && result.params.trackerLabel ? result.params.trackerLabel : "ByteTrack"}`;
    }
    els.videoResultBody.innerHTML = `
      <div class="video-player-wrap">
        <video controls playsinline preload="metadata" poster="${esc(keyframes[0] ? keyframes[0].url : "")}" src="${esc(result.video.url)}"></video>
      </div>
      <div class="video-result-summary">
        <div class="batch-mini-stat"><span>视频时长</span><strong>${formatSeconds(summary.duration)}</strong></div>
        <div class="batch-mini-stat"><span>独立病害（不含修补）</span><strong>${summary.damage_tracks}<small> 处</small></strong></div>
        <div class="batch-mini-stat"><span>Track ID 总数</span><strong>${summary.unique_tracks}<small> 条</small></strong></div>
        <div class="batch-mini-stat"><span>平均置信度</span><strong>${pct(summary.avg_conf)}</strong></div>
      </div>
      <div class="video-result-meta">
        ${riskPill({ key: summary.risk === "高风险" ? "high" : summary.risk === "中风险" ? "medium" : "low", zh: summary.risk || "低风险" })}
        <span class="video-chip">${esc(result.params && result.params.trackerLabel ? result.params.trackerLabel : "ByteTrack")}</span>
        <span class="video-chip">分析帧率 ${summary.fps} FPS</span>
        <span class="video-chip">${summary.width} × ${summary.height}</span>
        <span class="video-chip">逐帧检出 ${summary.total} 次</span>
        <span class="video-chip">耗时 ${result.elapsedSec != null ? result.elapsedSec + " s" : "—"}</span>
      </div>
      <div class="video-actions">
        <a class="btn btn-primary btn-sm" href="${esc(result.video.url)}" download="${esc(result.video.filename || "annotated-video.webm")}">
          ${icon("download", "icon icon-sm")}<span>下载标注视频</span>
        </a>
        <button type="button" class="btn btn-ghost btn-sm" id="video-export-json-btn">
          ${icon("code", "icon icon-sm")}<span>导出 JSON</span>
        </button>
        <button type="button" class="btn btn-report btn-sm" id="video-report-btn">
          ${icon("report", "icon icon-sm")}<span>生成视频报告</span>
        </button>
      </div>
      ${keyframes.length ? `<div class="video-keyframes">${keyframes.map((frame) => `<figure class="keyframe-card" data-keyframe="${esc(frame.url)}" data-caption="${esc(frame.caption || "")}"><img src="${esc(frame.url)}" alt="${esc(frame.caption || "关键帧")}" loading="lazy"><figcaption>${esc(frame.caption || "关键帧")}</figcaption></figure>`).join("")}</div>` : ""}
    `;
    renderVideoTracks(result);
  }

  function updateVideoSourceUI() {
    if (!els.videoSourceUploadBtn) return;
    const isCamera = state.video.source === "camera";
    els.videoSourceUploadBtn.classList.toggle("is-active", !isCamera);
    els.videoSourceCameraBtn.classList.toggle("is-active", isCamera);
    els.videoSourceUploadBtn.setAttribute("aria-selected", String(!isCamera));
    els.videoSourceCameraBtn.setAttribute("aria-selected", String(isCamera));
    if (els.videoUploadPane) els.videoUploadPane.hidden = isCamera;
    if (els.videoCameraPane) els.videoCameraPane.hidden = !isCamera;
  }

  function updateCameraUI() {
    if (!els.cameraPlaceholder) return;
    const active = state.video.cameraActive;
    const recording = state.video.recording;
    els.cameraPlaceholder.hidden = active;
    if (els.cameraStage) els.cameraStage.hidden = !active;
    if (els.cameraControls) els.cameraControls.hidden = !active;
    if (els.cameraRecordBtn) els.cameraRecordBtn.hidden = recording;
    if (els.cameraStopBtn) els.cameraStopBtn.hidden = !recording;
  }

  function switchVideoSource(source) {
    if (state.video.busy) {
      toast("视频分析进行中，请稍候", "info");
      return;
    }
    if (source === "upload") {
      if (state.video.recording) stopRecording();
      closeCamera();
      state.video.source = "upload";
    } else {
      state.video.source = "camera";
    }
    updateVideoSourceUI();
  }

  function clearVideoFile() {
    if (state.video.busy) {
      toast("视频分析进行中，请稍候", "info");
      return;
    }
    if (state.video.objectUrl) {
      URL.revokeObjectURL(state.video.objectUrl);
      state.video.objectUrl = null;
    }
    state.video.file = null;
    if (els.videoSelected) els.videoSelected.hidden = true;
    if (els.videoSourcePreview) {
      els.videoSourcePreview.pause();
      els.videoSourcePreview.removeAttribute("src");
      els.videoSourcePreview.load();
    }
    resetVideoResult();
    updateVideoButton();
  }

  function setVideoFile(file) {
    if (!file) return;
    const extOk = /\.(mp4|webm|mov|m4v|avi|mkv)$/i.test(file.name || "");
    if (!extOk) {
      toast("仅支持 MP4、WebM、MOV、M4V、AVI、MKV 视频", "error");
      return;
    }
    if (file.size > MAX_VIDEO_BYTES) {
      toast("视频超过 300 MB，请压缩或裁切后重试", "error");
      return;
    }
    if (state.video.objectUrl) URL.revokeObjectURL(state.video.objectUrl);
    state.video.objectUrl = URL.createObjectURL(file);
    state.video.file = file;
    state.video.error = null;
    state.video.result = null;
    if (els.videoSelected) els.videoSelected.hidden = false;
    if (els.videoSourcePreview) {
      els.videoSourcePreview.src = state.video.objectUrl;
      els.videoSourcePreview.onloadedmetadata = () => {
        if (els.videoSelectedMeta) {
          const duration = Number.isFinite(els.videoSourcePreview.duration) ? `${els.videoSourcePreview.duration.toFixed(1)} s` : "时长未知";
          els.videoSelectedMeta.textContent = `${els.videoSourcePreview.videoWidth} × ${els.videoSourcePreview.videoHeight} · ${duration} · ${formatBytes(file.size)}`;
        }
      };
      els.videoSourcePreview.load();
    }
    if (els.videoSelectedName) els.videoSelectedName.textContent = file.name || "巡检视频";
    if (els.videoSelectedMeta) els.videoSelectedMeta.textContent = `${formatBytes(file.size)} · 等待读取视频信息`;
    if (els.videoTracksPanel) els.videoTracksPanel.hidden = true;
    if (els.videoResultBadge) els.videoResultBadge.textContent = "待分析";
    renderVideoResult();
    updateVideoButton();
  }

  function handleVideoFileList(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    const video = files.find((file) => /\.(mp4|webm|mov|m4v|avi|mkv)$/i.test(file.name || "") || (file.type || "").startsWith("video/"));
    if (!video) {
      toast("请选择视频文件（MP4 / WebM / MOV 等）", "error");
      return;
    }
    switchVideoSource("upload");
    setVideoFile(video);
  }

  async function startVideoJob() {
    if (state.video.busy) return;
    if (!state.video.file) {
      toast("请先选择视频或录制摄像头片段", "info");
      return;
    }
    state.video.busy = true;
    state.video.error = null;
    state.video.result = null;
    if (els.videoTracksPanel) els.videoTracksPanel.hidden = true;
    if (els.videoResultBadge) els.videoResultBadge.textContent = "分析中…";
    updateVideoButton();
    setVideoProgress(0.02, "上传视频到本地服务…");
    renderVideoEmpty();
    if (els.videoResultBadge) els.videoResultBadge.textContent = "分析中…";
    try {
      const response = await fetch("/api/video/jobs", {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "X-Filename": encodeURIComponent(state.video.file.name || "inspection-video.webm"),
          "X-Conf": String(state.video.conf),
          "X-Iou": String(state.video.iou),
          "X-Tracker": state.video.tracker,
        },
        body: state.video.file,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok) {
        throw new Error(data.error || `创建视频任务失败（HTTP ${response.status}）`);
      }
      const jobId = data.job.id;
      const deadline = Date.now() + 10 * 60 * 1000;
      let job = data.job;
      while (Date.now() < deadline) {
        if (job.status === "done") break;
        if (job.status === "error") throw new Error(job.error || job.message || "视频分析失败");
        setVideoProgress(job.progress || 0, job.message || "逐帧检测与追踪…");
        await sleep(650);
        const pollResponse = await fetch(`/api/video/jobs/${encodeURIComponent(jobId)}`, { cache: "no-store" });
        const pollData = await pollResponse.json().catch(() => ({}));
        if (!pollResponse.ok || !pollData.ok) {
          throw new Error(pollData.error || `读取视频任务失败（HTTP ${pollResponse.status}）`);
        }
        job = pollData.job;
      }
      if (job.status !== "done" || !job.result) {
        throw new Error(job.error || "视频分析超时，请重试");
      }
      state.video.result = job.result;
      setVideoProgress(1, `分析完成 · ${job.result.summary.unique_tracks} 条轨迹 · ${job.result.summary.damage_tracks} 处独立病害`);
      renderVideoResult();
      toast("视频追踪完成，可下载标注视频或生成报告", "success");
    } catch (error) {
      console.error(error);
      state.video.error = error && error.message ? error.message : "视频分析失败";
      renderVideoResult();
      toast(`视频追踪失败：${state.video.error}`, "error");
    } finally {
      state.video.busy = false;
      updateVideoButton();
      window.setTimeout(() => {
        if (els.videoProgress && !state.video.busy && state.video.result) els.videoProgress.hidden = true;
      }, 1600);
    }
  }

  function exportVideoJson() {
    const result = state.video.result;
    if (!result) return;
    const blob = new Blob([JSON.stringify(result, null, 2)], { type: "application/json;charset=utf-8" });
    const stamp = R().formatFileStamp ? R().formatFileStamp() : Date.now();
    R().downloadBlob(blob, `video-tracking-${stamp}.json`);
    toast("追踪结果 JSON 已导出", "success");
  }

  async function handleVideoReport() {
    const result = state.video.result;
    if (!result) {
      toast("请先完成视频追踪", "info");
      return;
    }
    const button = $("#video-report-btn");
    if (!button || button.disabled) return;
    setButtonBusy(button, true, "正在生成视频报告…");
    try {
      const data = await requestJson("/api/reports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobId: result.id }),
      });
      showReportDialog(data.report);
      await refreshReports(true);
      toast("视频追踪报告已生成并归档", "success");
    } catch (error) {
      console.error(error);
      toast(`视频报告生成失败：${error.message}`, "error");
    } finally {
      const currentButton = $("#video-report-btn");
      if (currentButton) setButtonBusy(currentButton, false);
      else if (button) setButtonBusy(button, false);
    }
  }

  // -------- camera --------

  function setCameraTimerText() {
    if (!els.cameraTimer) return;
    const elapsed = state.video.recordStartedAt ? (Date.now() - state.video.recordStartedAt) / 1000 : 0;
    els.cameraTimer.textContent = formatSeconds(elapsed);
  }

  async function openCamera() {
    if (state.video.cameraActive) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast("当前浏览器不支持摄像头访问，请使用最新版 Edge / Chrome 并通过 localhost 访问", "error");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      state.video.cameraStream = stream;
      state.video.cameraActive = true;
      if (els.cameraPreview) {
        els.cameraPreview.srcObject = stream;
        try {
          await els.cameraPreview.play();
        } catch (error) {
          // Autoplay may require a user gesture; the preview remains available.
        }
      }
      if (els.cameraTimer) els.cameraTimer.textContent = "00:00";
      updateCameraUI();
      toast("摄像头已开启，点击“开始录制”即可采集巡检片段", "success");
    } catch (error) {
      console.error(error);
      const name = error && error.name ? error.name : "";
      const message =
        name === "NotAllowedError"
          ? "未获得摄像头权限，请在浏览器地址栏允许访问摄像头"
          : name === "NotFoundError"
            ? "未检测到可用摄像头"
            : error && error.message
              ? error.message
              : "无法开启摄像头";
      toast(`摄像头不可用：${message}`, "error");
    }
  }

  function closeCamera() {
    if (state.video.recording && state.video.recorder) {
      state.video.cancelRecording = true;
      try {
        state.video.recorder.stop();
      } catch (error) {
        // Ignore recorder shutdown failures.
      }
    }
    state.video.recording = false;
    if (state.video.timer) {
      window.clearInterval(state.video.timer);
      state.video.timer = null;
    }
    if (state.video.cameraStream) {
      state.video.cameraStream.getTracks().forEach((track) => track.stop());
      state.video.cameraStream = null;
    }
    if (els.cameraPreview) {
      els.cameraPreview.srcObject = null;
    }
    state.video.cameraActive = false;
    state.video.recordStartedAt = 0;
    updateCameraUI();
  }

  function startRecording() {
    if (state.video.recording || !state.video.cameraStream) return;
    if (typeof window.MediaRecorder === "undefined") {
      toast("当前浏览器不支持 MediaRecorder，无法录制摄像头", "error");
      return;
    }
    let mime = "";
    const candidates = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm", "video/mp4"];
    mime = candidates.find((candidate) => {
      try {
        return window.MediaRecorder.isTypeSupported(candidate);
      } catch (error) {
        return false;
      }
    }) || "";
    try {
      state.video.chunks = [];
      state.video.cancelRecording = false;
      state.video.recorder = mime ? new window.MediaRecorder(state.video.cameraStream, { mimeType: mime }) : new window.MediaRecorder(state.video.cameraStream);
    } catch (error) {
      console.error(error);
      toast("无法启动摄像头录制", "error");
      return;
    }
    state.video.recording = true;
    state.video.recordStartedAt = Date.now();
    state.video.recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) state.video.chunks.push(event.data);
    };
    state.video.recorder.onstop = () => handleRecordingStop();
    state.video.recorder.start(250);
    setCameraTimerText();
    state.video.timer = window.setInterval(() => {
      setCameraTimerText();
      if (Date.now() - state.video.recordStartedAt >= MAX_CAMERA_SECONDS * 1000 + 300) {
        stopRecording();
      }
    }, 250);
    updateCameraUI();
    toast("正在录制摄像头画面，最长 30 秒", "info");
  }

  function stopRecording() {
    if (!state.video.recording || !state.video.recorder) return;
    state.video.recording = false;
    if (state.video.timer) {
      window.clearInterval(state.video.timer);
      state.video.timer = null;
    }
    updateCameraUI();
    try {
      state.video.recorder.stop();
    } catch (error) {
      console.error(error);
    }
  }

  async function handleRecordingStop() {
    const chunks = state.video.chunks.slice();
    state.video.chunks = [];
    state.video.recorder = null;
    if (state.video.cancelRecording) {
      state.video.cancelRecording = false;
      return;
    }
    const blob = new Blob(chunks, { type: chunks.length ? chunks[0].type : "video/webm" });
    const elapsed = state.video.recordStartedAt ? (Date.now() - state.video.recordStartedAt) / 1000 : 0;
    closeCamera();
    if (!blob.size) {
      toast("录制内容为空，请重新录制", "error");
      return;
    }
    const stamp = R().formatFileStamp ? R().formatFileStamp() : Date.now();
    const file = new File([blob], `camera-${stamp}.webm`, { type: blob.type || "video/webm" });
    switchVideoSource("upload");
    setVideoFile(file);
    toast(`摄像头录制完成（约 ${elapsed.toFixed(1)} 秒），开始逐帧追踪`, "info");
    startVideoJob();
  }

  /* =========================================================
     reports center
     ========================================================= */

  function updateReportNavCount() {
    if (!els.navReportCount) return;
    const count = state.reports.list.length;
    els.navReportCount.textContent = String(count);
    els.navReportCount.hidden = count === 0;
  }

  function reportCardHtml(report) {
    const summary = report.summary || {};
    const type = report.type || "single";
    const typeShort = type === "video" ? "视频" : type === "batch" ? "批量" : "单张";
    const formats = report.formats || [];
    let stats = "";
    let desc = "";
    if (type === "video") {
      stats = `
        <span class="report-stat">独立病害 <b>${summary.damage_tracks != null ? summary.damage_tracks : 0}</b></span>
        <span class="report-stat">轨迹 <b>${summary.unique_tracks != null ? summary.unique_tracks : 0}</b></span>
        <span class="report-stat">时长 <b>${formatSeconds(summary.duration)}</b></span>
      `;
      desc = `视频追踪检测 · ${report.source_name || "巡检视频"} · ${report.params && report.params.trackerLabel ? report.params.trackerLabel : "ByteTrack"}`;
    } else if (type === "batch") {
      stats = `
        <span class="report-stat">图像 <b>${summary.image_count != null ? summary.image_count : 0}</b> 张</span>
        <span class="report-stat">检出 <b>${summary.total != null ? summary.total : 0}</b> 处</span>
        <span class="report-stat">风险 <b>${esc(summary.risk || "—")}</b></span>
        <span class="report-stat">平均置信度 <b>${pct(summary.avg_conf)}</b></span>
      `;
      desc = `批量图像检测 · ${summary.image_count != null ? summary.image_count : 0} 张图像 · 自动汇总`;
    } else {
      stats = `
        <span class="report-stat">检出 <b>${summary.total != null ? summary.total : 0}</b> 处</span>
        <span class="report-stat">风险 <b>${esc(summary.risk || "—")}</b></span>
        <span class="report-stat">平均置信度 <b>${pct(summary.avg_conf)}</b></span>
      `;
      desc = `单张图像检测 · ${report.source_name || "道路图像"}`;
    }
    const formatButtons = formats
      .map((fmt) => {
        const meta = FORMAT_META[fmt];
        if (!meta) return "";
        return `<a class="format-btn fmt-${fmt}" href="/api/reports/${encodeURIComponent(report.id)}/download?format=${fmt}" download title="下载 ${meta.label} 报告"><i></i>${meta.label}</a>`;
      })
      .join("");
    const videoButton = report.hasVideo && report.videoUrl
      ? `<a class="format-btn fmt-video" href="${esc(report.videoUrl)}" download title="下载标注视频"><i></i>标注视频</a>`
      : "";
    const missingFormats = ["pdf", "docx", "xlsx", "md"].filter((fmt) => !formats.includes(fmt));
    return `<article class="report-card" data-report-id="${esc(report.id)}">
      <div class="report-thumb">
        <img src="${esc(report.thumbnailUrl)}" alt="${esc(report.title || "报告预览")}" loading="lazy" onerror="this.style.display='none'">
        <span class="report-type-badge type-${esc(type)}">${esc(typeShort)}报告</span>
        <span class="report-number-badge">${esc(report.id)}</span>
      </div>
      <div class="report-body">
        <div class="report-meta-row">
          <span class="report-number">${esc(report.typeLabel || "检测报告")}</span>
          <span class="report-date">${esc(report.createdAtText || report.createdAt || "")}</span>
        </div>
        <h3 class="report-title">${esc(report.title || "道路病害检测报告")}</h3>
        <p class="report-desc">${esc(desc)}</p>
        <div class="report-stats">${stats}</div>
        <div class="report-formats">${formatButtons}${videoButton}</div>
        <div class="report-card-foot">
          <span>${missingFormats.length ? `部分格式不可用：${esc(missingFormats.join(" / "))}` : "PDF · Word · Excel · Markdown 均已生成"}</span>
          <button type="button" class="report-delete-btn" data-report-delete="${esc(report.id)}" title="删除这份报告">${icon("trash", "icon icon-xs")}删除</button>
        </div>
      </div>
    </article>`;
  }

  function renderReports() {
    if (!els.reportList) return;
    const reports = state.reports.list;
    if (els.reportEmpty) els.reportEmpty.hidden = reports.length > 0;
    if (els.reportList) els.reportList.hidden = reports.length === 0;
    if (!reports.length) {
      els.reportList.innerHTML = "";
      if (els.reportEmpty) {
        els.reportEmpty.innerHTML = `<span class="empty-panel-icon">${icon("report")}</span><h2>还没有检测报告</h2><p>在单张、批量或视频检测结果中点击“生成报告”，系统会自动编号并归档到这里，支持 PDF、Word、Excel 与 Markdown 四种格式。</p><button type="button" class="btn btn-primary" onclick="window.location.hash='detect'">前往检测中心</button>`;
      }
    } else {
      els.reportList.innerHTML = reports.map(reportCardHtml).join("");
    }
    if (els.reportSummaryStrip) {
      const total = reports.length;
      const today = reports.filter((report) => String(report.createdAt || "").slice(0, 10) === todayKey()).length;
      const single = reports.filter((report) => report.type === "single").length;
      const batch = reports.filter((report) => report.type === "batch").length;
      const video = reports.filter((report) => report.type === "video").length;
      const cards = [
        { icon: "report", value: total, label: "全部报告", sub: today ? `今日新增 ${today} 份` : "自动编号归档" },
        { icon: "image", value: single, label: "单张报告", sub: "单图检测交付" },
        { icon: "layers", value: batch, label: "批量报告", sub: "多图 / 文件夹汇总" },
        { icon: "video", value: video, label: "视频报告", sub: "ByteTrack / BoT-SORT" },
      ];
      els.reportSummaryStrip.innerHTML = cards
        .map(
          (card) => `<div class="report-summary-card"><span class="report-summary-icon">${icon(card.icon)}</span><div><strong>${card.value}</strong><span>${esc(card.label)} · ${esc(card.sub)}</span></div></div>`
        )
        .join("");
    }
    updateReportNavCount();
  }

  async function refreshReports(force) {
    if (state.reports.loading) return;
    if (state.reports.loaded && !force && state.reports.list.length) return;
    state.reports.loading = true;
    try {
      const data = await requestJson("/api/reports", { cache: "no-store" });
      state.reports.list = Array.isArray(data.reports) ? data.reports : [];
      state.reports.loaded = true;
      state.reports.error = null;
    } catch (error) {
      console.error(error);
      state.reports.error = error.message || "读取报告列表失败";
      if (!state.reports.list.length) state.reports.loaded = true;
    } finally {
      state.reports.loading = false;
      renderReports();
      updateReportNavCount();
    }
  }

  function renderReportsPage() {
    if (!els.reportList) return;
    renderReports();
    if (!state.reports.loaded && !state.reports.loading) refreshReports(true);
    else if (state.reports.loading) {
      if (els.reportEmpty) els.reportEmpty.hidden = true;
    }
  }

  async function deleteReport(reportId) {
    try {
      await requestJson(`/api/reports/${encodeURIComponent(reportId)}`, { method: "DELETE" });
      state.reports.list = state.reports.list.filter((report) => report.id !== reportId);
      renderReports();
      toast("报告已删除", "success");
    } catch (error) {
      console.error(error);
      toast(`删除报告失败：${error.message}`, "error");
    }
  }

  function requestDeleteReport(reportId) {
    const app = R();
    if (typeof app.openConfirm !== "function") return;
    app.openConfirm({
      title: "删除检测报告",
      message: `确定删除报告 ${reportId} 吗？\n报告文件（PDF / Word / Excel / Markdown）将一并从本机移除。`,
      confirmLabel: "删除",
      onConfirm: () => deleteReport(reportId),
    });
  }

  /* =========================================================
     agent context
     ========================================================= */

  function getAgentContext() {
    const parts = [];
    if (state.video.result) {
      const result = state.video.result;
      const summary = result.summary || {};
      parts.push(
        `最新视频追踪：${result.filename || "巡检视频"}，时长 ${formatSeconds(summary.duration)}，追踪器 ${summary.trackerLabel || "ByteTrack"}，独立病害 ${summary.damage_tracks} 处，Track ID 总数 ${summary.unique_tracks} 条，风险等级 ${summary.risk || "—"}，平均置信度 ${pct(summary.avg_conf)}。`
      );
      parts.push(
        "视频类别独立轨迹数：" +
          CLASSES.map((item) => `${item.code} ${item.zh} ×${(summary.class_counts || {})[item.code] || 0}`).join("，")
      );
    }
    const batchOk = state.batch.results.filter((item) => !item.error);
    if (batchOk.length) {
      const total = batchOk.reduce((sum, item) => sum + item.total, 0);
      const damageImages = batchOk.filter((item) => item.detections.some((d) => classOf(d).code !== "Repair")).length;
      parts.push(`最新批量检测：${batchOk.length} 张图像完成，累计检出 ${total} 处，含病害图像 ${damageImages} 张。`);
    }
    return parts.length ? `前端其他检测模式上下文：\n${parts.join("\n")}` : "";
  }

  /* =========================================================
     mode switching + init
     ========================================================= */

  function setMode(mode) {
    const next = ["single", "batch", "video"].includes(mode) ? mode : "single";
    state.mode = next;
    $$(".mode-tab").forEach((button) => {
      const active = button.dataset.mode === next;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-selected", String(active));
    });
    $$(".mode-panel").forEach((panel) => {
      panel.hidden = panel.dataset.modePanel !== next;
    });
    if (next === "batch") {
      renderBatchPreview();
      renderBatchSummary();
      renderBatchTable();
    } else if (next === "video") {
      updateVideoSourceUI();
      renderVideoResult();
    }
    const app = R();
    if (app.state) app.state.mode = next;
  }

  function cacheElements() {
    els.singleReportBtn = $("#single-report-btn");
    els.batchDropzone = $("#batch-dropzone");
    els.batchFileInput = $("#batch-file-input");
    els.batchFolderInput = $("#batch-folder-input");
    els.batchPickFilesBtn = $("#batch-pick-files-btn");
    els.batchPickFolderBtn = $("#batch-pick-folder-btn");
    els.batchClearBtn = $("#batch-clear-btn");
    els.batchSelectedSummary = $("#batch-selected-summary");
    els.batchPreviewGrid = $("#batch-preview-grid");
    els.batchConfRange = $("#batch-conf-range");
    els.batchConfValue = $("#batch-conf-value");
    els.batchIouRange = $("#batch-iou-range");
    els.batchIouValue = $("#batch-iou-value");
    els.batchDetectBtn = $("#batch-detect-btn");
    els.batchDetectBtnLabel = $("#batch-detect-btn-label");
    els.batchDetectSpinner = $("#batch-detect-spinner");
    els.batchProgress = $("#batch-progress");
    els.batchProgressLabel = $("#batch-progress-label");
    els.batchProgressValue = $("#batch-progress-value");
    els.batchProgressBar = $("#batch-progress-bar");
    els.batchSummaryBody = $("#batch-summary-body");
    els.batchSummaryBadge = $("#batch-summary-badge");
    els.batchResultsPanel = $("#batch-results-panel");
    els.batchTableBody = $("#batch-table-body");
    els.batchTableCount = $("#batch-table-count");
    els.batchTableNote = $("#batch-table-note");
    els.batchExportCsvBtn = $("#batch-export-csv-btn");
    els.batchExportZipBtn = $("#batch-export-zip-btn");
    els.batchReportBtn = $("#batch-report-btn");

    els.videoSourceUploadBtn = $("#video-source-upload-btn");
    els.videoSourceCameraBtn = $("#video-source-camera-btn");
    els.videoUploadPane = $("#video-upload-pane");
    els.videoCameraPane = $("#video-camera-pane");
    els.videoDropzone = $("#video-dropzone");
    els.videoPickBtn = $("#video-pick-btn");
    els.videoSampleBtn = $("#video-sample-btn");
    els.videoFileInput = $("#video-file-input");
    els.videoSelected = $("#video-selected");
    els.videoSourcePreview = $("#video-source-preview");
    els.videoSelectedName = $("#video-selected-name");
    els.videoSelectedMeta = $("#video-selected-meta");
    els.videoRemoveBtn = $("#video-remove-btn");
    els.videoConfRange = $("#video-conf-range");
    els.videoConfValue = $("#video-conf-value");
    els.videoIouRange = $("#video-iou-range");
    els.videoIouValue = $("#video-iou-value");
    els.videoTrackerSelect = $("#video-tracker-select");
    els.videoResetParams = $("#video-reset-params");
    els.videoDetectBtn = $("#video-detect-btn");
    els.videoDetectBtnLabel = $("#video-detect-btn-label");
    els.videoDetectSpinner = $("#video-detect-spinner");
    els.videoProgress = $("#video-progress");
    els.videoProgressLabel = $("#video-progress-label");
    els.videoProgressValue = $("#video-progress-value");
    els.videoProgressBar = $("#video-progress-bar");
    els.videoResultBody = $("#video-result-body");
    els.videoResultBadge = $("#video-result-badge");
    els.videoTracksPanel = $("#video-tracks-panel");
    els.videoTrackCount = $("#video-track-count");
    els.videoTrajectoryMap = $("#video-trajectory-map");
    els.videoTrackRows = $("#video-track-rows");

    els.cameraPlaceholder = $("#camera-placeholder");
    els.cameraStage = $("#camera-stage");
    els.cameraPreview = $("#camera-preview");
    els.cameraControls = $("#camera-controls");
    els.cameraOpenBtn = $("#camera-open-btn");
    els.cameraRecordBtn = $("#camera-record-btn");
    els.cameraStopBtn = $("#camera-stop-btn");
    els.cameraCloseBtn = $("#camera-close-btn");
    els.cameraTimer = $("#camera-timer");

    els.navReportCount = $("#nav-report-count");
    els.reportSummaryStrip = $("#report-summary-strip");
    els.reportList = $("#report-list");
    els.reportEmpty = $("#report-empty");
    els.reportsRefreshBtn = $("#reports-refresh-btn");

    els.reportDialog = $("#report-dialog");
    els.reportDialogNumber = $("#report-dialog-number");
    els.reportDialogSummary = $("#report-dialog-summary");
    els.reportDialogFormats = $("#report-dialog-formats");
    els.reportDialogNote = $("#report-dialog-note");
    els.reportDialogClose = $("#report-dialog-close-btn");
    els.reportDialogCloseX = $("#report-dialog-close-x");
    els.reportDialogCenter = $("#report-dialog-center-btn");

    els.imagePreviewDialog = $("#image-preview-dialog");
    els.imagePreviewTitle = $("#image-preview-title");
    els.imagePreviewMeta = $("#image-preview-meta");
    els.imagePreviewImg = $("#image-preview-img");
    els.imagePreviewClose = $("#image-preview-close");
  }

  function bindEvents() {
    $$(".mode-tab").forEach((button) => {
      button.addEventListener("click", () => setMode(button.dataset.mode));
    });

    if (els.singleReportBtn) els.singleReportBtn.addEventListener("click", handleSingleReport);

    // batch
    if (els.batchDropzone) {
      els.batchDropzone.addEventListener("click", (event) => {
        if (event.target.closest("button")) return;
        if (state.batch.busy) return;
        els.batchFileInput.click();
      });
      els.batchDropzone.addEventListener("keydown", (event) => {
        if ((event.key === "Enter" || event.key === " ") && !state.batch.busy) {
          event.preventDefault();
          els.batchFileInput.click();
        }
      });
      ["dragenter", "dragover"].forEach((eventName) => {
        els.batchDropzone.addEventListener(eventName, (event) => {
          event.preventDefault();
          if (state.batch.busy) return;
          els.batchDropzone.classList.add("is-dragover");
        });
      });
      ["dragleave", "dragend"].forEach((eventName) => {
        els.batchDropzone.addEventListener(eventName, () => els.batchDropzone.classList.remove("is-dragover"));
      });
      els.batchDropzone.addEventListener("drop", (event) => {
        event.preventDefault();
        els.batchDropzone.classList.remove("is-dragover");
        if (!state.batch.busy) addBatchFiles(event.dataTransfer.files);
      });
    }
    if (els.batchPickFilesBtn) {
      els.batchPickFilesBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        if (!state.batch.busy) els.batchFileInput.click();
      });
    }
    if (els.batchPickFolderBtn) {
      els.batchPickFolderBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        if (!state.batch.busy) els.batchFolderInput.click();
      });
    }
    if (els.batchFileInput) {
      els.batchFileInput.addEventListener("change", () => {
        const files = Array.from(els.batchFileInput.files || []);
        els.batchFileInput.value = "";
        addBatchFiles(files);
      });
    }
    if (els.batchFolderInput) {
      els.batchFolderInput.addEventListener("change", () => {
        const files = Array.from(els.batchFolderInput.files || []);
        els.batchFolderInput.value = "";
        addBatchFiles(files);
      });
    }
    if (els.batchClearBtn) els.batchClearBtn.addEventListener("click", clearBatchFiles);
    if (els.batchPreviewGrid) {
      els.batchPreviewGrid.addEventListener("click", (event) => {
        const button = event.target.closest("[data-batch-remove]");
        if (button) removeBatchFile(button.dataset.batchRemove);
      });
    }
    if (els.batchConfRange) {
      els.batchConfRange.addEventListener("input", () => updateBatchRange(els.batchConfRange, els.batchConfValue, "conf"));
      updateBatchRange(els.batchConfRange, els.batchConfValue, "conf");
    }
    if (els.batchIouRange) {
      els.batchIouRange.addEventListener("input", () => updateBatchRange(els.batchIouRange, els.batchIouValue, "iou"));
      updateBatchRange(els.batchIouRange, els.batchIouValue, "iou");
    }
    if (els.batchDetectBtn) els.batchDetectBtn.addEventListener("click", startBatchDetection);
    if (els.batchExportCsvBtn) els.batchExportCsvBtn.addEventListener("click", exportBatchCsv);
    if (els.batchExportZipBtn) els.batchExportZipBtn.addEventListener("click", exportBatchZip);
    if (els.batchReportBtn) els.batchReportBtn.addEventListener("click", handleBatchReport);
    if (els.batchTableBody) {
      els.batchTableBody.addEventListener("click", (event) => {
        const button = event.target.closest("[data-batch-preview]");
        if (!button) return;
        const result = state.batch.results.find((item) => item.key === button.dataset.batchPreview);
        if (!result || result.error) return;
        openImagePreview(
          result.name || "标注结果预览",
          `检出 ${result.total} 处 · ${result.risk.zh} · 平均置信度 ${pct(result.average)}`,
          result.annotated || ""
        );
      });
    }

    // video
    if (els.videoSourceUploadBtn) els.videoSourceUploadBtn.addEventListener("click", () => switchVideoSource("upload"));
    if (els.videoSourceCameraBtn) els.videoSourceCameraBtn.addEventListener("click", () => switchVideoSource("camera"));
    if (els.videoDropzone) {
      els.videoDropzone.addEventListener("click", (event) => {
        if (event.target.closest("button")) return;
        if (!state.video.busy) els.videoFileInput.click();
      });
      els.videoDropzone.addEventListener("keydown", (event) => {
        if ((event.key === "Enter" || event.key === " ") && !state.video.busy) {
          event.preventDefault();
          els.videoFileInput.click();
        }
      });
      ["dragenter", "dragover"].forEach((eventName) => {
        els.videoDropzone.addEventListener(eventName, (event) => {
          event.preventDefault();
          if (!state.video.busy) els.videoDropzone.classList.add("is-dragover");
        });
      });
      ["dragleave", "dragend"].forEach((eventName) => {
        els.videoDropzone.addEventListener(eventName, () => els.videoDropzone.classList.remove("is-dragover"));
      });
      els.videoDropzone.addEventListener("drop", (event) => {
        event.preventDefault();
        els.videoDropzone.classList.remove("is-dragover");
        if (!state.video.busy) handleVideoFileList(event.dataTransfer.files);
      });
    }
    if (els.videoFileInput) {
      els.videoFileInput.addEventListener("change", () => {
        const files = Array.from(els.videoFileInput.files || []);
        els.videoFileInput.value = "";
        handleVideoFileList(files);
      });
    }
    if (els.videoPickBtn) {
      els.videoPickBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        if (!state.video.busy) els.videoFileInput.click();
      });
    }
    if (els.videoSampleBtn) {
      els.videoSampleBtn.addEventListener("click", async (event) => {
        event.stopPropagation();
        if (state.video.busy) return;
        try {
          const response = await fetch("assets/samples/sample-video.webm", { cache: "force-cache" });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const blob = await response.blob();
          switchVideoSource("upload");
          setVideoFile(new File([blob], "sample-inspection.webm", { type: "video/webm" }));
          toast("已载入示例巡检视频（8 秒），点击“开始逐帧追踪”即可分析", "success");
        } catch (error) {
          console.error(error);
          toast("示例视频加载失败，请改用本地视频文件", "error");
        }
      });
    }
    if (els.videoRemoveBtn) els.videoRemoveBtn.addEventListener("click", clearVideoFile);
    if (els.videoConfRange) {
      els.videoConfRange.addEventListener("input", () => updateVideoRange(els.videoConfRange, els.videoConfValue, "conf"));
    }
    if (els.videoIouRange) {
      els.videoIouRange.addEventListener("input", () => updateVideoRange(els.videoIouRange, els.videoIouValue, "iou"));
    }
    if (els.videoTrackerSelect) {
      els.videoTrackerSelect.addEventListener("change", () => {
        state.video.tracker = els.videoTrackerSelect.value;
      });
    }
    if (els.videoResetParams) {
      els.videoResetParams.addEventListener("click", () => {
        state.video.conf = VIDEO_DEFAULTS.conf;
        state.video.iou = VIDEO_DEFAULTS.iou;
        state.video.tracker = VIDEO_DEFAULTS.tracker;
        syncVideoParamsUI();
        toast("视频追踪参数已恢复默认", "info");
      });
    }
    if (els.videoDetectBtn) els.videoDetectBtn.addEventListener("click", startVideoJob);
    if (els.videoResultBody) {
      els.videoResultBody.addEventListener("click", (event) => {
        const retry = event.target.closest("#video-retry-btn");
        if (retry) {
          startVideoJob();
          return;
        }
        const exportBtn = event.target.closest("#video-export-json-btn");
        if (exportBtn) {
          exportVideoJson();
          return;
        }
        const reportBtn = event.target.closest("#video-report-btn");
        if (reportBtn) {
          handleVideoReport();
          return;
        }
        const card = event.target.closest(".keyframe-card");
        if (card) {
          openImagePreview("关键帧预览", card.dataset.caption || "", card.dataset.keyframe || "");
        }
      });
    }
    if (els.cameraOpenBtn) els.cameraOpenBtn.addEventListener("click", openCamera);
    if (els.cameraRecordBtn) els.cameraRecordBtn.addEventListener("click", startRecording);
    if (els.cameraStopBtn) els.cameraStopBtn.addEventListener("click", stopRecording);
    if (els.cameraCloseBtn) els.cameraCloseBtn.addEventListener("click", () => closeCamera());

    // reports
    if (els.reportsRefreshBtn) els.reportsRefreshBtn.addEventListener("click", () => refreshReports(true));
    if (els.reportList) {
      els.reportList.addEventListener("click", (event) => {
        const button = event.target.closest("[data-report-delete]");
        if (button) requestDeleteReport(button.dataset.reportDelete);
      });
    }
    if (els.reportDialogClose) els.reportDialogClose.addEventListener("click", closeReportDialog);
    if (els.reportDialogCloseX) els.reportDialogCloseX.addEventListener("click", closeReportDialog);
    if (els.reportDialogCenter) {
      els.reportDialogCenter.addEventListener("click", () => {
        closeReportDialog();
        window.location.hash = "reports";
      });
    }
    if (els.reportDialog) {
      els.reportDialog.addEventListener("click", (event) => {
        if (event.target === els.reportDialog) closeReportDialog();
      });
    }
    if (els.imagePreviewClose) els.imagePreviewClose.addEventListener("click", closeImagePreview);
    if (els.imagePreviewDialog) {
      els.imagePreviewDialog.addEventListener("click", (event) => {
        if (event.target === els.imagePreviewDialog) closeImagePreview();
      });
    }
    window.addEventListener("dragover", (event) => event.preventDefault());
    window.addEventListener("drop", (event) => event.preventDefault());
  }

  function init() {
    if (!window.RoadData || !window.RoadApp) return;
    cacheElements();
    bindEvents();
    syncVideoParamsUI();
    setMode("single");
    renderBatchPreview();
    renderBatchSummary();
    renderBatchTable();
    updateVideoSourceUI();
    updateCameraUI();
    renderVideoResult();
    initCameraTimer();
    renderReports();
    updateReportNavCount();
    refreshReports(true);
    if (window.location.hash.replace(/^#\/?/, "") === "reports") renderReportsPage();
  }

  function initCameraTimer() {
    // Placeholder for future shared timer state; the recording timer is created on demand.
  }

  window.RoadFeatures = {
    state,
    init,
    renderReportsPage,
    refreshReports,
    getAgentContext,
    setMode,
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
