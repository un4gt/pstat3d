from __future__ import annotations

import socket
import urllib.parse
import webbrowser
from dataclasses import dataclass
from typing import Optional

import uvicorn

from .server import create_app


def _pick_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


@dataclass(frozen=True)
class ViewOptions:
    pstat_path: str
    port: int = 0
    open_browser: bool = True
    top: int = 800
    min_ct: float = 0.0
    mode: str = "mainpath"


def view_pstat(
    pstat_path: str,
    *,
    port: int = 0,
    open_browser: bool = True,
    top: int = 800,
    min_ct: float = 0.0,
    mode: str = "mainpath",
) -> None:
    """
    以本地 Web 方式查看 .pstat：启动仅监听 127.0.0.1 的 FastAPI，并可选自动打开浏览器。

    参数：
    - port=0：自动分配端口
    - top/min_ct：默认过滤参数（前端仍可调整）
    - mode：默认回放模式（mainpath / topscan）
    """

    actual_port = int(port) if int(port) != 0 else _pick_free_port()
    app = create_app(pstat_path=pstat_path, default_top=top, default_min_ct=min_ct, default_mode=mode)

    url = f"http://127.0.0.1:{actual_port}/"
    if open_browser:
        qs = urllib.parse.urlencode({"top": str(top), "min_ct": str(min_ct), "mode": mode})
        webbrowser.open_new_tab(url + "?" + qs)

    uvicorn.run(app, host="127.0.0.1", port=actual_port, log_level="info")

