# -*- coding: utf-8 -*-
"""重建看图程序资源：生成 photos/ 与 data.js（全量 72 张）。

用法:
  python tools/build_viewer.py                 # 全量重建，恢复全部 72 张（含已删的）
  python tools/build_viewer.py --keep-current  # 保留现有 data.js 的删除结果，只补齐 photos 文件

素材来源：
  原 48 张 <- night-heron-gallery/utils/gallery-data.js + assets/<组>/<id>.jpg（已去水印 640px）
  续谱 24 张 <- night-heron/art/24new/*.png（tools/new-birds.json 定义名录与形态基准）
  单幅 1 张 <- night-heron/art/single/01_夜鹭.jpg（tools/single-images.json）
新素材统一走 dewatermark.remove_watermark 去右下角 AI 水印后缩放到 640x640。
"""
import json
import os
import shutil
import sys
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WORKSPACE = os.path.dirname(ROOT)
GALLERY = os.path.join(WORKSPACE, 'night-heron-gallery')
ART = os.path.join(WORKSPACE, 'night-heron', 'art')
PHOTOS = os.path.join(ROOT, 'photos')
sys.path.insert(0, os.path.join(GALLERY, 'tools'))
from dewatermark import remove_watermark  # noqa: E402

KEEP = ('birds24', 'forest24')


def load(path):
    with open(path, encoding='utf-8') as f:
        return json.load(f)


def read_legacy():
    """原 48 张：清单 + 已去水印压缩图 -> [(item, src_path, 需去水印)]"""
    text = open(os.path.join(GALLERY, 'utils', 'gallery-data.js'), encoding='utf-8').read()
    data = json.loads(text[len('module.exports = '):].strip().rstrip(';'))
    groups = [g for g in data['groups'] if g['key'] in KEEP]
    out = []
    for x in data['items']:
        if x['g'] not in KEEP:
            continue
        out.append(({k: x[k] for k in ('id', 't', 'g', 'gl', 'w', 'h')},
                    os.path.join(GALLERY, 'assets', x['g'], x['id'] + '.jpg'), False))
    return groups, out


def read_new():
    """续谱 24 张 + 单幅图"""
    meta = load(os.path.join(ROOT, 'tools', 'new-birds.json'))
    groups = [{'key': meta['group_key'], 'label': meta['batch']}]
    out = []
    for i, b in enumerate(meta['birds'], 1):
        src = os.path.join(ART, '24new', '%02d_%s.png' % (i, b['name']))
        out.append(({'id': b['id'], 't': b['name'], 'g': meta['group_key'],
                     'gl': meta['batch'], 'w': 640, 'h': 640}, src, True))
    singles = load(os.path.join(ROOT, 'tools', 'single-images.json'))
    seen = {g['key'] for g in groups}
    for s in singles:
        if s['group_key'] not in seen:
            groups.append({'key': s['group_key'], 'label': s['group_label']})
            seen.add(s['group_key'])
        out.append(({'id': s['id'], 't': s['name'], 'g': s['group_key'],
                     'gl': s['group_label'], 'w': 640, 'h': 640},
                    os.path.join(ART, 'single', os.path.basename(s['src'])), True))
    return groups, out


def make_photo(src, dst, dewatermark):
    if dewatermark:
        with Image.open(src) as im:
            im = remove_watermark(im.convert('RGB'))
        im = im.resize((640, 640), Image.LANCZOS)
        im.save(dst, 'JPEG', quality=85)
    else:
        shutil.copy2(src, dst)


def main():
    keep_current = '--keep-current' in sys.argv
    groups1, items1 = read_legacy()
    groups2, items2 = read_new()
    groups = groups1 + groups2
    all_items = items1 + items2
    os.makedirs(PHOTOS, exist_ok=True)

    if keep_current:
        text = open(os.path.join(ROOT, 'data.js'), encoding='utf-8').read()
        cur = json.loads(text[text.index('=') + 1:].strip().rstrip(';'))
        wanted = {x['id'] for x in cur['items']}
        made = 0
        for item, src, dw in all_items:
            if item['id'] in wanted:
                make_photo(src, os.path.join(PHOTOS, item['id'] + '.jpg'), dw)
                made += 1
        print('--keep-current: 保留现有 %d 条清单，补齐 %d 个图片文件' % (len(cur['items']), made))
        return

    for item, src, dw in all_items:
        make_photo(src, os.path.join(PHOTOS, item['id'] + '.jpg'), dw)
    payload = {'groups': groups, 'items': [x[0] for x in all_items]}
    with open(os.path.join(ROOT, 'data.js'), 'w', encoding='utf-8') as f:
        f.write('window.VIEWER_DATA = ' + json.dumps(payload, ensure_ascii=False, indent=2) + ';\n')
    print('全量重建 %d 张图 / %d 个分组 -> data.js' % (len(all_items), len(groups)))


if __name__ == '__main__':
    main()
