"""Local WD14 ONNX inference bridge (CPU, offline, no ComfyUI required)."""
import argparse
import csv
import json
import math
import sys
import time


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--probe', action='store_true')
    args = parser.parse_args()
    if args.probe:
        import importlib.util
        missing = [name for name in ('PIL', 'numpy', 'onnxruntime') if importlib.util.find_spec(name) is None]
        print(json.dumps({'ok': not missing, 'missing': missing}))
        return

    payload = json.load(sys.stdin)
    import numpy as np
    import onnxruntime as ort
    from PIL import Image, ImageOps

    started = time.perf_counter()
    settings = ort.SessionOptions()
    settings.log_severity_level = 3
    settings.intra_op_num_threads = 2
    settings.inter_op_num_threads = 1
    session = ort.InferenceSession(payload['model'], sess_options=settings, providers=['CPUExecutionProvider'])
    info = session.get_inputs()[0]
    shape = info.shape
    nchw = shape[1] == 3
    height, width = (shape[2], shape[3]) if nchw else (shape[1], shape[2])
    height = height if isinstance(height, int) and height > 0 else 448
    width = width if isinstance(width, int) and width > 0 else 448

    with Image.open(payload['image']) as original:
        image = ImageOps.exif_transpose(original).convert('RGBA')
        bg = Image.new('RGBA', image.size, 'white')
        image = Image.alpha_composite(bg, image).convert('RGB')
    ratio = min(width / image.width, height / image.height)
    size = (max(1, round(image.width * ratio)), max(1, round(image.height * ratio)))
    image = image.resize(size, Image.Resampling.LANCZOS)
    canvas = Image.new('RGB', (width, height), 'white')
    canvas.paste(image, ((width - image.width) // 2, (height - image.height) // 2))
    array = np.asarray(canvas, dtype=np.float32)[:, :, ::-1]
    if nchw:
        array = array.transpose(2, 0, 1)
    scores = session.run(None, {info.name: np.ascontiguousarray(array[None, ...])})[0].reshape(-1)

    with open(payload['labels'], encoding='utf-8-sig', newline='') as source:
        labels = list(csv.DictReader(source))
    opts = payload.get('options', {})
    thr = float(opts.get('threshold', 0.35))
    char_thr = float(opts.get('characterThreshold', 0.85))
    excluded = {t.strip().lower().replace(' ', '_') for t in str(opts.get('excludeTags', '')).split(',') if t.strip()}

    tags, ratings = [], []
    for row, score in zip(labels, scores):
        score = float(score)
        if not math.isfinite(score):
            continue
        cat = int(row['category'])
        name = row['name']
        item = {'tag': name, 'confidence': round(score, 4), 'category': cat}
        if cat == 9:
            ratings.append(item)
        elif cat in (0, 4) and score >= (char_thr if cat == 4 else thr) and name.lower().replace(' ', '_') not in excluded:
            tags.append(item)

    tags.sort(key=lambda x: -x['confidence'])
    ratings.sort(key=lambda x: -x['confidence'])
    prompt = []
    for item in tags:
        v = item['tag'].replace('_', ' ') if opts.get('replaceUnderscore', True) else item['tag']
        if opts.get('escapeBrackets', True):
            v = v.replace('(', r'\(').replace(')', r'\)')
        prompt.append(v)

    print(json.dumps({
        'text': ', '.join(prompt),
        'tags': tags[:120],
        'ratings': ratings,
        'elapsedSec': round(time.perf_counter() - started, 2),
        'provider': 'CPU',
    }, ensure_ascii=False))


if __name__ == '__main__':
    try:
        main()
    except Exception as e:
        print(json.dumps({'error': str(e)}, ensure_ascii=False))
        sys.exit(1)
