/* 路眸 RoadEye — 静态数据、类别定义与内置示例记录 */
(function () {
  "use strict";

  const CLASSES = [
    {
      id: 0,
      key: "D00",
      zh: "纵向裂缝",
      short: "纵裂",
      code: "D00",
      color: "#b45309",
      soft: "rgba(180, 83, 9, 0.12)",
      severity: "中",
      desc: "沿道路纵向（行车方向）延伸的裂缝",
      advice: "建议进行灌缝封闭处理，防止雨水渗入基层。",
    },
    {
      id: 1,
      key: "D10",
      zh: "横向裂缝",
      short: "横裂",
      code: "D10",
      color: "#0369a1",
      soft: "rgba(3, 105, 161, 0.12)",
      severity: "中",
      desc: "横穿路面的裂缝，常由温度收缩或反射裂缝引起",
      advice: "建议跟踪裂缝宽度变化，必要时开槽灌缝。",
    },
    {
      id: 2,
      key: "D20",
      zh: "龟裂",
      short: "龟裂",
      code: "D20",
      color: "#6d28d9",
      soft: "rgba(109, 40, 217, 0.12)",
      severity: "中高",
      desc: "相互交织呈网状或龟裂状的疲劳裂缝",
      advice: "建议尽快进行局部铣刨重铺或基层处理。",
    },
    {
      id: 3,
      key: "D40",
      zh: "坑槽",
      short: "坑槽",
      code: "D40",
      color: "#b91c1c",
      soft: "rgba(185, 28, 28, 0.12)",
      severity: "高",
      desc: "路面材料剥落形成的凹坑，属于高风险病害",
      advice: "建议优先安排热补或冷补作业，避免病害继续扩展。",
    },
    {
      id: 4,
      key: "Repair",
      zh: "路面修补",
      short: "修补",
      code: "Repair",
      color: "#4d7c0f",
      soft: "rgba(77, 124, 15, 0.12)",
      severity: "低",
      desc: "路面修补区域，用于区分已处理路段",
      advice: "建议核对修补范围和边缘密实度，并观察是否再次开裂。",
    },
  ];

  const CLASS_BY_ID = Object.fromEntries(CLASSES.map((item) => [item.id, item]));

  const RISK_LEVELS = {
    low: { key: "low", zh: "低风险", short: "低", color: "#059669" },
    medium: { key: "medium", zh: "中风险", short: "中", color: "#d97706" },
    high: { key: "high", zh: "高风险", short: "高", color: "#dc2626" },
  };

  const MODEL_INFO = {
    name: "YOLOv8n",
    task: "目标检测",
    input: "512 × 512",
    classes: 5,
    format: "ONNX (opset 12)",
    provider: "ONNX Runtime Web 1.19 · WASM",
    fileSize: "12.1 MB",
    params: "3.1 M",
    flops: "8.6 GFLOPs",
    mAP50: 88.07,
    mAP50_95: 58.38,
    precision: 87.94,
    recall: 83.10,
    dataset: "RDD2022 China_MotorBike",
    sourceUrl: "https://github.com/ultralytics/ultralytics",
    datasetUrl: "https://huggingface.co/datasets/dronefreak/RDD2022",
    paperUrl: "https://arxiv.org/abs/2209.08538",
    license: "AGPL-3.0",
    datasetLicense: "CC BY-SA 4.0",
    perClass: [
      { cls: 0, mAP50: 83.29, mAP50_95: 55.54 },
      { cls: 1, mAP50: 81.30, mAP50_95: 48.79 },
      { cls: 2, mAP50: 87.55, mAP50_95: 54.01 },
      { cls: 3, mAP50: 94.06, mAP50_95: 48.41 },
      { cls: 4, mAP50: 94.14, mAP50_95: 85.14 },
    ],
  };

  const SAMPLES = [
    {
      id: "sample-01",
      title: "路口斑马线裂缝",
      subtitle: "4 处检出 · 纵向 + 横向裂缝",
      src: "assets/samples/sample-01.jpg",
      name: "RDD2022_000006.jpg",
      width: 512,
      height: 512,
    },
    {
      id: "sample-02",
      title: "路面修补与坑槽",
      subtitle: "5 类目标同框",
      src: "assets/samples/sample-02.jpg",
      name: "RDD2022_000064.jpg",
      width: 512,
      height: 512,
    },
    {
      id: "sample-03",
      title: "车道横向裂缝",
      subtitle: "横跨整个路幅",
      src: "assets/samples/sample-03.jpg",
      name: "RDD2022_000023.jpg",
      width: 512,
      height: 512,
    },
    {
      id: "sample-04",
      title: "车道线纵向裂缝",
      subtitle: "2 处纵向裂缝",
      src: "assets/samples/sample-04.jpg",
      name: "RDD2022_000061.jpg",
      width: 512,
      height: 512,
    },
  ];

  /**
   * 示例记录使用本项目训练模型的真实推理结果（512 输入，0.25 置信度 / 0.45 IoU）。
   * box 已归一化为 [x1, y1, x2, y2]，与浏览器端后处理输出保持同一格式。
   */
  const SEED_RECORDS = [
    {
      id: "seed-01",
      sampleId: "sample-02",
      name: "RDD2022_000064.jpg",
      offsetMinutes: 18,
      conf: 0.25,
      iou: 0.45,
      detections: [
        { cls: 4, conf: 0.9219, box: [0.0018, 0.0365, 0.8491, 0.6] },
        { cls: 2, conf: 0.8223, box: [0.7908, 0.1456, 0.9528, 0.2572] },
        { cls: 0, conf: 0.7739, box: [0.6726, 0.6032, 0.7587, 0.9983] },
        { cls: 2, conf: 0.7087, box: [0.8326, 0.326, 1.0, 0.5165] },
        { cls: 3, conf: 0.674, box: [0.8059, 0.3826, 0.8328, 0.4127] },
      ],
    },
    {
      id: "seed-02",
      sampleId: "sample-01",
      name: "RDD2022_000006.jpg",
      offsetMinutes: 143,
      conf: 0.25,
      iou: 0.45,
      detections: [
        { cls: 0, conf: 0.7902, box: [0.8395, 0.566, 0.8856, 0.637] },
        { cls: 1, conf: 0.7803, box: [0.7581, 0.6321, 1.0, 0.7137] },
        { cls: 1, conf: 0.5424, box: [0.3439, 0.7502, 0.7343, 0.7833] },
        { cls: 1, conf: 0.2702, box: [0.4053, 0.7511, 0.5774, 0.7842] },
      ],
    },
    {
      id: "seed-03",
      sampleId: "sample-03",
      name: "RDD2022_000023.jpg",
      offsetMinutes: 1520,
      conf: 0.25,
      iou: 0.45,
      detections: [{ cls: 1, conf: 0.7786, box: [0.0, 0.5032, 0.9984, 0.6858] }],
    },
    {
      id: "seed-04",
      sampleId: "sample-04",
      name: "RDD2022_000061.jpg",
      offsetMinutes: 2890,
      conf: 0.25,
      iou: 0.45,
      detections: [
        { cls: 0, conf: 0.6646, box: [0.4366, 0.3786, 0.4816, 0.9984] },
        { cls: 0, conf: 0.393, box: [0.2547, 0.1428, 0.3008, 0.2405] },
      ],
    },
  ];

  window.RoadData = {
    CLASSES,
    CLASS_BY_ID,
    RISK_LEVELS,
    MODEL_INFO,
    SAMPLES,
    SEED_RECORDS,
  };
})();
