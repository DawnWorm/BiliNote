import logging
import sys
from pathlib import Path

# 日志目录
LOG_DIR = Path("logs")
# 沙箱环境（如 WorkBuddy）注入的 PYTHONPATH shim 会拦截 Path.mkdir：
# 即便目录已存在且传入 exist_ok=True，shim 仍会向 host 请求 mkdir 并抛 FileExistsError，
# 导致后端在 import 阶段即崩溃。因此先判目录是否已存在，仅在缺失时创建；
# 并对 FileExistsError 兜底，应对"判断后被其它进程创建"或 shim 误报的竞态。
if not LOG_DIR.is_dir():
    try:
        LOG_DIR.mkdir(parents=True, exist_ok=True)
    except FileExistsError:
        pass

# 日志格式
formatter = logging.Formatter(
    fmt="%(asctime)s [%(levelname)s] %(name)s - %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S"
)

# 控制台输出
console_handler = logging.StreamHandler(sys.stdout)
console_handler.setFormatter(formatter)

# 文件输出
file_handler = logging.FileHandler(LOG_DIR / "app.log", encoding="utf-8")
file_handler.setFormatter(formatter)

# 获取日志器

def get_logger(name: str) -> logging.Logger:
    logger = logging.getLogger(name)
    if not logger.handlers:
        logger.setLevel(logging.INFO)
        logger.addHandler(console_handler)
        logger.addHandler(file_handler)
        logger.propagate = False
    return logger
