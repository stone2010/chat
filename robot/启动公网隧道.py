# -*- coding: utf-8 -*-
"""一键把本地 8767 的 OpenAI 兼容 API 暴露到公网（Serveo SSH 隧道）。

用法：
  1. 先启动 `python 赛博太白-虚拟设备.py`
  2. 再运行 `python 启动公网隧道.py`（或双击 启动公网隧道.bat）
  3. 脚本会自动把公网地址写入 _public_url.txt，虚拟设备窗口「API 配置」会显示它

注意：免费隧道每次重连地址会变化，关闭本窗口即失效；API 已强制 Bearer 鉴权。
"""
import os
import re
import subprocess
import sys
import time

PORT = 8767
HERE = os.path.dirname(os.path.abspath(__file__))
GRANDPARENT = os.path.dirname(os.path.dirname(HERE))
URL_FILES = [os.path.join(HERE, '_public_url.txt')]
# 主脚本可能在 robot/ 同级或上一级的workspace根目录，全部同步写入
for d in (HERE, os.path.dirname(HERE), GRANDPARENT):
    if os.path.exists(os.path.join(d, '赛博太白-虚拟设备.py')):
        p = os.path.join(d, '_public_url.txt')
        if p not in URL_FILES:
            URL_FILES.append(p)
PAT = re.compile(r'https://[a-z0-9-]+\.serveousercontent\.com', re.I)


def run_once():
    """建立一次 Serveo 隧道；到期或断开时返回，由外层循环自动重连。"""
    cmd = [
        'ssh', '-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null',
        '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=3',
        '-R', '80:localhost:%d' % PORT, 'serveo.net',
    ]
    try:
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                text=True, encoding='utf-8', errors='replace', bufsize=1)
    except FileNotFoundError:
        print('未找到 ssh，请安装 OpenSSH 客户端（Windows 设置 → 可选功能 → OpenSSH 客户端）')
        return 1
    for line in proc.stdout:
        line = line.rstrip()
        print(line, flush=True)
        m = PAT.search(line)
        if m:
            url = m.group(0)
            for p in URL_FILES:
                with open(p, 'w', encoding='utf-8') as f:
                    f.write(url)
            print('')
            print('[公网地址已自动写入] ' + ', '.join(URL_FILES))
            print('[OpenAI 兼容端点] ' + url + '/v1/chat/completions')
            print('[模型列表]        ' + url + '/v1/models')
            print('')
    return proc.wait()


def main():
    print('正在建立公网隧道 (Serveo，到期自动重连) ...', flush=True)
    while True:
        rc = run_once()
        print('[隧道断开 rc=%s] 3 秒后自动重连…' % rc, flush=True)
        time.sleep(3)


if __name__ == '__main__':
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        print('\n已停止公网隧道')
