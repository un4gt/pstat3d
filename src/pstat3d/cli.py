from __future__ import annotations

import argparse
import sys

from .viewer import view_pstat


def _build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="pstat3d", description=".pstat call graph 3D 查看器（本地 Web）")
    sub = p.add_subparsers(dest="cmd", required=True)

    view = sub.add_parser("view", help="启动本地服务并打开 3D 查看器")
    view.add_argument("pstat", help=".pstat 文件路径")
    view.add_argument("--port", type=int, default=0, help="端口（0 表示自动分配）")
    view.add_argument("--no-open", action="store_true", help="不自动打开浏览器")
    view.add_argument("--top", type=int, default=800, help="Top-N 节点过滤（0 表示不限制）")
    view.add_argument("--min-ct", type=float, default=0.0, help="最小 ct 阈值（秒）")

    mode_group = view.add_mutually_exclusive_group()
    mode_group.add_argument(
        "--mode",
        type=str,
        default="mainpath",
        choices=["mainpath", "topscan"],
        help="默认回放模式（可用 --topscan/--mainpath 简化）",
    )
    mode_group.add_argument("--topscan", dest="mode", action="store_const", const="topscan", help="等价于 --mode topscan")
    mode_group.add_argument("--mainpath", dest="mode", action="store_const", const="mainpath", help="等价于 --mode mainpath")
    return p


def main(argv: list[str] | None = None) -> None:
    args = _build_parser().parse_args(argv)

    if args.cmd == "view":
        try:
            view_pstat(
                args.pstat,
                port=args.port,
                open_browser=not args.no_open,
                top=args.top,
                min_ct=args.min_ct,
                mode=args.mode,
            )
        except KeyboardInterrupt:
            return
        except Exception as e:  # noqa: BLE001
            print(f"启动失败：{e}", file=sys.stderr)
            raise SystemExit(1) from e
        return

    raise SystemExit(2)


if __name__ == "__main__":
    main(sys.argv[1:])
