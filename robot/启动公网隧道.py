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

PORT = 8767
HERE = os.path.dirname(os.path.abspath(__file__))
PARENT = os.path.dirname(HERE)
URL_FILES = [os.path.join(HERE, '_public_url.txt')]
if os.path.exists(os.path.join(PARENT, '赛博太白-虚拟设备.py')):
    URL_FILES.append(os.path.join(PARENT, '_public_url.txt'))
PAT = re.compile(r'https://[a-z0-9-]+\.serveousercontent\.com', re.I)


def main():
    print('正在建立公网隧道 (Serveo) ...', flush=True)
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

        # 隧道断开时自动重连
        if 'Connection closed' in line or 'Connection reset' in line:
            print('隧道断开，3 秒后自动重连…', flush=True)
            try:
                proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                proc.terminate()
            return 2
    return proc.wait()


if __name__ == '__main__':
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        print('\n已停止公网隧道')
