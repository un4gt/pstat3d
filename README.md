
# pstat3d — .pstat Call Graph 3D 查看器（本地 FastAPI + React）

目标：替代 PyCharm / pstats 输出的 call graph（不直观），把 `.pstat` 变成一个**可交互、可回放、火焰图联动、可导出**的 3D 场景。

> 只启动本地服务，默认仅监听 `127.0.0.1`，不暴露到公网。

## 功能概览（已实现）

- `.pstat` 解析：基于标准库 `pstats.Stats`
- 图数据：`nodes/edges/roots` + `meta(filters/generated_at)`
- 3D 交互：旋转/缩放/平移、点击节点聚焦、hover tooltip
- 右侧信息面板：详情 / callers / callees（按权重排序，点击跳转）
- 导航：back/forward 历史栈；一键跳到“最重 caller / 最重 callee”
- 回放（拟时间）：
  - `mainpath`：从起点一路跟随“最重 callee”形成热点路径
  - `topscan`：按 `ct` 排序依次高亮 Top-N
  - 播放/暂停、进度条、倍速、HUD
- 火焰图（拟层级树）与 3D 联动：互相点击聚焦；回放同步高亮
- 导出：`graph.json` / `replay.json` / `screenshot.png（仅画布）`

## 目录结构

```text
.
├─ pyproject.toml                 # Python 项目（uv 管理）
├─ src/pstat3d/                    # Python 包：解析 + server + CLI + viewer
│  ├─ __init__.py                  # 导出 view_pstat
│  ├─ cli.py                       # pstat3d CLI
│  ├─ graph.py                     # pstat -> graph（nodes/edges/roots + 过滤）
│  ├─ replay.py                    # 回放序列生成（可选 API：/api/replay）
│  ├─ server.py                    # FastAPI：静态资源 + /api/graph
│  └─ viewer.py                    # view_pstat：起服务 + webbrowser.open
├─ tests/                          # 基本单测：pstat->graph/过滤/环不崩
└─ frontend/                       # React + Vite + TS（bun）
   ├─ package.json
   ├─ vite.config.ts               # base=./，产物输出到 frontend/dist
   ├─ index.html
   └─ src/
      ├─ App.tsx                   # 3D + 面板 + 回放 + 导出 + 联动
      ├─ FlameGraph.tsx            # SVG 火焰图
      ├─ flame.ts                  # flame tree 构造 + 布局
      ├─ types.ts
      ├─ utils.ts
      └─ styles.css
```

## 环境要求

- Python ≥ 3.10（推荐与 `.python-version` 一致）
- `uv`
- `bun`

## 安装 / 构建

### 1) 构建前端（必须）

> Python 服务会托管 `frontend/dist/`；若 dist 不存在，会在首页提示你先 build。

```bash
cd frontend
bun install
bun run build
```

### 2) 运行（CLI）

```bash
# 最简（全部走默认）：port=0 自动分配端口；默认会自动打开浏览器；mode=mainpath；top=800；min_ct=0
uv run pstat3d view path/to/a.pstat

# 常用：设置阈值 + 直接 topscan（等价于 --mode topscan）
uv run pstat3d view path/to/a.pstat --min-ct 0.01 --topscan

# 不自动打开浏览器
uv run pstat3d view path/to/a.pstat --no-open
```

### 3) 运行（库调用）

```bash
uv run python -c "from pstat3d import view_pstat; view_pstat('path/to/a.pstat', port=0, open_browser=True, top=800, min_ct=0.01)"
```

## 测试

```bash
uv run --group dev pytest
```

## API（本地）

- `GET /api/graph?top=800&min_ct=0.01`
  - 返回当前过滤条件下的 `{meta,nodes,edges,roots}`
- `GET /api/replay?mode=mainpath|topscan&start=<nodeId>&top=...&min_ct=...`
  - 返回拟时间回放序列（前端也会在本地生成回放，这个接口主要用于外部复用）

## Graph JSON Schema（简版）

```json
{
  "meta": {
    "source_file": "a.pstat",
    "generated_at": "2026-01-01T00:00:00+00:00",
    "filters": { "top": 800, "min_ct": 0.01 },
    "units": "seconds"
  },
  "nodes": [
    {
      "id": "a1b2c3d4e5",
      "func": "foo",
      "file": "/path/to/x.py",
      "line": 123,
      "tt": 0.1,
      "ct": 2.3,
      "cc": 10,
      "nc": 30,
      "percall_tt": 0.01,
      "percall_ct": 0.07,
      "module": "x",
      "builtin": false
    }
  ],
  "edges": [{ "source": "…", "target": "…", "callcount": 20, "weight": 0.5 }],
  "roots": ["…"]
}
```

## 常见问题

1) 打开后提示“前端静态资源未构建”
- 进入 `frontend/` 执行 `bun install` + `bun run build` 后重启。

2) 图太大、卡顿
- 优先调小 `top` 或提高 `min_ct`，减少节点数量。

3) 安全性
- 服务固定 `127.0.0.1`，不提供公网监听选项。

## 截图（占位）

后续可在 `docs/` 添加截图文件并在此引用。
