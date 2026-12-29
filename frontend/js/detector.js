/* 路眸 RoadEye — 浏览器端 YOLOv8 ONNX 推理 */
(function () {
  "use strict";

  const INPUT_SIZE = 512;
  const PAD_VALUE = 114;
  const { CLASSES } = window.RoadData;
  const NUM_CLASSES = CLASSES.length;

  function iou(a, b) {
    const interX1 = Math.max(a[0], b[0]);
    const interY1 = Math.max(a[1], b[1]);
    const interX2 = Math.min(a[2], b[2]);
    const interY2 = Math.min(a[3], b[3]);
    const interW = Math.max(0, interX2 - interX1);
    const interH = Math.max(0, interY2 - interY1);
    const inter = interW * interH;
    if (!inter) return 0;
    const areaA = Math.max(0, a[2] - a[0]) * Math.max(0, a[3] - a[1]);
    const areaB = Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
    return inter / Math.max(1e-9, areaA + areaB - inter);
  }

  async function fetchModel(url, onProgress) {
    const response = await fetch(url, { cache: "force-cache" });
    if (!response.ok) {
      throw new Error(`模型文件加载失败（HTTP ${response.status}）`);
    }
    const total = Number(response.headers.get("content-length")) || 0;
    if (!response.body || !total) {
      return new Uint8Array(await response.arrayBuffer());
    }
    const reader = response.body.getReader();
    const chunks = [];
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.length;
      if (onProgress) onProgress(received / total);
    }
    const bytes = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return bytes;
  }

  class RoadDetector {
    constructor(options) {
      const opts = options || {};
      this.modelUrl = opts.modelUrl || "assets/model/road-damage-yolov8n.onnx";
      this.wasmPath = opts.wasmPath || "assets/ort/";
      this.session = null;
      this._loadPromise = null;
      this.inputName = "images";
      this.outputName = "output0";
      this.lastTimingMs = null;
    }

    get ready() {
      return Boolean(this.session);
    }

    load(onStatus) {
      if (this.session) return Promise.resolve(this);
      if (this._loadPromise) return this._loadPromise;

      const status = (phase, detail) => {
        if (typeof onStatus === "function") onStatus({ phase, detail });
      };

      this._loadPromise = (async () => {
        if (!window.ort || !window.ort.InferenceSession) {
          throw new Error("ONNX Runtime 脚本未加载，请检查 assets/ort 目录");
        }
        const ort = window.ort;
        ort.env.logLevel = "error";
        ort.env.wasm.numThreads = 1;
        ort.env.wasm.simd = true;
        ort.env.wasm.proxy = false;
        ort.env.wasm.wasmPaths = new URL(this.wasmPath, window.location.href).href;

        status("model", { progress: 0 });
        const bytes = await fetchModel(
          new URL(this.modelUrl, window.location.href).href,
          (progress) => status("model", { progress })
        );

        status("engine", { progress: 1 });
        this.session = await ort.InferenceSession.create(bytes, {
          executionProviders: ["wasm"],
          graphOptimizationLevel: "all",
        });
        this.inputName = this.session.inputNames[0] || "images";
        this.outputName = this.session.outputNames[0] || "output0";

        status("warmup", { progress: 1 });
        try {
          await this._run(new Float32Array(INPUT_SIZE * INPUT_SIZE * 3));
        } catch (error) {
          // 预热失败不阻塞使用；真正的推理还会再校验一次。
          console.warn("模型预热失败：", error);
        }
        status("ready", { progress: 1 });
        return this;
      })().catch((error) => {
        this._loadPromise = null;
        this.session = null;
        throw error;
      });
      return this._loadPromise;
    }

    async _run(inputData) {
      const ort = window.ort;
      const tensor = new ort.Tensor("float32", inputData, [1, 3, INPUT_SIZE, INPUT_SIZE]);
      const feeds = {};
      feeds[this.inputName] = tensor;
      const outputs = await this.session.run(feeds);
      return outputs[this.outputName] || outputs[Object.keys(outputs)[0]];
    }

    /**
     * 在浏览器本地完成一次检测。
     * @param {HTMLImageElement|ImageBitmap|HTMLCanvasElement} image
     * @param {{conf?: number, iou?: number}} options
     * @returns {Promise<{detections: Array, durationMs: number, imageWidth: number, imageHeight: number}>}
     */
    async detect(image, options) {
      if (!this.session) throw new Error("检测模型尚未就绪");
      const opts = options || {};
      const confThreshold = Math.min(0.95, Math.max(0.05, Number(opts.conf) || 0.25));
      const iouThreshold = Math.min(0.95, Math.max(0.05, Number(opts.iou) || 0.45));

      const startedAt = performance.now();
      const imageWidth = image.naturalWidth || image.width;
      const imageHeight = image.naturalHeight || image.height;
      if (!imageWidth || !imageHeight) throw new Error("无法读取图像尺寸");

      const canvas = document.createElement("canvas");
      canvas.width = INPUT_SIZE;
      canvas.height = INPUT_SIZE;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      ctx.fillStyle = `rgb(${PAD_VALUE}, ${PAD_VALUE}, ${PAD_VALUE})`;
      ctx.fillRect(0, 0, INPUT_SIZE, INPUT_SIZE);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";

      const scale = Math.min(INPUT_SIZE / imageWidth, INPUT_SIZE / imageHeight);
      const drawWidth = imageWidth * scale;
      const drawHeight = imageHeight * scale;
      const padX = (INPUT_SIZE - drawWidth) / 2;
      const padY = (INPUT_SIZE - drawHeight) / 2;
      ctx.drawImage(image, padX, padY, drawWidth, drawHeight);

      const pixels = ctx.getImageData(0, 0, INPUT_SIZE, INPUT_SIZE).data;
      const plane = INPUT_SIZE * INPUT_SIZE;
      const input = new Float32Array(plane * 3);
      for (let i = 0, p = 0; i < plane; i += 1, p += 4) {
        input[i] = pixels[p] / 255;
        input[plane + i] = pixels[p + 1] / 255;
        input[2 * plane + i] = pixels[p + 2] / 255;
      }

      const output = await this._run(input);
      const dims = output.dims;
      const data = output.data;
      let anchors;
      let channelFirst;
      if (dims[1] === 4 + NUM_CLASSES) {
        channelFirst = true;
        anchors = dims[2];
      } else if (dims[2] === 4 + NUM_CLASSES) {
        channelFirst = false;
        anchors = dims[1];
      } else {
        channelFirst = true;
        anchors = dims[dims.length - 1];
      }
      const channels = 4 + NUM_CLASSES;

      const candidates = [];
      for (let i = 0; i < anchors; i += 1) {
        let bestClass = 0;
        let bestScore = -1;
        for (let c = 0; c < NUM_CLASSES; c += 1) {
          const score = channelFirst
            ? data[(4 + c) * anchors + i]
            : data[i * channels + 4 + c];
          if (score > bestScore) {
            bestScore = score;
            bestClass = c;
          }
        }
        if (bestScore < confThreshold || !Number.isFinite(bestScore)) continue;

        const cx = channelFirst ? data[i] : data[i * channels];
        const cy = channelFirst ? data[anchors + i] : data[i * channels + 1];
        const bw = channelFirst ? data[2 * anchors + i] : data[i * channels + 2];
        const bh = channelFirst ? data[3 * anchors + i] : data[i * channels + 3];
        if (![cx, cy, bw, bh].every(Number.isFinite)) continue;

        const x1 = Math.max(0, Math.min(imageWidth, (cx - bw / 2 - padX) / scale));
        const y1 = Math.max(0, Math.min(imageHeight, (cy - bh / 2 - padY) / scale));
        const x2 = Math.max(0, Math.min(imageWidth, (cx + bw / 2 - padX) / scale));
        const y2 = Math.max(0, Math.min(imageHeight, (cy + bh / 2 - padY) / scale));
        if (x2 - x1 < 1 || y2 - y1 < 1) continue;

        const box = [x1 / imageWidth, y1 / imageHeight, x2 / imageWidth, y2 / imageHeight];
        const area = (box[2] - box[0]) * (box[3] - box[1]);
        if (area < 0.000002) continue;
        candidates.push({ cls: bestClass, conf: bestScore, box });
      }

      candidates.sort((a, b) => b.conf - a.conf);
      const kept = [];
      for (const candidate of candidates) {
        let suppressed = false;
        for (const selected of kept) {
          if (selected.cls === candidate.cls && iou(selected.box, candidate.box) > iouThreshold) {
            suppressed = true;
            break;
          }
        }
        if (!suppressed) kept.push(candidate);
        if (kept.length >= 100) break;
      }

      const durationMs = performance.now() - startedAt;
      this.lastTimingMs = durationMs;
      return {
        detections: kept,
        durationMs,
        imageWidth,
        imageHeight,
        conf: confThreshold,
        iou: iouThreshold,
      };
    }
  }

  window.RoadDetector = RoadDetector;
})();
