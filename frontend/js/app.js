/* 路眸 RoadEye — 页面交互与可视化 */
(function () {
  "use strict";

  const DATA = window.RoadData;
  const CLASSES = DATA.CLASSES;
  const CLASS_BY_ID = DATA.CLASS_BY_ID;
  const RISK_LEVELS = DATA.RISK_LEVELS;
  const MODEL_INFO = DATA.MODEL_INFO;
  const SAMPLES = DATA.SAMPLES;
  const SEED_RECORDS = DATA.SEED_RECORDS;

  const STORAGE_KEYS = {
    history: "roadeye.history.v1",
    seeded: "roadeye.seeded.v1",
    settings: "roadeye.settings.v1",
  };
  const MAX_HISTORY = 10;
  const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
  const DEFAULT_SETTINGS = { conf: 0.25, iou: 0.45 };
  const PAGE_META = {
    detect: { crumb: "检测中心", title: "检测中心 · 路眸 RoadEye" },
    history: { crumb: "检测历史", title: "检测历史 · 路眸 RoadEye" },
    analytics: { crumb: "数据分析", title: "数据分析 · 路眸 RoadEye" },
    agent: { crumb: "AI 助手", title: "AI 助手 · 路眸 RoadEye" },
    reports: { crumb: "报告中心", title: "报告中心 · 路眸 RoadEye" },
    model: { crumb: "模型信息", title: "模型信息 · 路眸 RoadEye" },
  };
  const TONES = {
    teal: { color: "#0f766e", bg: "rgba(15, 118, 110, 0.08)", border: "rgba(15, 118, 110, 0.18)" },
    blue: { color: "#0369a1", bg: "rgba(3, 105, 161, 0.08)", border: "rgba(3, 105, 161, 0.18)" },
    amber: { color: "#b45309", bg: "rgba(180, 83, 9, 0.075)", border: "rgba(180, 83, 9, 0.18)" },
    violet: { color: "#6d28d9", bg: "rgba(109, 40, 217, 0.075)", border: "rgba(109, 40, 217, 0.18)" },
    red: { color: "#b91c1c", bg: "rgba(185, 28, 28, 0.075)", border: "rgba(185, 28, 28, 0.2)" },
  };

  const state = {
    page: "detect",
    history: [],
    filter: { query: "", cls: "all", risk: "all" },
    settings: { ...DEFAULT_SETTINGS },
    storageAvailable: true,
    model: { status: "loading", progress: 0, error: null },
    currentImage: null,
    detections: null,
    busy: false,
    showBoxes: true,
    wantsDetection: false,
    activeDetection: null,
    lastDurationMs: null,
    error: null,
    loadedFromHistory: false,
    agent: {
      health: null,
      healthLoading: false,
      messages: [],
      busy: false,
      greeted: false,
      useContext: true,
    },
  };

  const els = {};
  let detector = null;
  let currentObjectUrl = null;
  let pendingConfirm = null;
  let confirmOpen = false;

  /* =========================================================
     utilities
     ========================================================= */

  function $(selector, root) {
    return (root || document).querySelector(selector);
  }

  function $$(selector, root) {
    return Array.from((root || document).querySelectorAll(selector));
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, (character) => {
      switch (character) {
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

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function classOf(detection) {
    return CLASS_BY_ID[detection.cls] || CLASSES[0];
  }

  function getBoxArea(box) {
    return Math.max(0, box[2] - box[0]) * Math.max(0, box[3] - box[1]);
  }

  function formatConfidence(value) {
    return `${(Number(value) * 100).toFixed(1)}%`;
  }

  function averageConfidence(detections) {
    if (!detections || detections.length === 0) return null;
    return detections.reduce((sum, item) => sum + item.conf, 0) / detections.length;
  }

  function classCounts(detections) {
    const counts = {};
    CLASSES.forEach((item) => {
      counts[item.id] = 0;
    });
    (detections || []).forEach((item) => {
      if (counts[item.cls] != null) counts[item.cls] += 1;
    });
    return counts;
  }

  function countAllDetections(history) {
    return history.reduce((sum, record) => sum + record.detections.length, 0);
  }

  function averageAllConfidence(history) {
    const all = history.flatMap((record) => record.detections);
    return averageConfidence(all);
  }

  function assessRisk(detections) {
    const list = detections || [];
    // Repair is a maintenance feature rather than a new damage type.
    const damageList = list.filter((item) => item.cls !== 4);
    const potholes = damageList.filter((item) => item.cls === 3).length;
    const alligators = damageList.filter((item) => item.cls === 2).length;
    if (potholes > 0 || (alligators > 0 && damageList.length >= 3)) return RISK_LEVELS.high;
    if (alligators > 0 || damageList.length >= 3) return RISK_LEVELS.medium;
    return RISK_LEVELS.low;
  }

  function normalizeDetections(list) {
    const result = [];
    (Array.isArray(list) ? list : []).forEach((item) => {
      if (!item || !Array.isArray(item.box) || item.box.length !== 4) return;
      const cls = Number(item.cls);
      const conf = Number(item.conf);
      const box = item.box.map((value) => clamp(Number(value) || 0, 0, 1));
      if (!Number.isFinite(cls) || !CLASS_BY_ID[cls] || !Number.isFinite(conf)) return;
      if (box[2] - box[0] < 0.0001 || box[3] - box[1] < 0.0001) return;
      if (conf < 0 || conf > 1) return;
      result.push({ cls, conf, box });
    });
    result.sort((a, b) => b.conf - a.conf);
    return result;
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  }

  function formatMs(value) {
    if (typeof value !== "number" || !Number.isFinite(value)) return "";
    if (value >= 1000) return `${(value / 1000).toFixed(2)} s`;
    return `${Math.round(value)} ms`;
  }

  function formatArea(box) {
    const percent = getBoxArea(box) * 100;
    if (percent < 0.05) return "<0.1%";
    return `${percent.toFixed(1)}%`;
  }

  function positionLabel(box) {
    const cx = (box[0] + box[2]) / 2;
    const cy = (box[1] + box[3]) / 2;
    const horizontal = cx < 0.34 ? "左" : cx < 0.67 ? "中" : "右";
    const vertical = cy < 0.34 ? "上" : cy < 0.67 ? "中" : "下";
    return `${horizontal}${vertical}`;
  }

  function dateParts(iso) {
    const date = iso instanceof Date ? iso : new Date(iso);
    if (Number.isNaN(date.getTime())) return null;
    return date;
  }

  function formatRecordTime(iso) {
    const date = dateParts(iso);
    if (!date) return "未知时间";
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const startOfRecordDay = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const dayDiff = Math.round((startOfToday - startOfRecordDay) / 86400000);
    const hours = String(date.getHours()).padStart(2, "0");
    const minutes = String(date.getMinutes()).padStart(2, "0");
    if (dayDiff === 0) return `今天 ${hours}:${minutes}`;
    if (dayDiff === 1) return `昨天 ${hours}:${minutes}`;
    if (date.getFullYear() === now.getFullYear()) {
      return `${String(date.getMonth() + 1).padStart(2, "0")}月${String(date.getDate()).padStart(2, "0")}日 ${hours}:${minutes}`;
    }
    return `${date.getFullYear()}年${String(date.getMonth() + 1).padStart(2, "0")}月${String(date.getDate()).padStart(2, "0")}日`;
  }

  function formatTrendLabel(date, previousDate) {
    if (previousDate && date.toDateString() === previousDate.toDateString()) {
      return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
    }
    return `${date.getMonth() + 1}/${date.getDate()}`;
  }

  function formatFileStamp() {
    const now = new Date();
    const pad = (value) => String(value).padStart(2, "0");
    return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
  }

  function timestampForCsv(iso) {
    const date = dateParts(iso);
    if (!date) return "";
    const pad = (value) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function prefersReducedMotion() {
    return window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  /* =========================================================
     storage
     ========================================================= */

  function storageAvailable() {
    try {
      const key = "__roadeye_probe__";
      window.localStorage.setItem(key, "1");
      window.localStorage.removeItem(key);
      return true;
    } catch (error) {
      return false;
    }
  }

  function storageGet(key) {
    if (!state.storageAvailable) return null;
    try {
      return window.localStorage.getItem(key);
    } catch (error) {
      return null;
    }
  }

  function storageSet(key, value) {
    if (!state.storageAvailable) return false;
    try {
      window.localStorage.setItem(key, value);
      return true;
    } catch (error) {
      return false;
    }
  }

  function readSettings() {
    const raw = storageGet(STORAGE_KEYS.settings);
    if (!raw) return { ...DEFAULT_SETTINGS };
    try {
      const parsed = JSON.parse(raw);
      const conf = Number(parsed.conf);
      const iou = Number(parsed.iou);
      return {
        conf: Number.isFinite(conf) ? clamp(conf, 0.05, 0.95) : DEFAULT_SETTINGS.conf,
        iou: Number.isFinite(iou) ? clamp(iou, 0.05, 0.95) : DEFAULT_SETTINGS.iou,
      };
    } catch (error) {
      return { ...DEFAULT_SETTINGS };
    }
  }

  function saveSettings() {
    storageSet(STORAGE_KEYS.settings, JSON.stringify(state.settings));
  }

  function makeSeedRecords() {
    const now = Date.now();
    return SEED_RECORDS.map((seed) => {
      const sample = SAMPLES.find((item) => item.id === seed.sampleId);
      if (!sample) return null;
      return {
        id: seed.id,
        name: seed.name,
        createdAt: new Date(now - seed.offsetMinutes * 60000).toISOString(),
        image: { kind: "url", src: sample.src, width: sample.width, height: sample.height },
        detections: normalizeDetections(seed.detections),
        conf: seed.conf,
        iou: seed.iou,
        durationMs: null,
        demo: true,
        model: MODEL_INFO.name,
        source: "RDD2022",
      };
    }).filter(Boolean);
  }

  function normalizeStoredRecord(raw) {
    if (!raw || typeof raw !== "object") return null;
    if (!raw.id || !Array.isArray(raw.detections)) return null;
    if (!raw.image || typeof raw.image.src !== "string") return null;
    const created = dateParts(raw.createdAt) || new Date();
    return {
      id: String(raw.id),
      name: String(raw.name || "未命名图像"),
      createdAt: created.toISOString(),
      image: {
        kind: raw.image.kind === "data" ? "data" : "url",
        src: raw.image.src,
        width: Number(raw.image.width) || 0,
        height: Number(raw.image.height) || 0,
      },
      detections: normalizeDetections(raw.detections),
      conf: Number.isFinite(Number(raw.conf)) ? clamp(Number(raw.conf), 0.05, 0.95) : DEFAULT_SETTINGS.conf,
      iou: Number.isFinite(Number(raw.iou)) ? clamp(Number(raw.iou), 0.05, 0.95) : DEFAULT_SETTINGS.iou,
      durationMs: typeof raw.durationMs === "number" ? raw.durationMs : null,
      demo: Boolean(raw.demo),
      model: String(raw.model || MODEL_INFO.name),
      source: String(raw.source || (raw.demo ? "RDD2022" : "本地检测")),
    };
  }

  function sortHistory() {
    state.history.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  function loadHistory() {
    state.storageAvailable = storageAvailable();
    const raw = storageGet(STORAGE_KEYS.history);
    const seededFlag = storageGet(STORAGE_KEYS.seeded) === "1";
    let parsed = null;
    if (raw) {
      try {
        parsed = JSON.parse(raw);
      } catch (error) {
        parsed = null;
      }
    }

    if (Array.isArray(parsed)) {
      state.history = parsed.map(normalizeStoredRecord).filter(Boolean);
      if (state.history.length === 0 && !seededFlag) {
        state.history = makeSeedRecords();
        storageSet(STORAGE_KEYS.seeded, "1");
        persistHistory(false);
      }
    } else {
      state.history = makeSeedRecords();
      storageSet(STORAGE_KEYS.seeded, "1");
      persistHistory(false);
    }

    if (state.history.length > MAX_HISTORY) state.history.length = MAX_HISTORY;
    sortHistory();
  }

  function persistHistory(notifyOnDrop) {
    if (!state.storageAvailable) return false;
    let dropped = 0;
    while (state.history.length > 0) {
      try {
        window.localStorage.setItem(STORAGE_KEYS.history, JSON.stringify(state.history));
        if (dropped > 0 && notifyOnDrop) {
          toast(`本机存储空间不足，已移除 ${dropped} 条较早的记录`, "info");
        }
        return true;
      } catch (error) {
        state.history.pop();
        dropped += 1;
        if (state.history.length === 0) break;
      }
    }
    try {
      window.localStorage.setItem(STORAGE_KEYS.history, "[]");
    } catch (error) {
      // ignore
    }
    if (notifyOnDrop) toast("本机存储空间不足，历史记录未能保存", "error");
    return false;
  }

  function addHistoryRecord(record) {
    state.history.unshift(record);
    if (state.history.length > MAX_HISTORY) state.history.length = MAX_HISTORY;
    sortHistory();
    persistHistory(false);
    refreshAfterHistoryChange();
  }

  function deleteHistoryRecord(id) {
    state.history = state.history.filter((record) => record.id !== id);
    persistHistory(true);
    refreshAfterHistoryChange();
  }

  function restoreSeedRecords() {
    if (state.history.length > 0) {
      toast("当前已有检测记录，无需恢复示例", "info");
      return;
    }
    state.history = makeSeedRecords();
    sortHistory();
    storageSet(STORAGE_KEYS.seeded, "1");
    persistHistory(true);
    resetHistoryFilters();
    refreshAfterHistoryChange();
    toast("已恢复 4 条示例记录", "success");
  }

  /* =========================================================
     settings
     ========================================================= */

  function syncRange(input, output, value) {
    input.value = String(value);
    output.textContent = Number(value).toFixed(2);
    const min = Number(input.min);
    const max = Number(input.max);
    const percent = ((Number(value) - min) / (max - min)) * 100;
    input.style.setProperty("--range-pct", `${percent}%`);
  }

  function syncSettingsUI() {
    syncRange(els.confRange, els.confValue, state.settings.conf);
    syncRange(els.iouRange, els.iouValue, state.settings.iou);
  }

  function setSetting(key, value) {
    state.settings[key] = clamp(Number(value), 0.05, 0.95);
    syncSettingsUI();
    saveSettings();
    if (state.currentImage) updateDetectButton();
  }

  /* =========================================================
     images
     ========================================================= */

  function loadImageElement(src) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.decoding = "async";
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("图像加载失败"));
      image.src = src;
    });
  }

  function imageToStorageRef(image, maxSide, quality) {
    return new Promise((resolve, reject) => {
      const sourceWidth = image.naturalWidth || image.width;
      const sourceHeight = image.naturalHeight || image.height;
      if (!sourceWidth || !sourceHeight) {
        reject(new Error("无法读取图像尺寸"));
        return;
      }
      const scale = Math.min(1, (maxSide || 960) / Math.max(sourceWidth, sourceHeight));
      const width = Math.max(1, Math.round(sourceWidth * scale));
      const height = Math.max(1, Math.round(sourceHeight * scale));
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");
      context.fillStyle = "#f4f0e7";
      context.fillRect(0, 0, width, height);
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = "high";
      context.drawImage(image, 0, 0, width, height);
      try {
        resolve({
          kind: "data",
          src: canvas.toDataURL("image/jpeg", quality || 0.82),
          width,
          height,
        });
      } catch (error) {
        reject(error);
      }
    });
  }

  function revokeCurrentObjectUrl() {
    if (currentObjectUrl) {
      URL.revokeObjectURL(currentObjectUrl);
      currentObjectUrl = null;
    }
  }

  function resetResultState() {
    state.detections = null;
    state.error = null;
    state.activeDetection = null;
    state.lastDurationMs = null;
    state.loadedFromHistory = false;
    state.showBoxes = true;
  }

  function setSelectedImage(imageData) {
    revokeCurrentObjectUrl();
    if (imageData.kind === "upload" && imageData.src && imageData.src.startsWith("blob:")) {
      currentObjectUrl = imageData.src;
    }
    state.currentImage = imageData;
    resetResultState();
    state.wantsDetection = true;
    renderDetectionPage();
    maybeAutoDetect();
  }

  async function chooseSample(sampleId) {
    if (state.busy) {
      toast("正在检测中，请稍候", "info");
      return;
    }
    const sample = SAMPLES.find((item) => item.id === sampleId);
    if (!sample) return;
    try {
      const image = await loadImageElement(sample.src);
      const width = image.naturalWidth || sample.width;
      const height = image.naturalHeight || sample.height;
      setSelectedImage({
        kind: "sample",
        src: sample.src,
        name: sample.name,
        width,
        height,
        size: null,
        el: image,
        sampleId: sample.id,
        storage: { kind: "url", src: sample.src, width, height },
      });
    } catch (error) {
      toast("示例图像加载失败，请检查 assets/samples 文件", "error");
    }
  }

  async function handleFile(file) {
    if (!file) return;
    if (state.busy) {
      toast("正在检测中，请稍候", "info");
      return;
    }
    const allowedTypes = ["image/jpeg", "image/png", "image/webp"];
    const extensionOk = /\.(jpe?g|png|webp)$/i.test(file.name || "");
    const mimeOk = allowedTypes.includes(file.type);
    if ((file.type && !mimeOk) || (!file.type && !extensionOk)) {
      toast("仅支持 JPG、PNG、WEBP 格式的图片", "error");
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      toast("图片超过 20 MB，请压缩后再试", "error");
      return;
    }

    const objectUrl = URL.createObjectURL(file);
    try {
      const image = await loadImageElement(objectUrl);
      setSelectedImage({
        kind: "upload",
        src: objectUrl,
        name: file.name || "本地图像",
        width: image.naturalWidth,
        height: image.naturalHeight,
        size: file.size,
        el: image,
        sampleId: null,
        storage: null,
      });
    } catch (error) {
      URL.revokeObjectURL(objectUrl);
      toast("无法读取这张图片，请更换文件后重试", "error");
    }
  }

  function removeCurrentImage() {
    if (state.busy) {
      toast("正在检测中，请稍候", "info");
      return;
    }
    revokeCurrentObjectUrl();
    state.currentImage = null;
    state.wantsDetection = false;
    resetResultState();
    renderDetectionPage();
  }

  /* =========================================================
     detection flow
     ========================================================= */

  function updateDetectButton() {
    const button = els.detectBtn;
    if (!button) return;
    let label = "开始检测";
    let disabled = false;
    if (state.busy) {
      label = "正在分析…";
      disabled = true;
    } else if (state.model.status === "loading") {
      label = "模型加载中…";
      disabled = true;
    } else if (state.model.status === "error") {
      label = "模型不可用";
      disabled = true;
    } else if (!state.currentImage) {
      label = "开始检测";
      disabled = true;
    } else {
      label = Array.isArray(state.detections) ? "重新检测" : "开始检测";
    }
    button.disabled = disabled;
    els.detectBtnLabel.textContent = label;
    els.detectSpinner.hidden = !state.busy;
  }

  function maybeAutoDetect() {
    if (state.wantsDetection && state.model.status === "ready" && state.currentImage && !state.busy) {
      beginDetection();
    }
  }

  async function beginDetection() {
    if (state.busy) return;
    if (state.model.status === "error") {
      toast("检测模型不可用，请检查模型文件后刷新页面", "error");
      return;
    }
    if (!state.currentImage) {
      toast("请先选择一张道路图像", "info");
      return;
    }
    if (state.model.status !== "ready" || !detector) {
      state.wantsDetection = true;
      renderDetectionPage();
      return;
    }

    state.busy = true;
    state.wantsDetection = false;
    state.error = null;
    state.activeDetection = null;
    state.loadedFromHistory = false;
    state.detections = null;
    state.lastDurationMs = null;
    state.showBoxes = true;
    renderDetectionPage();

    let savedRecord = null;
    try {
      let imageElement = state.currentImage.el;
      if (!imageElement) {
        imageElement = await loadImageElement(state.currentImage.src);
        state.currentImage.el = imageElement;
      }

      const result = await detector.detect(imageElement, state.settings);
      const detections = normalizeDetections(result.detections);

      if (!state.currentImage.storage) {
        try {
          const storageRef = await imageToStorageRef(imageElement, 960, 0.82);
          state.currentImage.storage = storageRef;
        } catch (error) {
          console.warn("历史记录缩略图生成失败：", error);
        }
      }

      savedRecord = {
        id: `rec-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
        name: state.currentImage.name || "未命名图像",
        createdAt: new Date().toISOString(),
        image: state.currentImage.storage ? { ...state.currentImage.storage } : null,
        detections,
        conf: state.settings.conf,
        iou: state.settings.iou,
        durationMs: result.durationMs,
        demo: false,
        model: MODEL_INFO.name,
        source: state.currentImage.kind === "sample" ? "RDD2022" : "本地上传",
      };

      state.detections = detections;
      state.lastDurationMs = result.durationMs;
      state.busy = false;

      if (savedRecord.image) {
        addHistoryRecord(savedRecord);
      } else {
        toast("检测完成，但图像未能写入本机历史记录", "info");
      }

      renderDetectionPage();
      if (detections.length === 0) {
        toast("检测完成：未发现明显病害", "info");
      } else {
        toast(`检测完成：发现 ${detections.length} 处病害`, "success");
      }
    } catch (error) {
      console.error(error);
      state.busy = false;
      state.error = error && error.message ? error.message : String(error);
      renderDetectionPage();
      toast(`检测失败：${state.error}`, "error");
    }
  }

  /* =========================================================
     detection rendering
     ========================================================= */

  function boxClasses(box) {
    const classes = [];
    if (box[1] < 0.075) classes.push("label-inside");
    if (box[2] > 0.68) classes.push("label-right");
    return classes.join(" ");
  }

  function boxesHtml(detections, interactive) {
    return detections
      .map((detection, index) => {
        const meta = classOf(detection);
        const label = `${meta.zh} ${Math.round(detection.conf * 100)}%`;
        const style = [
          `--box-color:${meta.color}`,
          `left:${(detection.box[0] * 100).toFixed(3)}%`,
          `top:${(detection.box[1] * 100).toFixed(3)}%`,
          `width:${((detection.box[2] - detection.box[0]) * 100).toFixed(3)}%`,
          `height:${((detection.box[3] - detection.box[1]) * 100).toFixed(3)}%`,
          `z-index:${20 - index}`,
        ].join(";");
        const extra = interactive
          ? ` data-index="${index}" role="button" tabindex="0" aria-label="${escapeHtml(`${meta.zh}，置信度 ${Math.round(detection.conf * 100)}%`)}"`
          : "";
        const labelHtml = interactive
          ? `<span class="det-label">${escapeHtml(label)}</span>`
          : `<span class="det-label">${escapeHtml(label)}</span>`;
        return `<div class="det-box ${boxClasses(detection.box)}" style="${style}"${extra}>${labelHtml}</div>`;
      })
      .reverse()
      .join("");
  }

  function emptyResultHtml() {
    return `
      <div class="empty-result">
        <div class="empty-backdrop" aria-hidden="true"></div>
        <span class="empty-scan" aria-hidden="true"></span>
        <div class="empty-content">
          <span class="empty-badge"><i></i>READY TO SCAN</span>
          <h2>等待检测</h2>
          <p>从左侧上传一张道路图像，或使用内置示例，体验完整的本地检测流程。</p>
          <div class="empty-actions">
            <button type="button" class="btn btn-primary" data-action="load-sample" data-sample="sample-01">载入示例开始检测</button>
            <button type="button" class="btn btn-ghost" data-action="choose-file">上传图片</button>
          </div>
        </div>
        <span class="empty-corner">YOLOv8n · 512×512</span>
      </div>
    `;
  }

  function renderResultStage() {
    const wrap = els.resultStageWrap;
    if (!state.currentImage) {
      wrap.innerHTML = emptyResultHtml();
      return;
    }

    const scanning = state.busy;
    const hasResult = Array.isArray(state.detections);
    const hasBoxes = hasResult && state.detections.length > 0;
    const stageClasses = ["stage"];
    if (hasBoxes && !state.showBoxes) stageClasses.push("boxes-hidden");

    const errorHtml = state.error
      ? `<div class="alert alert-error" role="alert">${icon("alert", "icon icon-sm")}<span>${escapeHtml(state.error)}</span></div>`
      : "";

    let hint = "";
    if (!scanning && !hasResult) {
      if (state.model.status === "loading") hint = "模型就绪后自动检测";
      else if (state.model.status === "error") hint = "模型不可用";
      else hint = "点击左侧「开始检测」";
    } else if (!scanning && hasResult && state.detections.length === 0) {
      hint = "未检出明显病害，可尝试降低置信度阈值";
    }

    const boxes = hasBoxes ? boxesHtml(state.detections, true) : "";
    const scanningHtml = scanning
      ? `<div class="stage-scan" aria-hidden="true"><span class="scan-line"></span><span class="scan-badge"><span class="scan-dot"></span>AI 正在分析…</span></div>`
      : "";
    const hintHtml = hint ? `<div class="stage-hint">${escapeHtml(hint)}</div>` : "";

    wrap.innerHTML = `
      ${errorHtml}
      <div class="stage-shell">
        <div class="${stageClasses.join(" ")}">
          <img class="stage-image" src="${escapeHtml(state.currentImage.src)}" alt="${escapeHtml(`检测图像：${state.currentImage.name}`)}" draggable="false">
          <div class="box-layer">${boxes}</div>
          ${scanningHtml}
          ${hintHtml}
        </div>
      </div>
    `;
  }

  function renderResultMeta() {
    const container = els.resultMeta;
    if (!Array.isArray(state.detections)) {
      container.hidden = true;
      container.innerHTML = "";
      return;
    }
    const detections = state.detections;
    const risk = assessRisk(detections);
    const average = averageConfidence(detections);
    const duration = formatMs(state.lastDurationMs);
    const parts = [
      `<span class="risk-pill risk-${risk.key}" title="基于病害类型与检出数量的启发式参考">${risk.zh}</span>`,
      `<span class="meta-item">检出 <strong>${detections.length}</strong> 处</span>`,
    ];
    if (average != null) {
      parts.push(`<span class="meta-sep"></span><span class="meta-item">平均置信度 <strong>${formatConfidence(average)}</strong></span>`);
    }
    if (duration) {
      parts.push(`<span class="meta-sep"></span><span class="meta-item">推理耗时 <strong>${duration}</strong></span>`);
    }
    if (state.loadedFromHistory) {
      parts.push(`<span class="meta-sep"></span><span class="meta-item">${icon("history", "icon icon-xs")} 历史记录</span>`);
    }
    container.innerHTML = parts.join("");
    container.hidden = false;
  }

  function renderResultActions() {
    const hasResult = Array.isArray(state.detections);
    els.resultActions.hidden = !hasResult;
    if (!hasResult) return;
    const hasBoxes = state.detections.length > 0;
    els.toggleBoxesBtn.hidden = !hasBoxes;
    els.toggleBoxesLabel.textContent = state.showBoxes ? "隐藏标注" : "显示标注";
    const use = els.toggleBoxesBtn.querySelector("use");
    if (use) use.setAttribute("href", state.showBoxes ? "#i-eye" : "#i-eye-off");
  }

  function renderDetail() {
    const detections = state.detections;
    if (!Array.isArray(detections) || detections.length === 0) {
      els.detailPanel.hidden = true;
      els.detailRows.innerHTML = "";
      els.detailSummary.innerHTML = "";
      return;
    }
    els.detailPanel.hidden = false;
    els.detailCount.textContent = String(detections.length);
    const counts = classCounts(detections);
    els.detailSummary.innerHTML = CLASSES.filter((item) => counts[item.id] > 0)
      .map(
        (item) =>
          `<span class="class-summary-chip" style="--c:${item.color};--soft:${item.soft}"><i></i>${item.zh} × ${counts[item.id]}</span>`
      )
      .join("");

    els.detailRows.innerHTML = detections
      .map((detection, index) => {
        const meta = classOf(detection);
        return `
          <tr class="detail-row" data-index="${index}">
            <td class="row-index">${String(index + 1).padStart(2, "0")}</td>
            <td>
              <span class="class-tag">
                <i class="class-dot" style="--c:${meta.color}"></i>${meta.zh}<span class="code-tag">${meta.code}</span>
              </span>
            </td>
            <td>
              <div class="conf-cell">
                <span class="conf-bar" style="--c:${meta.color}"><i style="width:${(detection.conf * 100).toFixed(1)}%"></i></span>
                <span class="conf-value">${detection.conf.toFixed(2)}</span>
              </div>
            </td>
            <td class="area-cell">${formatArea(detection.box)}</td>
            <td class="pos-cell">${positionLabel(detection.box)}</td>
          </tr>
        `;
      })
      .join("");
  }

  function renderSelectedFile() {
    const image = state.currentImage;
    if (!image) {
      els.dropzone.hidden = false;
      els.selectedFile.hidden = true;
      return;
    }
    els.dropzone.hidden = true;
    els.selectedFile.hidden = false;
    els.selectedThumb.src = image.src;
    els.selectedThumb.alt = image.name ? `已选择：${image.name}` : "已选择的道路图像";
    els.selectedName.textContent = image.name || "未命名图像";
    let meta = `${image.width} × ${image.height}`;
    if (image.kind === "upload" && image.size != null) meta += ` · ${formatBytes(image.size)}`;
    else if (image.kind === "sample") meta += " · 示例图像";
    else if (image.kind === "history") meta += " · 历史记录";
    els.selectedMeta.textContent = meta;
  }

  function updateSampleActive() {
    const currentSample = state.currentImage && state.currentImage.sampleId;
    $$(".sample-thumb", els.sampleList).forEach((button) => {
      button.classList.toggle("is-active", button.dataset.sample === currentSample);
    });
  }

  function renderDetectionPage() {
    renderSelectedFile();
    updateSampleActive();
    renderResultActions();
    renderResultMeta();
    renderResultStage();
    renderDetail();
    updateDetectButton();
  }

  function applyActiveDetectionClasses() {
    const active = state.activeDetection;
    $$(".det-box", els.resultStageWrap).forEach((box) => {
      box.classList.toggle("is-active", active != null && Number(box.dataset.index) === active);
    });
    $$(".detail-row", els.detailRows).forEach((row) => {
      row.classList.toggle("is-active", active != null && Number(row.dataset.index) === active);
    });
  }

  function selectDetection(index) {
    if (!Array.isArray(state.detections) || index < 0 || index >= state.detections.length) return;
    state.activeDetection = state.activeDetection === index ? null : index;
    if (state.activeDetection != null && !state.showBoxes) {
      state.showBoxes = true;
      renderResultStage();
      renderResultActions();
    }
    applyActiveDetectionClasses();
  }

  function toggleBoxes() {
    if (!Array.isArray(state.detections) || state.detections.length === 0) return;
    state.showBoxes = !state.showBoxes;
    renderResultStage();
    renderResultActions();
    applyActiveDetectionClasses();
  }

  /* =========================================================
     history rendering
     ========================================================= */

  function recordMatchesFilters(record) {
    const query = state.filter.query.trim().toLowerCase();
    if (query) {
      const haystack = [
        record.name.toLowerCase(),
        ...record.detections.map((item) => {
          const meta = classOf(item);
          return `${meta.zh} ${meta.key} ${meta.code}`;
        }),
      ].join(" ");
      if (!haystack.includes(query)) return false;
    }
    if (state.filter.cls !== "all") {
      if (!record.detections.some((item) => String(item.cls) === String(state.filter.cls))) return false;
    }
    if (state.filter.risk !== "all") {
      if (assessRisk(record.detections).key !== state.filter.risk) return false;
    }
    return true;
  }

  function getFilteredHistory() {
    return state.history.filter(recordMatchesFilters);
  }

  function renderHistoryFilterChips() {
    const chips = [
      `<button type="button" class="filter-chip is-active" data-cls="all" style="--chip-color:var(--accent);--chip-soft:rgba(62,226,180,.075)">全部</button>`,
      ...CLASSES.map(
        (item) =>
          `<button type="button" class="filter-chip" data-cls="${item.id}" style="--chip-color:${item.color};--chip-soft:${item.soft}"><i></i>${item.short}</button>`
      ),
    ];
    els.historyFilters.innerHTML = chips.join("");
  }

  function updateHistoryFilterUI() {
    $$(".filter-chip", els.historyFilters).forEach((button) => {
      button.classList.toggle("is-active", button.dataset.cls === state.filter.cls);
    });
  }

  function resetHistoryFilters() {
    state.filter = { query: "", cls: "all", risk: "all" };
    if (els.historySearch) els.historySearch.value = "";
    if (els.historyRisk) els.historyRisk.value = "all";
    updateHistoryFilterUI();
  }

  function emptyPanelHtml(iconName, title, text, actions) {
    return `
      <div class="empty-icon">${icon(iconName)}</div>
      <h2>${escapeHtml(title)}</h2>
      <p>${escapeHtml(text)}</p>
      <div class="empty-actions">${actions || ""}</div>
    `;
  }

  function historyCardHtml(record) {
    const counts = classCounts(record.detections);
    const risk = assessRisk(record.detections);
    const average = averageConfidence(record.detections);
    const chips = CLASSES.filter((item) => counts[item.id] > 0)
      .map(
        (item) =>
          `<span class="class-chip" style="--c:${item.color}"><i></i>${item.zh} ×${counts[item.id]}</span>`
      )
      .join("");
    return `
      <article class="history-card" data-id="${escapeHtml(record.id)}">
        <button type="button" class="history-thumb" data-action="view-history" data-id="${escapeHtml(record.id)}" aria-label="查看检测结果：${escapeHtml(record.name)}">
          <img src="${escapeHtml(record.image.src)}" alt="" loading="lazy">
          <span class="risk-badge risk-${risk.key}">${risk.zh}</span>
          ${record.demo ? '<span class="demo-badge">示例</span>' : ""}
        </button>
        <div class="history-body">
          <div class="history-top">
            <strong class="history-name" title="${escapeHtml(record.name)}">${escapeHtml(record.name)}</strong>
            <span class="history-time">${escapeHtml(formatRecordTime(record.createdAt))}</span>
          </div>
          <div class="history-chips">${chips || '<span class="class-chip">未检出病害</span>'}</div>
          <div class="history-meta">
            <span>病害 <strong>${record.detections.length}</strong> 处</span>
            <span>平均置信度 <strong>${average != null ? formatConfidence(average) : "—"}</strong></span>
          </div>
          <div class="history-actions">
            <button type="button" class="btn btn-ghost btn-sm" data-action="view-history" data-id="${escapeHtml(record.id)}">查看结果 ${icon("arrow-right", "icon icon-xs")}</button>
            <button type="button" class="icon-btn" data-action="delete-history" data-id="${escapeHtml(record.id)}" aria-label="删除记录：${escapeHtml(record.name)}" title="删除记录">${icon("trash")}</button>
          </div>
        </div>
      </article>
    `;
  }

  function renderHistory() {
    const filtered = getFilteredHistory();
    const hasFilters = Boolean(state.filter.query.trim()) || state.filter.cls !== "all" || state.filter.risk !== "all";
    els.historyCount.textContent = hasFilters
      ? `${filtered.length} / ${state.history.length} 条`
      : `共 ${state.history.length} 条`;
    els.exportHistoryBtn.disabled = filtered.length === 0;
    els.clearHistoryBtn.disabled = state.history.length === 0;

    if (filtered.length === 0) {
      els.historyGrid.innerHTML = "";
      els.historyEmpty.hidden = false;
      if (state.history.length === 0) {
        els.historyEmpty.innerHTML = emptyPanelHtml(
          "history",
          "还没有检测记录",
          "前往检测中心上传一张道路图像，或恢复内置示例记录，快速体验检测与统计功能。",
          `<button type="button" class="btn btn-primary" data-action="goto-detect">开始检测</button>
           <button type="button" class="btn btn-ghost" data-action="restore-samples">恢复示例记录</button>`
        );
      } else {
        els.historyEmpty.innerHTML = emptyPanelHtml(
          "search",
          "没有符合条件的记录",
          "当前搜索或筛选条件下没有找到记录，试试调整关键词或清除筛选。",
          `<button type="button" class="btn btn-primary" data-action="clear-filters">清除筛选</button>`
        );
      }
      return;
    }

    els.historyEmpty.hidden = true;
    els.historyGrid.innerHTML = filtered.map(historyCardHtml).join("");
  }

  /* =========================================================
     analytics rendering
     ========================================================= */

  function toneStyle(tone) {
    const value = TONES[tone] || TONES.teal;
    return `--stat-color:${value.color};--stat-bg:${value.bg};--stat-border:${value.border}`;
  }

  function renderStats(container, items) {
    container.innerHTML = items
      .map(
        (item) => `
        <div class="stat-card" style="${toneStyle(item.tone)}">
          <span class="stat-icon">${icon(item.icon)}</span>
          <div class="stat-copy">
            <span class="stat-label">${escapeHtml(item.label)}</span>
            <span class="stat-value">${escapeHtml(item.value)}${item.unit ? `<small>${escapeHtml(item.unit)}</small>` : ""}</span>
            <span class="stat-sub">${escapeHtml(item.sub)}</span>
          </div>
        </div>
      `
      )
      .join("");
  }

  function updateNavCount() {
    els.navCount.textContent = String(state.history.length);
    els.navCount.hidden = state.history.length === 0;
  }

  function updateOverviewStats() {
    const totalDetections = countAllDetections(state.history);
    const potholes = state.history.reduce(
      (sum, record) => sum + record.detections.filter((item) => item.cls === 3).length,
      0
    );
    const average = averageAllConfidence(state.history);
    renderStats(els.overviewStats, [
      {
        label: "累计检测图像",
        value: String(state.history.length),
        unit: "张",
        sub: "保存在本机的检测记录",
        icon: "history",
        tone: "teal",
      },
      {
        label: "累计检出病害",
        value: String(totalDetections),
        unit: "处",
        sub: "裂缝、龟裂、坑槽与路面修补",
        icon: "target",
        tone: "blue",
      },
      {
        label: "坑槽检出",
        value: String(potholes),
        unit: "处",
        sub: "建议优先安排现场复核",
        icon: "alert",
        tone: "red",
      },
      {
        label: "平均置信度",
        value: average != null ? (average * 100).toFixed(1) : "—",
        unit: average != null ? "%" : "",
        sub: average != null ? "全部检出结果均值" : "暂无检出结果",
        icon: "gauge",
        tone: "amber",
      },
    ]);
    renderAnalyticsStats();
  }

  function renderAnalyticsStats() {
    if (!els.analyticsStats) return;
    const totalDetections = countAllDetections(state.history);
    const average = averageAllConfidence(state.history);
    const highRisk = state.history.filter((record) => assessRisk(record.detections).key === "high").length;
    renderStats(els.analyticsStats, [
      {
        label: "检测记录",
        value: String(state.history.length),
        unit: "条",
        sub: "本机保存的全部记录",
        icon: "history",
        tone: "teal",
      },
      {
        label: "病害总数",
        value: String(totalDetections),
        unit: "处",
        sub: "全部记录合计",
        icon: "target",
        tone: "blue",
      },
      {
        label: "平均置信度",
        value: average != null ? (average * 100).toFixed(1) : "—",
        unit: average != null ? "%" : "",
        sub: average != null ? "检出结果均值" : "暂无检出结果",
        icon: "gauge",
        tone: "amber",
      },
      {
        label: "高风险记录",
        value: String(highRisk),
        unit: "条",
        sub: "建议优先复核",
        icon: "alert",
        tone: "red",
      },
    ]);
  }

  function smoothPath(points) {
    if (points.length === 0) return "";
    if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
    let path = `M ${points[0].x} ${points[0].y}`;
    for (let index = 0; index < points.length - 1; index += 1) {
      const p0 = points[index - 1] || points[index];
      const p1 = points[index];
      const p2 = points[index + 1];
      const p3 = points[index + 2] || p2;
      const cp1x = p1.x + (p2.x - p0.x) / 6;
      const cp1y = p1.y + (p2.y - p0.y) / 6;
      const cp2x = p2.x - (p3.x - p1.x) / 6;
      const cp2y = p2.y - (p3.y - p1.y) / 6;
      path += ` C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)}, ${cp2x.toFixed(2)} ${cp2y.toFixed(2)}, ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
    }
    return path;
  }

  function renderTrend(history) {
    const ordered = [...history]
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
      .slice(-8);
    const counts = ordered.map((record) => record.detections.length);
    const maxCount = Math.max(0, ...counts);
    const yMax = maxCount <= 4 ? 4 : Math.ceil(maxCount / 2) * 2;
    const left = 38;
    const right = 18;
    const top = 24;
    const plotHeight = 184;
    const width = 640;
    const height = 250;
    const bottom = top + plotHeight;
    const plotWidth = width - left - right;
    const points = ordered.map((record, index) => {
      const x = ordered.length === 1 ? left + plotWidth / 2 : left + (index * plotWidth) / (ordered.length - 1);
      const y = bottom - (record.detections.length / yMax) * plotHeight;
      return { x, y, count: record.detections.length, record };
    });

    const gridTicks = [
      { value: 0 },
      { value: yMax / 2 },
      { value: yMax },
    ];
    const gridHtml = gridTicks
      .map((tick) => {
        const y = bottom - (tick.value / yMax) * plotHeight;
        const label = Number.isInteger(tick.value) ? tick.value : tick.value.toFixed(1);
        return `<line class="trend-grid-line" x1="${left}" y1="${y.toFixed(1)}" x2="${width - right}" y2="${y.toFixed(1)}"></line>
                <text class="trend-axis-label" x="${left - 10}" y="${(y + 3.5).toFixed(1)}" text-anchor="end">${label}</text>`;
      })
      .join("");

    const linePath = smoothPath(points);
    const first = points[0];
    const last = points[points.length - 1];
    const areaPath = points.length
      ? `${linePath} L ${last.x.toFixed(2)} ${bottom} L ${first.x.toFixed(2)} ${bottom} Z`
      : "";

    const xLabels = ordered
      .map((record, index) => {
        const date = new Date(record.createdAt);
        const previous = index > 0 ? new Date(ordered[index - 1].createdAt) : null;
        return `<text class="trend-axis-label" x="${points[index].x.toFixed(1)}" y="${height - 16}" text-anchor="middle">${formatTrendLabel(date, previous)}</text>`;
      })
      .join("");

    const dots = points
      .map(
        (point) => `
        <g>
          <title>${escapeHtml(formatRecordTime(point.record.createdAt))} · ${point.count} 处病害</title>
          <circle class="trend-dot-halo" cx="${point.x.toFixed(1)}" cy="${point.y.toFixed(1)}" r="8"></circle>
          <circle class="trend-dot" cx="${point.x.toFixed(1)}" cy="${point.y.toFixed(1)}" r="3.6"></circle>
          ${point.count > 0 ? `<text class="trend-value-label" x="${point.x.toFixed(1)}" y="${(point.y - 11).toFixed(1)}" text-anchor="middle">${point.count}</text>` : ""}
        </g>
      `
      )
      .join("");

    els.trendChart.innerHTML = `
      <svg class="trend-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="最近检测趋势图：按时间顺序展示每张图像检出的病害数量">
        <defs>
          <linearGradient id="trendArea" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stop-color="#3ee2b4" stop-opacity="0.24"></stop>
            <stop offset="1" stop-color="#3ee2b4" stop-opacity="0"></stop>
          </linearGradient>
        </defs>
        ${gridHtml}
        ${areaPath ? `<path class="trend-area" d="${areaPath}"></path>` : ""}
        ${linePath ? `<path class="trend-line" d="${linePath}"></path>` : ""}
        ${dots}
        ${xLabels}
      </svg>
    `;
  }

  function renderDonut(history) {
    const counts = Object.fromEntries(CLASSES.map((item) => [item.id, 0]));
    history.forEach((record) => {
      record.detections.forEach((detection) => {
        counts[detection.cls] = (counts[detection.cls] || 0) + 1;
      });
    });
    const total = Object.values(counts).reduce((sum, value) => sum + value, 0);
    const segments = [];
    let cumulative = 0;
    CLASSES.forEach((item) => {
      if (counts[item.id] > 0 && total > 0) {
        const start = (cumulative / total) * 100;
        cumulative += counts[item.id];
        const end = (cumulative / total) * 100;
        segments.push(`${item.color} ${start.toFixed(2)}% ${end.toFixed(2)}%`);
      }
    });
    els.classDonut.style.background = segments.length ? `conic-gradient(${segments.join(", ")})` : "conic-gradient(var(--border) 0 100%)";
    els.donutTotal.textContent = String(total);
    els.classLegend.innerHTML = CLASSES.map((item) => {
      const count = counts[item.id];
      const percent = total > 0 ? ((count / total) * 100).toFixed(1) : "0.0";
      return `
        <div class="legend-item" style="--c:${item.color}">
          <span class="legend-dot"></span>
          <span class="legend-name">${item.zh}</span>
          <span class="legend-count">${count}</span>
          <span class="legend-pct">${percent}%</span>
        </div>
      `;
    }).join("");
  }

  function renderConfidenceBars(history) {
    const stats = CLASSES.map((item) => {
      const values = [];
      history.forEach((record) => {
        record.detections.forEach((detection) => {
          if (detection.cls === item.id) values.push(detection.conf);
        });
      });
      return {
        item,
        average: values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null,
      };
    });
    els.confidenceBars.innerHTML = `
      <div class="conf-body">
        ${stats
          .map(
            ({ item, average }) => `
            <div class="conf-row" style="--c:${item.color}">
              <div class="conf-row-head">
                <span class="conf-name"><i class="class-dot" style="--c:${item.color}"></i>${item.zh}<span class="code-tag">${item.code}</span></span>
                <span class="conf-value">${average != null ? formatConfidence(average) : "—"}</span>
              </div>
              <div class="conf-track"><div class="conf-fill" style="width:${average != null ? (average * 100).toFixed(1) : 0}%"></div></div>
            </div>
          `
          )
          .join("")}
      </div>
    `;
  }

  function renderAdvice(history) {
    const counts = Object.fromEntries(CLASSES.map((item) => [item.id, 0]));
    let total = 0;
    history.forEach((record) => {
      record.detections.forEach((detection) => {
        counts[detection.cls] = (counts[detection.cls] || 0) + 1;
        total += 1;
      });
    });

    if (total === 0) {
      els.adviceContent.innerHTML = `
        <div class="advice-body">
          <div class="advice-callout">${icon("check-circle", "icon icon-sm")}<span>历史记录中暂未检出明显病害，整体路况较为平稳。</span></div>
          <div class="advice-footer">风险等级与养护建议为启发式参考，请结合现场复核与养护规范综合判断。</div>
        </div>
      `;
      return;
    }

    const highCount = history.filter((record) => assessRisk(record.detections).key === "high").length;
    const mediumCount = history.filter((record) => assessRisk(record.detections).key === "medium").length;
    let callout = "";
    if (highCount > 0) {
      callout = `<div class="advice-callout is-high">${icon("alert", "icon icon-sm")}<span>有 <strong>${highCount}</strong> 条高风险记录，建议优先安排现场复核，重点关注坑槽与龟裂区域。</span></div>`;
    } else if (mediumCount > 0) {
      callout = `<div class="advice-callout is-medium">${icon("info", "icon icon-sm")}<span>有 <strong>${mediumCount}</strong> 条中风险记录，建议纳入近期养护计划并持续跟踪裂缝发展。</span></div>`;
    } else {
      callout = `<div class="advice-callout">${icon("check-circle", "icon icon-sm")}<span>暂未发现中高风险记录，路面总体状态较为平稳。</span></div>`;
    }

    const priority = { 3: 4, 2: 3, 1: 2, 0: 1, 4: 0 };
    const items = CLASSES.filter((item) => counts[item.id] > 0)
      .sort((a, b) => priority[b.id] - priority[a.id] || counts[b.id] - counts[a.id])
      .slice(0, 4)
      .map(
        (item) =>
          `<div class="advice-item" style="--c:${item.color}">${icon("check-circle", "icon icon-sm")}<span><strong>${item.zh}（${counts[item.id]} 处）：</strong>${item.advice}</span></div>`
      )
      .join("");

    els.adviceContent.innerHTML = `
      <div class="advice-body">
        ${callout}
        <div class="advice-list">${items}</div>
        <div class="advice-footer">风险等级与养护建议为启发式参考，请结合现场复核与养护规范综合判断。</div>
      </div>
    `;
  }

  function renderAnalytics() {
    renderAnalyticsStats();
    if (state.history.length === 0) {
      els.analyticsContent.hidden = true;
      els.analyticsEmpty.hidden = false;
      els.analyticsEmpty.innerHTML = emptyPanelHtml(
        "chart",
        "暂无分析数据",
        "完成第一次检测后，这里会生成病害类型分布、检测趋势与养护建议。也可以先恢复内置示例记录查看效果。",
        `<button type="button" class="btn btn-primary" data-action="goto-detect">前往检测中心</button>
         <button type="button" class="btn btn-ghost" data-action="restore-samples">恢复示例记录</button>`
      );
      return;
    }
    els.analyticsContent.hidden = false;
    els.analyticsEmpty.hidden = true;
    renderDonut(state.history);
    renderTrend(state.history);
    renderConfidenceBars(state.history);
    renderAdvice(state.history);
  }

  /* =========================================================
     AI assistant (lightweight agent)
     ========================================================= */

  const AGENT_GREETING =
    "你好，我是道路病害分析助手。可以结合当前检测结果、历史统计和养护规范，为你分析风险并给出养护建议。";

  function formatAgentTime(value) {
    const date = value ? new Date(value) : new Date();
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  }

  function formatAgentText(value) {
    let text = escapeHtml(value == null ? "" : value);
    text = text.replace(/\*\*([\s\S]*?)\*\*/g, "<strong>$1</strong>");
    text = text.replace(/^#{1,6}\s*(.+)$/gm, "<strong>$1</strong>");
    text = text.replace(/`([^`\n]+)`/g, "<code>$1</code>");
    return text;
  }

  function agentHistorySummary() {
    if (!state.history.length) return null;
    const counts = {};
    CLASSES.forEach((item) => {
      counts[item.id] = 0;
    });
    state.history.forEach((record) => {
      record.detections.forEach((detection) => {
        if (counts[detection.cls] != null) counts[detection.cls] += 1;
      });
    });
    return {
      records: state.history.length,
      total: countAllDetections(state.history),
      average: averageAllConfidence(state.history),
      high: state.history.filter((record) => assessRisk(record.detections).key === "high").length,
      medium: state.history.filter((record) => assessRisk(record.detections).key === "medium").length,
      counts,
    };
  }

  function buildAgentContext() {
    const parts = [];
    if (state.currentImage) {
      const size =
        state.currentImage.width && state.currentImage.height
          ? `（${state.currentImage.width} × ${state.currentImage.height}）`
          : "";
      parts.push(`当前图像：${state.currentImage.name || "未命名图像"}${size}`);
    }

    if (state.detections && state.detections.length) {
      const counts = classCounts(state.detections);
      const risk = assessRisk(state.detections);
      const average = averageConfidence(state.detections);
      parts.push(
        `当前检测：共 ${state.detections.length} 处目标，风险等级：${risk.zh}，平均置信度：${
          average != null ? `${(average * 100).toFixed(1)}%` : "暂无"
        }。`
      );
      parts.push(
        "类别统计：" +
          CLASSES.map((item) => `${item.code} ${item.zh} ×${counts[item.id]}`).join("，")
      );
      parts.push(`参数：置信度阈值 ${state.settings.conf}，NMS IoU ${state.settings.iou}。`);
      const presentClasses = CLASSES.filter((item) => counts[item.id] > 0);
      parts.push(
        "养护参考（前端知识库）：" +
          presentClasses.map((item) => `${item.code} ${item.zh}：${item.advice}`).join("；")
      );
      parts.push("当前检测明细（按置信度降序）：");
      state.detections.slice(0, 10).forEach((item, index) => {
        const cls = classOf(item);
        parts.push(
          `${index + 1}. ${cls.code} ${cls.zh}，置信度 ${(item.conf * 100).toFixed(1)}%，框面积占比 ${(
            getBoxArea(item.box) * 100
          ).toFixed(1)}%`
        );
      });
      if (state.detections.length > 10) {
        parts.push(`其余 ${state.detections.length - 10} 处未列出。`);
      }
    } else if (state.currentImage) {
      parts.push("当前图像尚未生成检测结果。");
    } else {
      parts.push("当前没有载入检测图像。");
    }

    const summary = agentHistorySummary();
    if (summary) {
      parts.push(
        `历史检测：${summary.records} 条记录，累计 ${summary.total} 处目标，平均置信度 ${
          summary.average != null ? `${(summary.average * 100).toFixed(1)}%` : "暂无"
        }，高风险 ${summary.high} 条，中风险 ${summary.medium} 条。`
      );
      parts.push(
        "历史类别统计：" +
          CLASSES.map((item) => `${item.code} ${item.zh} ×${summary.counts[item.id]}`).join("，")
      );
      parts.push(
        "最近记录：" +
          state.history
            .slice(0, 3)
            .map((record) => `${record.name}（${formatRecordTime(record.createdAt)}，${record.detections.length} 处）`)
            .join("；")
      );
    } else {
      parts.push("暂无历史检测记录。");
    }

    const featureContext = window.RoadFeatures && typeof window.RoadFeatures.getAgentContext === "function"
      ? window.RoadFeatures.getAgentContext()
      : "";
    if (featureContext) parts.push(featureContext);
    if (!state.currentImage && !state.history.length && !featureContext) return "";
    return parts.join("\n");
  }

  function renderAgentContext() {
    if (!els.agentContext) return;
    const image = state.currentImage;
    const detections = state.detections;
    const summary = agentHistorySummary();
    if (!image && !summary) {
      els.agentContext.innerHTML = `
        <div class="agent-context-empty">
          <span>还没有检测结果。完成一次检测后，检测内容会自动进入 AI 助手的上下文。</span>
          <button type="button" class="btn btn-ghost btn-sm" data-action="goto-detect">前往检测中心</button>
        </div>
      `;
      if (els.agentContextBadge) els.agentContextBadge.textContent = "暂无";
      return;
    }

    const pieces = [];
    if (image) {
      const sizeText =
        image.width && image.height ? `${image.width} × ${image.height}` : "当前图像";
      pieces.push(`
        <div class="agent-context-image">
          <img src="${escapeHtml(image.src)}" alt="当前检测图像">
          <div class="agent-context-image-copy">
            <strong>${escapeHtml(image.name || "未命名图像")}</strong>
            <span>${escapeHtml(sizeText)}</span>
          </div>
        </div>
      `);
      if (detections && detections.length) {
        const risk = assessRisk(detections);
        const counts = classCounts(detections);
        pieces.push(`
          <div class="agent-context-stats">
            <div class="agent-context-stat"><span>当前目标</span><strong>${detections.length}</strong></div>
            <div class="agent-context-stat"><span>风险等级</span><strong class="risk-${escapeHtml(risk.key)}">${escapeHtml(risk.zh)}</strong></div>
            <div class="agent-context-stat"><span>历史记录</span><strong>${state.history.length}</strong></div>
            <div class="agent-context-stat"><span>累计目标</span><strong>${summary ? summary.total : 0}</strong></div>
          </div>
        `);
        const chips = CLASSES.filter((item) => counts[item.id] > 0)
          .map(
            (item) =>
              `<span class="agent-class-chip" style="color:${escapeHtml(item.color)}"><i></i>${escapeHtml(item.code)} ×${counts[item.id]}</span>`
          )
          .join("");
        if (chips) pieces.push(`<div class="agent-context-classes">${chips}</div>`);
      } else {
        pieces.push(`<div class="agent-context-history">当前图像还没有检测结果，完成检测后会进入上下文。</div>`);
      }
    } else {
      pieces.push(`
        <div class="agent-context-empty">
          <span>当前没有打开的检测图像。</span>
          <button type="button" class="btn btn-ghost btn-sm" data-action="goto-detect">前往检测中心</button>
        </div>
      `);
    }

    if (summary) {
      pieces.push(
        `<div class="agent-context-history">历史：${summary.records} 条 · 累计 ${summary.total} 处 · 高风险 ${summary.high} 条 · 中风险 ${summary.medium} 条</div>`
      );
    }
    els.agentContext.innerHTML = pieces.join("");
    if (els.agentContextBadge) els.agentContextBadge.textContent = image ? "实时" : "仅历史";
  }

  function updateAgentHealthUI() {
    if (!els.agentHealthChip || !els.agentStatusBadge) return;
    els.agentHealthChip.classList.remove("is-loading", "is-ok", "is-error");
    els.agentStatusBadge.classList.remove("is-ok", "is-error");

    if (state.agent.healthLoading) {
      els.agentHealthChip.classList.add("is-loading");
      els.agentHealthChipText.textContent = "检查服务";
      els.agentStatusBadge.textContent = "检查服务中…";
      els.agentHealthChip.removeAttribute("title");
      els.agentStatusBadge.removeAttribute("title");
      return;
    }

    if (state.agent.health && state.agent.health.ok) {
      const title = `${state.agent.health.model} · ${state.agent.health.base_url}`;
      els.agentHealthChip.classList.add("is-ok");
      els.agentHealthChipText.textContent = "本地 AI 已就绪";
      els.agentStatusBadge.classList.add("is-ok");
      els.agentStatusBadge.textContent = "AI 就绪";
      els.agentHealthChip.title = title;
      els.agentStatusBadge.title = title;
      return;
    }

    if (state.agent.health) {
      const error = state.agent.health.error || "Agent 服务不可用";
      els.agentHealthChip.classList.add("is-error");
      els.agentHealthChipText.textContent = "AI 不可用";
      els.agentStatusBadge.classList.add("is-error");
      els.agentStatusBadge.textContent = "AI 不可用";
      els.agentHealthChip.title = error;
      els.agentStatusBadge.title = error;
      return;
    }

    els.agentHealthChip.classList.add("is-loading");
    els.agentHealthChipText.textContent = "检查服务";
    els.agentStatusBadge.textContent = "检查服务中…";
  }

  function renderAgentModelInfo() {
    if (!els.agentModelInfo) return;
    const health = state.agent.health;
    const tools = ["detect_damage", "get_damage_stats", "query_maintenance_spec"]
      .map((name) => `<span class="agent-tool">${escapeHtml(name)}</span>`)
      .join("");

    if (state.agent.healthLoading) {
      els.agentModelInfo.innerHTML = `<div class="agent-model-empty">正在检查本地 Agent 服务…</div>`;
      return;
    }
    if (!health) {
      els.agentModelInfo.innerHTML = `<div class="agent-model-empty">正在等待服务检查。</div>`;
      return;
    }

    const modelRows = `
      <div class="agent-info-rows">
        <div class="agent-info-row"><span>模型</span><strong>${escapeHtml(health.model || "未配置")}</strong></div>
        <div class="agent-info-row"><span>服务地址</span><strong>${escapeHtml(health.base_url || "未配置")}</strong></div>
        <div class="agent-info-row"><span>工具</span><strong>${health.ok ? "3 个已就绪" : "待检查"}</strong></div>
      </div>
    `;

    if (!health.ok) {
      els.agentModelInfo.innerHTML = `
        <div class="agent-health-row is-error"><i></i><span>${escapeHtml(health.error || "Agent 服务不可用")}</span></div>
        <div class="agent-info-note">请确认本机 Ollama 已启动，且已使用项目虚拟环境启动页面（start_frontend.bat 或 serve.py）。模型与工具需要 openai、onnxruntime 等依赖。</div>
        ${modelRows}
      `;
      return;
    }

    els.agentModelInfo.innerHTML = `
      <div class="agent-health-row"><i></i><span>Ollama 已连接</span></div>
      ${modelRows}
      <div class="agent-tools">${tools}</div>
      <div class="agent-info-note">AI 输出仅作为辅助参考，请结合现场复核与养护规范综合判断。</div>
    `;
  }

  function renderAgentMessages() {
    if (!els.chatMessages) return;
    const blocks = state.agent.messages
      .map((message) => {
        const isUser = message.role === "user";
        const isError = Boolean(message.error);
        const meta = [];
        if (!isUser && message.steps) meta.push(`${message.steps} 步`);
        if (!isUser && typeof message.elapsed_ms === "number") {
          meta.push(`${(message.elapsed_ms / 1000).toFixed(1)} 秒`);
        }
        const metaText = meta.length ? `<span>${escapeHtml(meta.join(" · "))}</span>` : "";
        const trace =
          !isUser && Array.isArray(message.tool_trace) && message.tool_trace.length
            ? `<details class="chat-trace"><summary>工具调用 ${message.tool_trace.length} 次</summary><pre>${escapeHtml(
                JSON.stringify(message.tool_trace, null, 2)
              )}</pre></details>`
            : "";
        return `
          <div class="chat-message ${isUser ? "is-user" : "is-assistant"} ${isError ? "is-error" : ""}">
            <div class="chat-avatar">${isUser ? "我" : icon("sparkle", "icon icon-sm")}</div>
            <div class="chat-body">
              <div class="chat-meta">${isUser ? "我" : "AI 助手"} <span>${escapeHtml(formatAgentTime(message.at))}</span>${metaText}</div>
              <div class="chat-bubble">${isUser ? escapeHtml(message.content || "") : formatAgentText(message.content || "")}</div>
              ${trace}
            </div>
          </div>
        `;
      })
      .join("");

    const typing = state.agent.busy
      ? `
        <div class="chat-message is-assistant chat-typing">
          <div class="chat-avatar">${icon("sparkle", "icon icon-sm")}</div>
          <div class="chat-body">
            <div class="chat-meta">AI 助手</div>
            <div class="chat-bubble"><span>正在思考</span><span class="chat-typing-dots"><i></i><i></i><i></i></span></div>
          </div>
        </div>
      `
      : "";

    els.chatMessages.innerHTML = blocks + typing;
    requestAnimationFrame(() => {
      els.chatMessages.scrollTop = els.chatMessages.scrollHeight;
    });
  }

  function updateAgentControls() {
    if (!els.chatSend) return;
    els.chatSend.disabled = state.agent.busy;
    const label = els.chatSend.querySelector("span");
    if (label) label.textContent = state.agent.busy ? "思考中" : "发送";
    if (els.chatSuggestions) {
      $$(".suggestion-chip", els.chatSuggestions).forEach((button) => {
        button.disabled = state.agent.busy;
      });
    }
  }

  function renderAgentPage() {
    if (!state.agent.greeted) {
      state.agent.messages.push({
        role: "assistant",
        content: AGENT_GREETING,
        at: new Date().toISOString(),
      });
      state.agent.greeted = true;
    }
    if (els.chatUseContext) els.chatUseContext.checked = state.agent.useContext;
    renderAgentContext();
    updateAgentHealthUI();
    renderAgentModelInfo();
    renderAgentMessages();
    updateAgentControls();
    if (!state.agent.health && !state.agent.healthLoading) checkAgentHealth();
  }

  async function checkAgentHealth(force) {
    if (state.agent.healthLoading) return;
    if (!force && state.agent.health) return;
    state.agent.healthLoading = true;
    updateAgentHealthUI();
    renderAgentModelInfo();
    try {
      const response = await fetch("/api/agent/health", { cache: "no-store" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const detail =
          data.error ||
          (response.status === 404
            ? "未找到 Agent 接口，请使用 start_frontend.bat 或 serve.py 启动页面。"
            : `HTTP ${response.status}`);
        throw new Error(detail);
      }
      state.agent.health = data;
    } catch (error) {
      state.agent.health = {
        ok: false,
        agent: false,
        ollama: false,
        error: error && error.message ? error.message : "无法连接 Agent 服务",
      };
    } finally {
      state.agent.healthLoading = false;
      updateAgentHealthUI();
      renderAgentModelInfo();
    }
  }

  async function sendAgentMessage(text) {
    if (state.agent.busy) return;
    const message = String(text || "").trim();
    if (!message) return;

    state.agent.messages.push({
      role: "user",
      content: message,
      at: new Date().toISOString(),
    });
    state.agent.busy = true;
    if (els.chatInput) els.chatInput.value = "";
    updateAgentControls();
    renderAgentMessages();

    const context = state.agent.useContext ? buildAgentContext() : "";
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 240000);

    try {
      const response = await fetch("/api/agent/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message, context }),
        signal: controller.signal,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok) {
        const detail =
          data.error ||
          (response.status === 404
            ? "未找到 Agent 接口，请使用 start_frontend.bat 或 serve.py 启动页面。"
            : `请求失败（${response.status}）`);
        throw new Error(detail);
      }
      state.agent.messages.push({
        role: "assistant",
        content: data.answer || "AI 未返回内容。",
        steps: data.steps,
        tool_trace: data.tool_trace,
        elapsed_ms: data.elapsed_ms,
        at: new Date().toISOString(),
      });
    } catch (error) {
      const detail =
        error && error.name === "AbortError"
          ? "AI 响应超时，请稍后重试。"
          : error && error.message
            ? error.message
            : "无法连接 Agent 服务，请确认页面通过 serve.py 启动且 Ollama 正在运行。";
      state.agent.messages.push({
        role: "assistant",
        content: `请求未完成：${detail}`,
        error: true,
        at: new Date().toISOString(),
      });
    } finally {
      window.clearTimeout(timeout);
      state.agent.busy = false;
      updateAgentControls();
      renderAgentMessages();
    }
  }

  /* =========================================================
     chrome and navigation
     ========================================================= */

  function refreshAfterHistoryChange() {
    updateNavCount();
    updateOverviewStats();
    if (state.page === "history") renderHistory();
    if (state.page === "analytics") renderAnalytics();
  }

  function updateTopbarDate() {
    if (!els.todayLabel) return;
    try {
      const formatter = new Intl.DateTimeFormat("zh-CN", {
        year: "numeric",
        month: "long",
        day: "numeric",
        weekday: "long",
      });
      els.todayLabel.textContent = formatter.format(new Date());
    } catch (error) {
      els.todayLabel.textContent = new Date().toLocaleDateString();
    }
  }

  function parseHash() {
    const raw = window.location.hash.replace(/^#\/?/, "");
    return PAGE_META[raw] ? raw : "detect";
  }

  function route(pageName) {
    const page = PAGE_META[pageName] ? pageName : "detect";
    state.page = page;
    $$(".page[data-page]").forEach((section) => {
      section.hidden = section.dataset.page !== page;
    });
    $$(".nav-item").forEach((link) => {
      if (link.dataset.route === page) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    });
    if (els.crumbLabel) els.crumbLabel.textContent = PAGE_META[page].crumb;
    document.title = PAGE_META[page].title;
    closeNav();

    if (page === "detect") renderDetectionPage();
    else if (page === "history") renderHistory();
    else if (page === "analytics") renderAnalytics();
    else if (page === "agent") renderAgentPage();
    else if (page === "reports") {
      if (window.RoadFeatures && typeof window.RoadFeatures.renderReportsPage === "function") {
        window.RoadFeatures.renderReportsPage();
      }
    }
    else if (page === "model") updateModelFields();

    window.scrollTo({ top: 0, behavior: "auto" });
  }

  function initRouter() {
    const raw = window.location.hash.replace(/^#\/?/, "");
    if (!PAGE_META[raw]) {
      window.history.replaceState(null, "", "#detect");
    }
    window.addEventListener("hashchange", () => route(parseHash()));
    route(parseHash());
  }

  function openNav() {
    els.sidebar.classList.add("is-open");
    els.sidebarScrim.hidden = false;
    els.menuBtn.setAttribute("aria-expanded", "true");
    document.body.classList.add("nav-open");
  }

  function closeNav() {
    if (!els.sidebar) return;
    els.sidebar.classList.remove("is-open");
    if (els.sidebarScrim) els.sidebarScrim.hidden = true;
    if (els.menuBtn) els.menuBtn.setAttribute("aria-expanded", "false");
    document.body.classList.remove("nav-open");
  }

  function toggleNav() {
    if (els.sidebar.classList.contains("is-open")) closeNav();
    else openNav();
  }

  function setModelStatus(status, text) {
    state.model.status = status;
    els.modelStatus.classList.remove("is-loading", "is-ready", "is-error");
    els.modelStatus.classList.add(`is-${status}`);
    els.modelStatusText.textContent = text;
    els.modelStatus.title = text;
    updateDetectButton();
  }

  function startModelLoad() {
    if (state.model.status !== "loading") return;
    if (!window.RoadDetector) {
      state.model.status = "error";
      state.model.error = "detector.js 未加载";
      setModelStatus("error", "模型加载失败");
      showModelError(state.model.error);
      return;
    }
    detector = new window.RoadDetector();
    detector
      .load(({ phase, detail }) => {
        if (phase === "model") {
          const progress = detail && Number.isFinite(detail.progress) ? detail.progress : 0;
          state.model.progress = progress;
          setModelStatus("loading", `加载模型 ${Math.round(progress * 100)}%`);
        } else if (phase === "engine") {
          setModelStatus("loading", "初始化推理引擎…");
        } else if (phase === "warmup") {
          setModelStatus("loading", "模型预热中…");
        }
      })
      .then(() => {
        setModelStatus("ready", "模型就绪");
        maybeAutoDetect();
      })
      .catch((error) => {
        console.error(error);
        state.model.error = error && error.message ? error.message : String(error);
        setModelStatus("error", "模型加载失败");
        showModelError(state.model.error);
        toast(`模型加载失败：${state.model.error}`, "error");
      });
  }

  function showModelError(message) {
    if (!els.modelErrorBanner) return;
    els.modelErrorBanner.hidden = false;
    els.modelErrorBanner.innerHTML = `<span class="icon-wrap">${icon("alert", "icon icon-sm")}</span><div><strong>检测模型加载失败</strong><br>${escapeHtml(message)}<br>请通过 <code>start_frontend.bat</code> 启动本地服务，并确认 <code>assets/model</code> 与 <code>assets/ort</code> 文件完整。</div>`;
  }

  /* =========================================================
     exports and downloads
     ========================================================= */

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1200);
  }

  function baseNameWithoutExtension(name) {
    return String(name || "road-image")
      .replace(/\.[^.]+$/, "")
      .replace(/[\\/:*?"<>|]+/g, "_")
      .slice(0, 40) || "road-image";
  }

  function exportJson() {
    if (!Array.isArray(state.detections) || !state.currentImage) return;
    const detections = state.detections.map((detection, index) => {
      const meta = classOf(detection);
      return {
        index: index + 1,
        className: meta.key,
        classZh: meta.zh,
        code: meta.code,
        confidence: Number(detection.conf.toFixed(4)),
        box: detection.box.map((value) => Number(value.toFixed(5))),
        boxAreaRatio: Number(getBoxArea(detection.box).toFixed(5)),
        position: positionLabel(detection.box),
      };
    });
    const payload = {
      system: "路眸 RoadEye",
      model: MODEL_INFO.name,
      image: {
        name: state.currentImage.name,
        width: state.currentImage.width,
        height: state.currentImage.height,
      },
      params: { conf: state.settings.conf, iou: state.settings.iou },
      risk: assessRisk(state.detections).zh,
      durationMs: state.lastDurationMs != null ? Number(state.lastDurationMs.toFixed(1)) : null,
      detections,
      note: "box 为原图归一化坐标 [x1, y1, x2, y2]",
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" });
    downloadBlob(blob, `${baseNameWithoutExtension(state.currentImage.name)}-${formatFileStamp()}.json`);
    toast("已导出检测结果 JSON", "success");
  }

  function roundRectPath(context, x, y, width, height, radius) {
    const r = Math.min(radius, width / 2, height / 2);
    context.beginPath();
    context.moveTo(x + r, y);
    context.lineTo(x + width - r, y);
    context.quadraticCurveTo(x + width, y, x + width, y + r);
    context.lineTo(x + width, y + height - r);
    context.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
    context.lineTo(x + r, y + height);
    context.quadraticCurveTo(x, y + height, x, y + height - r);
    context.lineTo(x, y + r);
    context.quadraticCurveTo(x, y, x + r, y);
    context.closePath();
  }

  function canvasToBlob(canvas, type, quality) {
    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error("图像生成失败"));
      }, type, quality);
    });
  }

  async function downloadAnnotatedImage() {
    if (!state.currentImage) return;
    try {
      let image = state.currentImage.el;
      if (!image) {
        image = await loadImageElement(state.currentImage.src);
        state.currentImage.el = image;
      }
      const sourceWidth = image.naturalWidth || image.width;
      const sourceHeight = image.naturalHeight || image.height;
      const scale = Math.min(1, 2048 / Math.max(sourceWidth, sourceHeight));
      const width = Math.max(1, Math.round(sourceWidth * scale));
      const height = Math.max(1, Math.round(sourceHeight * scale));
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");
      context.fillStyle = "#f4f0e7";
      context.fillRect(0, 0, width, height);
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = "high";
      context.drawImage(image, 0, 0, width, height);

      const detections = Array.isArray(state.detections) ? state.detections : [];
      const lineWidth = Math.max(2, Math.round(Math.min(width, height) * 0.004));
      const fontSize = Math.max(12, Math.round(Math.min(width, height) * 0.02));
      [...detections].reverse().forEach((detection) => {
        const meta = classOf(detection);
        const x = detection.box[0] * width;
        const y = detection.box[1] * height;
        const w = (detection.box[2] - detection.box[0]) * width;
        const h = (detection.box[3] - detection.box[1]) * height;
        context.strokeStyle = meta.color;
        context.lineWidth = lineWidth;
        context.strokeRect(x, y, w, h);

        const label = `${meta.zh} ${Math.round(detection.conf * 100)}%`;
        context.font = `600 ${fontSize}px "Microsoft YaHei", "Segoe UI", sans-serif`;
        context.textBaseline = "middle";
        const textWidth = context.measureText(label).width;
        const padX = fontSize * 0.36;
        const padY = fontSize * 0.2;
        const labelWidth = textWidth + padX * 2;
        const labelHeight = fontSize + padY * 2;
        let labelX = x;
        let labelY = y - labelHeight - lineWidth;
        if (labelY < 0) labelY = y + lineWidth;
        if (labelX + labelWidth > width) labelX = Math.max(0, width - labelWidth);
        if (labelX < 0) labelX = 0;
        context.fillStyle = "rgba(255, 255, 255, 0.94)";
        roundRectPath(context, labelX, labelY, labelWidth, labelHeight, fontSize * 0.25);
        context.fill();
        context.strokeStyle = meta.color;
        context.lineWidth = Math.max(1, lineWidth * 0.6);
        roundRectPath(context, labelX, labelY, labelWidth, labelHeight, fontSize * 0.25);
        context.stroke();
        context.fillStyle = "#14262b";
        context.fillText(label, labelX + padX, labelY + labelHeight / 2);
      });

      const blob = await canvasToBlob(canvas, "image/jpeg", 0.92);
      downloadBlob(
        blob,
        `${baseNameWithoutExtension(state.currentImage.name)}-${formatFileStamp()}.jpg`
      );
      toast("已下载带标注的检测图像", "success");
    } catch (error) {
      console.error(error);
      toast("导出图像失败，请重试", "error");
    }
  }

  function csvEscape(value) {
    const text = String(value == null ? "" : value);
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }

  function exportHistoryCsv() {
    const records = getFilteredHistory();
    if (records.length === 0) {
      toast("当前没有可导出的记录", "info");
      return;
    }
    const header = ["检测时间", "文件名", "检出总数", "纵向裂缝", "横向裂缝", "龟裂", "坑槽", "路面修补", "平均置信度", "风险等级", "来源"];
    const rows = records.map((record) => {
      const counts = classCounts(record.detections);
      const average = averageConfidence(record.detections);
      return [
        timestampForCsv(record.createdAt),
        record.name,
        record.detections.length,
        counts[0],
        counts[1],
        counts[2],
        counts[3],
        counts[4],
        average != null ? `${(average * 100).toFixed(1)}%` : "",
        assessRisk(record.detections).zh,
        record.source || (record.demo ? "RDD2022" : "本地检测"),
      ];
    });
    const csv = [header, ...rows].map((row) => row.map(csvEscape).join(",")).join("\r\n");
    const blob = new Blob([`\ufeff${csv}`], { type: "text/csv;charset=utf-8" });
    downloadBlob(blob, `roadeye-history-${formatFileStamp()}.csv`);
    toast(`已导出 ${records.length} 条检测记录`, "success");
  }

  /* =========================================================
     model page
     ========================================================= */

  function updateModelFields() {
    const fields = {
      name: MODEL_INFO.name,
      format: MODEL_INFO.format,
      provider: MODEL_INFO.provider,
      params: MODEL_INFO.params,
      flops: MODEL_INFO.flops,
      fileSize: MODEL_INFO.fileSize,
      dataset: MODEL_INFO.dataset,
    };
    $$("[data-model]").forEach((element) => {
      const key = element.dataset.model;
      if (fields[key] != null) element.textContent = fields[key];
    });
  }

  function initModelPage() {
    updateModelFields();
    const metrics = [
      { label: "mAP@50", value: MODEL_INFO.mAP50, icon: "target" },
      { label: "mAP@50-95", value: MODEL_INFO.mAP50_95, icon: "layers" },
      { label: "Precision", value: MODEL_INFO.precision, icon: "check-circle" },
      { label: "Recall", value: MODEL_INFO.recall, icon: "gauge" },
    ];
    els.modelMetrics.innerHTML = metrics
      .map(
        (metric) => `
        <div class="metric-card">
          <div class="metric-card-top"><span>${metric.label}</span>${icon(metric.icon, "icon icon-sm")}</div>
          <div class="metric-value">${metric.value.toFixed(2)}<small>%</small></div>
          <div class="metric-track"><div class="metric-fill" style="width:${metric.value}%"></div></div>
        </div>
      `
      )
      .join("");

    els.modelClassLegend.innerHTML = CLASSES.map(
      (item) => `<span class="class-chip" style="--c:${item.color}"><i></i>${item.zh}<span class="code-tag">${item.code}</span></span>`
    ).join("");
    els.modelClassTable.innerHTML = MODEL_INFO.perClass
      .map((row) => {
        const meta = CLASS_BY_ID[row.cls] || CLASSES[0];
        return `
          <tr>
            <td><span class="class-tag"><i class="class-dot" style="--c:${meta.color}"></i>${meta.zh}<span class="code-tag">${meta.code}</span></span></td>
            <td>${row.mAP50.toFixed(2)}</td>
            <td>${row.mAP50_95.toFixed(2)}</td>
          </tr>
        `;
      })
      .join("");

    const seed = SEED_RECORDS.find((item) => item.id === "seed-02") || SEED_RECORDS[0];
    const sample = seed ? SAMPLES.find((item) => item.id === seed.sampleId) : null;
    if (seed && sample) {
      els.modelPreview.innerHTML = `
        <div class="stage">
          <img class="stage-image" src="${escapeHtml(sample.src)}" alt="${escapeHtml(`模型检测示例：${sample.title}`)}" draggable="false">
          <div class="box-layer">${boxesHtml(normalizeDetections(seed.detections), false)}</div>
        </div>
      `;
    }
  }

  /* =========================================================
     dialogs and toasts
     ========================================================= */

  function toast(message, type) {
    const kind = type || "success";
    const icons = { success: "check-circle", error: "alert", info: "info" };
    const node = document.createElement("div");
    node.className = `toast toast-${kind}`;
    node.setAttribute("role", kind === "error" ? "alert" : "status");
    node.innerHTML = `${icon(icons[kind] || "info", "icon icon-sm")}<span></span>`;
    const text = node.querySelector("span");
    if (text) text.textContent = message;
    els.toastStack.appendChild(node);
    while (els.toastStack.children.length > 4) {
      els.toastStack.firstElementChild.remove();
    }
    setTimeout(() => {
      node.classList.add("is-leaving");
      setTimeout(() => node.remove(), 260);
    }, 3800);
  }

  function openConfirm(options) {
    pendingConfirm = options.onConfirm || null;
    els.dialogTitle.textContent = options.title || "确认操作";
    els.dialogMessage.textContent = options.message || "";
    els.dialogOk.textContent = options.confirmLabel || "确认";
    if (typeof els.dialog.showModal === "function") {
      els.dialog.showModal();
    } else {
      if (window.confirm(options.message || options.title || "确认操作")) {
        const action = pendingConfirm;
        pendingConfirm = null;
        if (action) action();
      }
    }
    confirmOpen = true;
  }

  function closeConfirm() {
    if (els.dialog.open) els.dialog.close();
    pendingConfirm = null;
  }

  /* =========================================================
     event handlers
     ========================================================= */

  function openFilePicker() {
    if (state.busy) {
      toast("正在检测中，请稍候", "info");
      return;
    }
    els.fileInput.click();
  }

  function requestDeleteRecord(id) {
    const record = state.history.find((item) => item.id === id);
    if (!record) return;
    openConfirm({
      title: "删除检测记录",
      message: `确定删除“${record.name}”这条检测记录吗？\n该操作只会移除本机保存的历史记录。`,
      confirmLabel: "删除",
      onConfirm: () => {
        deleteHistoryRecord(id);
        toast("记录已删除", "success");
      },
    });
  }

  function requestClearHistory() {
    if (state.history.length === 0) return;
    openConfirm({
      title: "清空全部检测记录",
      message: `确定清空本机保存的 ${state.history.length} 条检测记录吗？\n清空后可以在检测历史页面恢复内置示例记录。`,
      confirmLabel: "清空",
      onConfirm: () => {
        state.history = [];
        persistHistory(false);
        resetHistoryFilters();
        refreshAfterHistoryChange();
        toast("检测历史已清空", "success");
      },
    });
  }

  async function loadHistoryRecord(id) {
    if (state.busy) {
      toast("正在检测中，请稍候", "info");
      return;
    }
    const record = state.history.find((item) => item.id === id);
    if (!record) {
      toast("该记录已不存在", "info");
      return;
    }
    try {
      const image = await loadImageElement(record.image.src);
      revokeCurrentObjectUrl();
      const matchingSample = SAMPLES.find((item) => item.src === record.image.src);
      state.currentImage = {
        kind: "history",
        src: record.image.src,
        name: record.name,
        width: image.naturalWidth || record.image.width || 0,
        height: image.naturalHeight || record.image.height || 0,
        size: null,
        el: image,
        sampleId: matchingSample ? matchingSample.id : null,
        storage: { ...record.image },
        recordId: record.id,
      };
      state.detections = normalizeDetections(record.detections);
      state.lastDurationMs = record.durationMs;
      state.settings = {
        conf: clamp(record.conf, 0.05, 0.95),
        iou: clamp(record.iou, 0.05, 0.95),
      };
      syncSettingsUI();
      saveSettings();
      state.error = null;
      state.activeDetection = null;
      state.showBoxes = true;
      state.wantsDetection = false;
      state.loadedFromHistory = true;
      if (window.location.hash === "#detect" || window.location.hash === "#/detect") {
        renderDetectionPage();
      } else {
        window.location.hash = "detect";
      }
      toast("已载入历史检测结果", "success");
    } catch (error) {
      console.error(error);
      toast("历史图像加载失败，无法查看该记录", "error");
    }
  }

  function bindEvents() {
    const fileInput = els.fileInput;

    // navigation
    els.menuBtn.addEventListener("click", toggleNav);
    els.sidebarScrim.addEventListener("click", closeNav);
    $$(".nav-item, .brand").forEach((link) => {
      link.addEventListener("click", () => closeNav());
    });
    window.addEventListener("resize", () => {
      if (window.innerWidth > 1180) closeNav();
    });

    // file input / dropzone
    els.dropzone.addEventListener("click", openFilePicker);
    fileInput.addEventListener("change", () => {
      const file = fileInput.files && fileInput.files[0];
      fileInput.value = "";
      if (file) handleFile(file);
    });
    els.changeImageBtn.addEventListener("click", openFilePicker);
    els.removeImageBtn.addEventListener("click", removeCurrentImage);

    ["dragenter", "dragover"].forEach((eventName) => {
      els.dropzone.addEventListener(eventName, (event) => {
        event.preventDefault();
        if (state.busy) return;
        els.dropzone.classList.add("is-dragover");
      });
    });
    ["dragleave", "dragend"].forEach((eventName) => {
      els.dropzone.addEventListener(eventName, () => {
        els.dropzone.classList.remove("is-dragover");
      });
    });
    els.dropzone.addEventListener("drop", (event) => {
      event.preventDefault();
      els.dropzone.classList.remove("is-dragover");
      const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
      if (file) handleFile(file);
    });
    window.addEventListener("dragover", (event) => event.preventDefault());
    window.addEventListener("drop", (event) => event.preventDefault());

    // samples
    els.sampleList.addEventListener("click", (event) => {
      const button = event.target.closest(".sample-thumb");
      if (button) chooseSample(button.dataset.sample);
    });

    // detection settings
    els.confRange.addEventListener("input", (event) => setSetting("conf", event.target.value));
    els.iouRange.addEventListener("input", (event) => setSetting("iou", event.target.value));
    els.resetParams.addEventListener("click", () => {
      state.settings = { ...DEFAULT_SETTINGS };
      syncSettingsUI();
      saveSettings();
      updateDetectButton();
      toast("检测参数已恢复默认", "info");
    });
    els.detectBtn.addEventListener("click", beginDetection);

    // result actions
    els.toggleBoxesBtn.addEventListener("click", toggleBoxes);
    els.downloadResultBtn.addEventListener("click", downloadAnnotatedImage);
    els.exportJsonBtn.addEventListener("click", exportJson);
    els.resultStageWrap.addEventListener("click", (event) => {
      const box = event.target.closest(".det-box[data-index]");
      if (box) {
        selectDetection(Number(box.dataset.index));
      }
    });
    els.resultStageWrap.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      const box = event.target.closest(".det-box[data-index]");
      if (!box) return;
      event.preventDefault();
      selectDetection(Number(box.dataset.index));
    });
    els.detailRows.addEventListener("click", (event) => {
      const row = event.target.closest(".detail-row");
      if (row) selectDetection(Number(row.dataset.index));
    });

    // history controls
    els.historySearch.addEventListener("input", (event) => {
      state.filter.query = event.target.value;
      renderHistory();
    });
    els.historyRisk.addEventListener("change", (event) => {
      state.filter.risk = event.target.value;
      renderHistory();
    });
    els.historyFilters.addEventListener("click", (event) => {
      const chip = event.target.closest(".filter-chip");
      if (!chip) return;
      state.filter.cls = chip.dataset.cls;
      updateHistoryFilterUI();
      renderHistory();
    });
    els.exportHistoryBtn.addEventListener("click", exportHistoryCsv);
    els.clearHistoryBtn.addEventListener("click", requestClearHistory);

    // delegated actions (dynamically rendered buttons)
    document.addEventListener("click", (event) => {
      const actionElement = event.target.closest("[data-action]");
      if (!actionElement) return;
      const action = actionElement.dataset.action;
      if (action === "load-sample") {
        chooseSample(actionElement.dataset.sample || "sample-01");
      } else if (action === "choose-file") {
        openFilePicker();
      } else if (action === "view-history") {
        loadHistoryRecord(actionElement.dataset.id);
      } else if (action === "delete-history") {
        event.stopPropagation();
        requestDeleteRecord(actionElement.dataset.id);
      } else if (action === "restore-samples") {
        restoreSeedRecords();
      } else if (action === "clear-filters") {
        resetHistoryFilters();
        renderHistory();
      } else if (action === "goto-detect") {
        window.location.hash = "detect";
      }
    });

    // AI assistant
    els.chatForm.addEventListener("submit", (event) => {
      event.preventDefault();
      sendAgentMessage(els.chatInput.value);
    });
    els.chatInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        els.chatForm.requestSubmit();
      }
    });
    els.chatSuggestions.addEventListener("click", (event) => {
      const button = event.target.closest("[data-suggestion]");
      if (button) sendAgentMessage(button.dataset.suggestion);
    });
    els.chatUseContext.addEventListener("change", (event) => {
      state.agent.useContext = event.target.checked;
    });
    els.agentHealthRefresh.addEventListener("click", () => checkAgentHealth(true));

    // confirmation dialog
    els.dialogOk.addEventListener("click", () => {
      const action = pendingConfirm;
      pendingConfirm = null;
      if (els.dialog.open) els.dialog.close();
      if (action) action();
      confirmOpen = false;
    });
    els.dialogCancel.addEventListener("click", () => {
      pendingConfirm = null;
      if (els.dialog.open) els.dialog.close();
      confirmOpen = false;
    });
    els.dialog.addEventListener("click", (event) => {
      if (event.target === els.dialog) {
        pendingConfirm = null;
        els.dialog.close();
        confirmOpen = false;
      }
    });
    els.dialog.addEventListener("close", () => {
      confirmOpen = false;
      pendingConfirm = null;
    });
    window.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        closeNav();
      }
    });
  }

  /* =========================================================
     boot
     ========================================================= */

  function cacheDom() {
    els.sidebar = $("#sidebar");
    els.sidebarScrim = $("#sidebar-scrim");
    els.menuBtn = $("#menu-btn");
    els.crumbLabel = $("#crumb-label");
    els.todayLabel = $("#today-label");
    els.navCount = $("#nav-history-count");
    els.modelStatus = $("#model-status");
    els.modelStatusText = $("#model-status-text");
    els.modelErrorBanner = $("#model-error-banner");

    els.overviewStats = $("#overview-stats");
    els.analyticsStats = $("#analytics-stats");

    els.sampleList = $("#sample-list");
    els.dropzone = $("#dropzone");
    els.fileInput = $("#file-input");
    els.selectedFile = $("#selected-file");
    els.selectedThumb = $("#selected-thumb-img");
    els.selectedName = $("#selected-file-name");
    els.selectedMeta = $("#selected-file-meta");
    els.changeImageBtn = $("#change-image-btn");
    els.removeImageBtn = $("#remove-image-btn");

    els.confRange = $("#conf-range");
    els.confValue = $("#conf-value");
    els.iouRange = $("#iou-range");
    els.iouValue = $("#iou-value");
    els.resetParams = $("#reset-params");

    els.detectBtn = $("#detect-btn");
    els.detectSpinner = $("#detect-spinner");
    els.detectBtnLabel = $("#detect-btn-label");

    els.resultActions = $("#result-actions");
    els.toggleBoxesBtn = $("#toggle-boxes-btn");
    els.toggleBoxesLabel = $("#toggle-boxes-label");
    els.downloadResultBtn = $("#download-result-btn");
    els.exportJsonBtn = $("#export-json-btn");
    els.resultMeta = $("#result-meta");
    els.resultStageWrap = $("#result-stage-wrap");
    els.detailPanel = $("#detail-panel");
    els.detailCount = $("#detail-count");
    els.detailSummary = $("#detail-summary");
    els.detailRows = $("#detail-rows");

    els.historySearch = $("#history-search");
    els.historyFilters = $("#history-filters");
    els.historyRisk = $("#history-risk");
    els.historyCount = $("#history-count");
    els.historyGrid = $("#history-grid");
    els.historyEmpty = $("#history-empty");
    els.exportHistoryBtn = $("#export-history-btn");
    els.clearHistoryBtn = $("#clear-history-btn");

    els.analyticsEmpty = $("#analytics-empty");
    els.analyticsContent = $("#analytics-content");
    els.classDonut = $("#class-donut");
    els.donutTotal = $("#donut-total");
    els.classLegend = $("#class-legend");
    els.trendChart = $("#trend-chart");
    els.confidenceBars = $("#confidence-bars");
    els.adviceContent = $("#advice-content");

    els.modelPreview = $("#model-preview");
    els.modelMetrics = $("#model-metrics");
    els.modelClassLegend = $("#model-class-legend");
    els.modelClassTable = $("#model-class-table");

    els.agentHealthChip = $("#agent-health-chip");
    els.agentHealthChipText = $("#agent-health-chip-text");
    els.agentStatusBadge = $("#agent-status-badge");
    els.chatMessages = $("#chat-messages");
    els.chatSuggestions = $("#chat-suggestions");
    els.chatForm = $("#chat-form");
    els.chatInput = $("#chat-input");
    els.chatSend = $("#chat-send");
    els.chatUseContext = $("#chat-use-context");
    els.agentContext = $("#agent-context");
    els.agentContextBadge = $("#agent-context-badge");
    els.agentModelInfo = $("#agent-model-info");
    els.agentHealthRefresh = $("#agent-health-refresh");

    els.dialog = $("#confirm-dialog");
    els.dialogTitle = $("#confirm-title");
    els.dialogMessage = $("#confirm-message");
    els.dialogOk = $("#confirm-ok");
    els.dialogCancel = $("#confirm-cancel");
    els.dialogIcon = $("#confirm-icon");

    els.toastStack = $("#toast-stack");
  }

  function renderSampleGrid() {
    els.sampleList.innerHTML = SAMPLES.map(
      (sample) => `
        <button type="button" class="sample-thumb" data-sample="${sample.id}" title="${escapeHtml(sample.title)}" aria-label="载入示例：${escapeHtml(sample.title)}">
          <img src="${escapeHtml(sample.src)}" alt="${escapeHtml(sample.title)}" loading="lazy">
        </button>
      `
    ).join("");
  }

  function init() {
    cacheDom();
    loadHistory();
    state.settings = readSettings();
    syncSettingsUI();
    renderSampleGrid();
    renderHistoryFilterChips();
    initModelPage();
    bindEvents();
    initRouter();
    updateTopbarDate();
    setInterval(updateTopbarDate, 60000);
    refreshAfterHistoryChange();
    if (!state.storageAvailable) {
      toast("浏览器禁用了本地存储，历史记录仅在本次会话中保留", "info");
    }
    startModelLoad();
    if (!detector) {
      // startModelLoad may have failed synchronously (e.g. missing detector.js)
      updateDetectButton();
    }
  }

  function waitForDetector(timeoutMs) {
    return new Promise((resolve, reject) => {
      const startedAt = Date.now();
      const limit = Number(timeoutMs) || 120000;
      const check = () => {
        if (detector && detector.ready) {
          resolve(detector);
          return;
        }
        if (state.model.status === "error") {
          reject(new Error(state.model.error || "检测模型加载失败"));
          return;
        }
        if (Date.now() - startedAt > limit) {
          reject(new Error("检测模型仍在加载，请稍候重试"));
          return;
        }
        if (!detector && state.model.status === "loading") {
          startModelLoad();
        }
        window.setTimeout(check, 200);
      };
      check();
    });
  }

  window.RoadApp = {
    state,
    CLASSES,
    CLASS_BY_ID,
    RISK_LEVELS,
    MODEL_INFO,
    SAMPLES,
    classOf,
    assessRisk,
    classCounts,
    averageConfidence,
    countAllDetections,
    formatConfidence,
    formatMs,
    formatBytes,
    formatRecordTime,
    formatArea,
    positionLabel,
    formatFileStamp,
    baseNameWithoutExtension,
    escapeHtml,
    icon,
    toast,
    openConfirm,
    downloadBlob,
    loadImageElement,
    imageToStorageRef,
    getDetector: () => detector,
    waitForDetector,
    startModelLoad,
    renderDetectionPage,
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
