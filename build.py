#!/usr/bin/env python3
"""
把 dsh_purge 打成 ToolPkg 压缩包。

打包规则对照 Operit2 的 sync_plugin_packages.py：
  - manifest.json 必须在根
  - manifest.main 与 subpackages[].entry 声明的 JS 必须存在
  - 条目按路径排序、固定 mtime/权限，保证包身份可复现
"""
import json
import os
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "com.operit.persona_playground.toolpkg"

EXCLUDE_FILES = {
    "tsconfig.json",
    "test.js",
    "test-e2e.js",
    "test-host.js",
    "build.py",
    "verify.py",
    "verify.js",
    "build.js",
    "README.md",
    "LICENSE",
    ".gitignore",
}

# 只打包这三类，其余一律不进包：源码、测试、双版本对照目录都在此之外。
INCLUDE_FILES = {"manifest.json"}

# 排除的顶层目录：Operit2 的 TypeScript 源码树、开发脚本目录
EXCLUDE_TOP_DIRS = {"operit2-src", "src", "dist-op1"}



def collect(root: Path) -> list[Path]:
    files: list[Path] = []
    for path in sorted(root.rglob("*")):
        if not path.is_file():
            continue
        rel = path.relative_to(root)
        parts = set(rel.parts)
        if parts & {"node_modules", "__pycache__", ".git"}:
            continue
        # 顶层目录白名单：只允许 dist/ 与 resources/
        if len(rel.parts) > 1 and rel.parts[0] in EXCLUDE_TOP_DIRS:
            continue
        if len(rel.parts) > 1 and rel.parts[0] not in {"dist", "resources"}:
            continue
        # 顶层只允许 manifest.json 进包。曾经的 bug：check.js / audit-dedup.js 这类
        # 开发期脚本因为「名字不以 test 开头」被漏进包里，白占 6KB 还让包内容不可预测。
        if len(rel.parts) == 1 and rel.name != "manifest.json":
            continue
        if rel.name in EXCLUDE_FILES:
            continue
        # 测试脚本一律不进包（test.js / test-host.js / test-e2e.js / test-exclusive.js …）
        if rel.name.startswith("test") and rel.suffix == ".js":
            continue
        if rel.suffix in {".ts", ".map", ".toolpkg", ".py", ".md"} and rel.parts[0] != "resources":
            continue
        files.append(path)
    return files


def main() -> int:
    manifest_path = ROOT / "manifest.json"
    if not manifest_path.is_file():
        print("manifest.json 缺失", file=sys.stderr)
        return 1
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))

    files = collect(ROOT)
    names = {p.relative_to(ROOT).as_posix() for p in files}

    # 校验 manifest 声明的入口都存在
    required: list[tuple[str, str]] = []
    main_entry = manifest.get("main", "")
    if main_entry:
        required.append(("manifest.main", main_entry))
    for index, sub in enumerate(manifest.get("subpackages", [])):
        required.append((f"subpackages[{index}].entry", sub["entry"]))
    missing = [(label, value) for label, value in required if value not in names]
    if missing:
        for label, value in missing:
            print(f"缺少 {label} = {value}", file=sys.stderr)
        return 1

    # 校验资源声明都存在
    for resource in manifest.get("resources", []):
        rel = resource["path"]
        if rel not in names:
            print(f"缺少资源 {resource['key']} = {rel}", file=sys.stderr)
            return 1

    if OUT.exists():
        OUT.unlink()

    with zipfile.ZipFile(OUT, "w", zipfile.ZIP_DEFLATED) as archive:
        for path in files:
            rel = path.relative_to(ROOT).as_posix()
            info = zipfile.ZipInfo(rel)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            info.file_size = path.stat().st_size
            with path.open("rb") as source, archive.open(info, "w") as target:
                target.write(source.read())

    print(f"产出 {OUT.name}  {OUT.stat().st_size} 字节  共 {len(files)} 个条目")
    for path in files:
        print(f"  {path.relative_to(ROOT).as_posix()}")
    return 0


if __name__ == "__main__":
    sys.exit(main())