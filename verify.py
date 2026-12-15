#!/usr/bin/env python3
"""
按 Operit2 宿主的 ToolPkgParser 校验规则静态检查成品包。

逐条对照 core/crates/plugin/sdk/src/toolpkg/ToolPkgParser.rs：
  - manifest.toolpkg_id 必填
  - main / subpackages[].entry 必须是包内真实条目
  - resources[].key 非空，resources[].path 必须存在
  - logo 必须指向已有资源 key，且不是目录、扩展名受支持
  - requires / optional_requires：id 必填、不重复、两者不能有同一 id
  - 版本约束必须是 major.minor.patch 纯数字三段
  - installation_scope 只能是 device / space
  - UI route 的 screen 必须是包内真实条目
"""
import json
import re
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PKG = ROOT / "com.operit.persona_playground.toolpkg"

LOGO_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".bmp"}
VERSION_RE = re.compile(r"^\d+\.\d+\.\d+$")

errors: list[str] = []
warnings: list[str] = []


def check(condition: bool, message: str) -> None:
    if not condition:
        errors.append(message)


def main() -> int:
    if not PKG.is_file():
        print(f"找不到 {PKG.name}，先跑 python3 build.py", file=sys.stderr)
        return 1

    with zipfile.ZipFile(PKG) as archive:
        names = set(archive.namelist())
        manifest = json.loads(archive.read("manifest.json"))

        # toolpkg_id
        toolpkg_id = str(manifest.get("toolpkg_id", "")).strip()
        check(bool(toolpkg_id), "manifest.toolpkg_id 必填")

        # 版本
        version = str(manifest.get("version", "")).strip()
        check(bool(version), "manifest.version 必填")
        check(VERSION_RE.match(version) is not None, f"manifest.version 必须是 major.minor.patch：{version}")

        api_version = str(manifest.get("api_version", "")).strip()
        check(VERSION_RE.match(api_version) is not None, f"manifest.api_version 格式错误：{api_version}")

        # main
        main_entry = str(manifest.get("main", "")).strip()
        check(bool(main_entry), "manifest.main 必填")
        if main_entry:
            check(main_entry in names, f"manifest.main 不在包内：{main_entry}")

        # subpackages
        for index, sub in enumerate(manifest.get("subpackages", [])):
            sub_id = str(sub.get("id", "")).strip()
            entry = str(sub.get("entry", "")).strip()
            check(bool(sub_id), f"subpackages[{index}].id 必填")
            check(bool(entry), f"subpackages[{index}].entry 必填")
            if entry:
                check(entry in names, f"subpackages[{index}].entry 不在包内：{entry}")

        # resources
        resource_keys: list[str] = []
        for index, resource in enumerate(manifest.get("resources", [])):
            key = str(resource.get("key", "")).strip()
            path = str(resource.get("path", "")).strip()
            check(bool(key), f"resources[{index}].key 必填")
            check(bool(path), f"resources[{index}].path 必填")
            if path:
                check(path in names, f"resources[{index}].path 不在包内：{path}")
            if key:
                resource_keys.append(key.lower())

        # logo
        logo = manifest.get("logo")
        if logo:
            logo_key = str(logo).strip().lower()
            check(
                logo_key in resource_keys,
                f"manifest.logo 必须指向已有资源 key：{logo}",
            )
            for resource in manifest.get("resources", []):
                if str(resource.get("key", "")).strip().lower() == logo_key:
                    ext = Path(str(resource.get("path", ""))).suffix.lower()
                    check(
                        ext in LOGO_EXTENSIONS,
                        f"manifest.logo 扩展名不受支持：{ext}",
                    )
                    mime = str(resource.get("mime", "")).lower()
                    check("directory" not in mime, "manifest.logo 不能是目录资源")

        # requires / optional_requires
        def normalize_requirements(field: str) -> list[str]:
            ids: list[str] = []
            for index, requirement in enumerate(manifest.get(field, [])):
                req_id = str(requirement.get("id", "")).strip()
                check(bool(req_id), f"{field}[{index}].id 必填")
                lowered = req_id.lower()
                check(lowered not in ids, f"{field} 存在重复 id：{req_id}")
                ids.append(lowered)
                for version_field in ("min_version", "max_version"):
                    value = requirement.get(version_field)
                    if value is None:
                        continue
                    text = str(value).strip()
                    if text == "":
                        continue
                    check(
                        VERSION_RE.match(text) is not None,
                        f"{field}[{index}].{version_field} 必须是 major.minor.patch：{text}",
                    )
            return ids

        required_ids = normalize_requirements("requires")
        optional_ids = normalize_requirements("optional_requires")
        for req_id in optional_ids:
            check(
                req_id not in required_ids,
                f"同一 id 不能同时出现在 requires 与 optional_requires：{req_id}",
            )

        # installation_scope 只在 Operit2 的 parser 里存在；Operit1 会忽略未知字段。
        # 本项目已不再声明它，若将来加回则必须取值合法。
        scope = manifest.get("installation_scope")
        if scope is not None:
            check(
                str(scope).lower() in {"device", "space"},
                f"installation_scope 只能是 device / space：{scope}",
            )

        # Operit1 的版本门禁（ToolPkgApiVersion.kt）：
        #   1.0.0 → 永久基线，任何 Operit1 都认
        #   1.0.1 → 需要 Operit >= 1.12.1+4（versionCode >= 52）
        #   1.1.0 → 需要 Operit >= 1.12.2
        # 这里只允许 1.0.0，保证 debug(1.1.71) 与正式(1.12.2, code 51) 都能装。
        check(
            api_version == "1.0.0",
            f"api_version 必须是 1.0.0 才能全版本兼容，当前为 {api_version}",
        )

        # 源码文件不应被打进包
        for name in names:
            if name.endswith(".ts") or name.endswith(".map"):
                errors.append(f"包内不应包含源码文件：{name}")
            if name.startswith("src/"):
                errors.append(f"包内不应包含 src/ 目录：{name}")
            if Path(name).name in {"tsconfig.json", "test.js", "test-e2e.js", "test-host.js", "build.py"}:
                errors.append(f"包内不应包含开发文件：{name}")

        # 声明了 ui route 的 screen 必须存在
        main_js = archive.read(main_entry).decode("utf-8") if main_entry in names else ""
        for match in re.finditer(r'screen:\s*["\']([^"\']+)["\']', main_js):
            screen = match.group(1)
            check(screen in names, f"UI screen 不在包内：{screen}")

        entry_count = len(names)

    print(f"包：{PKG.name}  {PKG.stat().st_size} 字节  {entry_count} 个条目")
    if warnings:
        for message in warnings:
            print(f"警告  {message}")
    if errors:
        for message in errors:
            print(f"错误  {message}", file=sys.stderr)
        return 1
    print("manifest 静态校验通过")
    return 0


if __name__ == "__main__":
    sys.exit(main())