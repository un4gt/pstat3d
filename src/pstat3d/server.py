from __future__ import annotations
from pathlib import Path
from typing import Any, Dict, Optional

from fastapi import FastAPI, Query
from fastapi.responses import HTMLResponse
from fastapi.staticfiles import StaticFiles

from .graph import FullGraph, build_full_graph
from .replay import build_mainpath_replay, build_topscan_replay


def _frontend_dist_dir() -> Path:
    # 约定：前端静态产物在 frontend/dist/
    return Path(__file__).resolve().parents[2] / "frontend" / "dist"


class SPAStaticFiles(StaticFiles):
    """
    SPA 静态资源托管：
    - 正常请求静态文件（/assets/...）
    - 未命中时回退到 index.html（支持前端路由/深链接）
    """

    async def get_response(self, path: str, scope):  # type: ignore[override]
        response = await super().get_response(path, scope)
        if response.status_code == 404 and not (path == "api" or path.startswith("api/")):
            return await super().get_response("index.html", scope)
        return response


def create_app(
    *,
    pstat_path: str,
    default_top: int = 800,
    default_min_ct: float = 0.0,
    default_mode: str = "mainpath",
) -> FastAPI:
    app = FastAPI(title="pstat3d", version="0.1.0")

    try:
        full_graph: FullGraph = build_full_graph(pstat_path)
    except FileNotFoundError as e:
        raise RuntimeError(f"找不到 .pstat 文件：{pstat_path}") from e
    except Exception as e:  # noqa: BLE001
        raise RuntimeError(f"读取/解析 .pstat 失败：{pstat_path}，原因：{e}") from e

    dist_dir = _frontend_dist_dir()
    index_file = dist_dir / "index.html"

    @app.get("/api/graph")
    def api_graph(
        top: int = Query(default_top, ge=0, le=200_000),
        min_ct: float = Query(default_min_ct, ge=0.0),
    ) -> Dict[str, Any]:
        return full_graph.filtered(top=top, min_ct=min_ct)

    @app.get("/api/replay")
    def api_replay(
        mode: str = Query(default_mode, pattern="^(mainpath|topscan)$"),
        start: Optional[str] = Query(None),
        top: int = Query(default_top, ge=0, le=200_000),
        min_ct: float = Query(default_min_ct, ge=0.0),
        top_n: int = Query(50, ge=1, le=10_000),
    ) -> Dict[str, Any]:
        graph = full_graph.filtered(top=top, min_ct=min_ct)
        if mode == "mainpath":
            return build_mainpath_replay(graph, start=start)
        return build_topscan_replay(graph, top_n=top_n)

    @app.get("/api/meta")
    def api_meta() -> Dict[str, Any]:
        return {
            "source_file": full_graph.source_file,
            "generated_at": full_graph.generated_at,
            "defaults": {"top": default_top, "min_ct": float(default_min_ct), "mode": default_mode},
        }

    if dist_dir.exists() and index_file.exists():
        app.mount("/", SPAStaticFiles(directory=str(dist_dir), html=True), name="static")
    else:
        # dist 不存在时给出清晰提示（仍保留 /api 能用）
        @app.get("/")
        def no_frontend() -> HTMLResponse:
            return HTMLResponse(
                status_code=200,
                content=(
                    "<h2>前端静态资源未构建</h2>"
                    "<p>请先执行：</p>"
                    "<pre>cd frontend\nbun install\nbun run build</pre>"
                    "<p>然后重新启动 pstat3d。</p>"
                ),
            )

    return app
