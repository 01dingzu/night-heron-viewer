# -*- coding: utf-8 -*-
"""当 git push 走代理被拦时，用 GitHub REST API 直接把工作区文件做成一个 commit 推到仓库。
用法: python tools/push_via_api.py
依赖 gh CLI 已登录（gh api 走 api.github.com，通常可通）。
"""
import base64
import json
import os
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REPO = '01dingzu/night-heron-viewer'
MSG = '水墨鸟谱看图：64 张水墨鸟图 + 本地服务删除 + 线上只读模式'


def api(method, path, payload=None):
    cmd = ['gh', 'api', '-X', method, path]
    if payload is not None:
        cmd += ['--input', '-']
    r = subprocess.run(cmd, input=json.dumps(payload, ensure_ascii=False) if payload is not None else None,
                       capture_output=True, text=True, encoding='utf-8')
    if r.returncode:
        raise RuntimeError('gh api %s %s failed: %s' % (method, path, (r.stderr or r.stdout).strip()[:400]))
    return json.loads(r.stdout) if r.stdout.strip() else {}


def main():
    files = subprocess.run(['git', '-C', ROOT, '-c', 'core.quotepath=false', 'ls-files', '-z'],
                           capture_output=True, text=True, encoding='utf-8').stdout.split('\0')
    files = [f for f in files if f.strip()]
    print('待上传文件 %d 个' % len(files))
    tree = []
    for i, rel in enumerate(files, 1):
        p = os.path.join(ROOT, rel)
        content = base64.b64encode(open(p, 'rb').read()).decode()
        blob = api('POST', '/repos/%s/git/blobs' % REPO, {'content': content, 'encoding': 'base64'})
        tree.append({'path': rel.replace('\\', '/'), 'mode': '100644', 'type': 'blob', 'sha': blob['sha']})
        if i % 10 == 0 or i == len(files):
            print('  blob %d/%d' % (i, len(files)))
    t = api('POST', '/repos/%s/git/trees' % REPO, {'tree': tree})
    c = api('POST', '/repos/%s/git/commits' % REPO, {'message': MSG, 'tree': t['sha']})
    # 空仓库没有 main ref，用 POST 创建；已有则 PATCH 更新
    try:
        api('POST', '/repos/%s/git/refs' % REPO, {'ref': 'refs/heads/main', 'sha': c['sha']})
        print('已创建 main -> %s' % c['sha'][:10])
    except RuntimeError:
        api('PATCH', '/repos/%s/git/refs/heads/main' % REPO, {'sha': c['sha'], 'force': True})
        print('已更新 main -> %s' % c['sha'][:10])
    print('完成：%d 个文件，1 个提交' % len(files))


if __name__ == '__main__':
    main()
