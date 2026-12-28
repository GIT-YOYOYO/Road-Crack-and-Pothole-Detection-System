from ultralytics import YOLO

# 1. 加载你刚刚训练好的最优权重文件
# 注意：请根据你的实际文件夹名称，修改下面 best.pt 的路径
model = YOLO('runs/detect/runs/20261228_162741_yolov8n_rdd/weights/best.pt')

# 2. 执行导出
model.export(
    format='onnx',   # 指定导出格式为 ONNX
    imgsz=512,       # 输入尺寸，建议与你训练时的 imgsz 保持一致
    simplify=True,   # 开启模型简化，去除冗余节点，减小模型体积
    opset=12         # ONNX 算子集版本，12 兼容性最好
)
