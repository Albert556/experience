import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const PYTHON_STITCHER = `
import json, math, os, sys
from PIL import Image, ImageDraw

payload = json.loads(sys.stdin.read())
items = payload["items"]
out_path = payload["outputPath"]
tile_width = int(payload.get("tileWidth", 420))
cols = int(payload.get("columns", 0))
redact_top_px = int(payload.get("redactTopStatusBarPx", 0))
padding = 16
header_h = 34

if not items:
    raise SystemExit("No input images provided")

if cols <= 0:
    cols = 2 if len(items) <= 4 else 3

tiles = []
orig_total_pixels = 0
for idx, it in enumerate(items, 1):
    p = it["path"]
    label = it.get("label") or os.path.basename(p)
    im = Image.open(p).convert("RGB")
    ow, oh = im.size
    orig_total_pixels += ow * oh
    if redact_top_px > 0 and redact_top_px < oh:
        d0 = ImageDraw.Draw(im)
        d0.rectangle([0, 0, ow, redact_top_px], fill=(24, 24, 28))
    scale = tile_width / float(ow)
    th = max(1, int(round(oh * scale)))
    resized = im.resize((tile_width, th), Image.Resampling.LANCZOS if hasattr(Image, "Resampling") else Image.LANCZOS)
    tiles.append((f"[{idx}] {label} ({ow}x{oh})", resized))

rows = math.ceil(len(tiles) / cols)
max_tile_h = max(t[1].size[1] for t in tiles)
cell_w = tile_width
cell_h = header_h + max_tile_h
canvas_w = padding + cols * (cell_w + padding)
canvas_h = padding + rows * (cell_h + padding)

canvas = Image.new("RGB", (canvas_w, canvas_h), (242, 244, 248))
draw = ImageDraw.Draw(canvas)

for i, (caption, img) in enumerate(tiles):
    r = i // cols
    c = i % cols
    x = padding + c * (cell_w + padding)
    y = padding + r * (cell_h + padding)
    draw.rectangle([x, y, x + cell_w, y + header_h], fill=(32, 36, 44))
    draw.text((x + 8, y + 10), caption[:56], fill=(245, 247, 250))
    canvas.paste(img, (x, y + header_h))
    draw.rectangle([x, y, x + cell_w, y + header_h + img.size[1]], outline=(180, 188, 200), width=1)

os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
canvas.save(out_path, format="PNG", optimize=True)
out_pixels = canvas_w * canvas_h
reduction = round(100.0 * (1.0 - (out_pixels / max(1, orig_total_pixels))), 1)
print(json.dumps({
    "outputPath": os.path.abspath(out_path),
    "inputCount": len(items),
    "grid": f"{cols}x{rows}",
    "outputSize": {"width": canvas_w, "height": canvas_h},
    "pixelReductionPercent": reduction
}))
`;

export function makeContactSheet({
  images = [],
  outputPath = '',
  tileWidth = 420,
  columns = 0,
  redactTopStatusBarPx = 0
} = {}) {
  if (!Array.isArray(images) || images.length === 0) {
    throw new Error('images 不能为空，请传入 2～9 张截图路径。');
  }
  if (images.length > 9) {
    throw new Error('单张拼图最多支持 9 张截图，建议每批 4～6 张以保证视觉可读性。');
  }
  if (!outputPath) {
    throw new Error('必须指定 outputPath（建议放在 /tmp/ 目录下，严禁写入仓库目录）。');
  }

  const normalized = images.map((entry) => {
    const obj = typeof entry === 'string' ? { path: entry } : entry;
    if (!obj || !obj.path || !fs.existsSync(obj.path)) {
      throw new Error(`截图文件不存在: ${obj && obj.path}`);
    }
    return { path: path.resolve(obj.path), label: obj.label || path.basename(obj.path) };
  });

  const stdout = execFileSync('python3', ['-c', PYTHON_STITCHER], {
    input: JSON.stringify({
      items: normalized,
      outputPath: path.resolve(outputPath),
      tileWidth: Math.max(240, Math.min(Number(tileWidth) || 420, 640)),
      columns: Number(columns) || 0,
      redactTopStatusBarPx: Math.max(0, Number(redactTopStatusBarPx) || 0)
    }),
    encoding: 'utf8',
    timeout: 15000
  });

  const info = JSON.parse(stdout.trim());
  return {
    ...info,
    recommendedReadMode: '请使用当前 Agent 的图片读取工具查看 outputPath（支持分辨率参数时优先选 medium，纯结构核对可用 low，如 Antigravity 的 read_file + MediaResolution="medium"）；仅发现局部疑难缺陷时再单独高清查看对应原图。'
  };
}
