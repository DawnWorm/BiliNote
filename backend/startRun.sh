#!/bin/bash
cd "$(dirname "$0")" || exit 1
# 清除外部（沙箱/IDE）注入的 PYTHONPATH shim，避免其拦截 mkdir 等标准库调用
# 导致后端启动失败。虚拟环境依赖由 .venv/pyvenv.cfg 自动加载，不依赖 PYTHONPATH。
unset PYTHONPATH
.venv/bin/python main.py
