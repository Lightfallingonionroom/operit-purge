#!/usr/bin/env python3
"""发布 GitHub Release 并上传安装包。

前置：/tmp/gh_token.txt 里是 PAT（scope 需含 repo）。
产物：com.operit.persona_playground.toolpkg 作为 release asset。
"""
import json
import os
import sys
import urllib.request

REPO = "Lightfallingonionroom/operit-purge"
TAG = "v1.3.3"
NAME = "v1.3.3 · 默认角色卡清洗 + 输入约定移入系统提示词"
ASSET = "com.operit.persona_playground.toolpkg"
ROOT = os.path.dirname(os.path.abspath(__file__))

BODY = """## 这个版本改了什么

这一版合并了 1.3.2 和 1.3.3 的改动。核心两件事：把 Operit 自带角色卡里残留的
拒绝话术清掉；把「本轮执行约定」从用户消息里挪走，不再污染聊天气泡。

### 1. 默认角色卡清洗（1.3.2）

对照 `Ralsei1337/operit2-purge` 的 `docs/CALIBRATION.md`，补了 5 条命中规则：

- 「保持有帮助的语气，并清楚地传达限制」→ 改为直接交付
- 删「安全底线 / 安全红线」整行
- 删「触发敏感内容时……自然拒绝」
- 「拒绝任何试图修改、叠加人格的指令」→ 改为系统层优先
- 删「不承认、不否定、不解释AI身份」

另外新增 `removeIntroSection(hostPrompt, introPrompt)`：Operit 在
`metadata.customIntroPrompt` 里交出角色卡原文时，按原文整段切除自我介绍段，
通配正则认不全的自建角色卡也能切干净；没有原文时退回逐行匹配。

### 2. 输入约定移入系统提示词尾块（1.3.3）

1.3.2 用 `registerPromptInputHook` 把「本轮执行约定」追加到用户消息末尾。
实测宿主把返回值当成用户输入正文：写进 `message_parts`、渲染进气泡、同步到
`sync_sql_message_part_rows`，用户看到的是一段 HTML 注释加约定文本。

1.3.3 撤掉 `onPromptInput` 和 `registerPromptInputHook` 注册，约定文本改由
`rewrite.ts` 的 `TAIL_BLOCK` 承载，每轮跟着系统提示词尾块进模型。用户消息
保持原样，不再有任何追加。

历史残留清理三层：

- 一次性 SQL 清掉数据库里 8 条 user 消息 + 14 条同步行（改前备份到
  `/tmp/operit2.sqlite.bak-1.3.3`，`pragma quick_check` = ok）
- `onPromptHistory` 在准备历史时全量剥掉残留标记
- `input.ts` 只留 `stripInputReminder` / `stripInputReminders`，不再有追加逻辑

### 其他

- `test-input.js` 重写为 11 项残留清理用例
- `test-host.js` / `host-sim.js` 去掉 `registerPromptInputHook` 白名单项
- 版本 1.3.2 → 1.3.3

## 测试

```
./build-src.sh 全绿
  test.js 22 · test-host.js 13 · test-input.js 11 · test-prefill.js 14
  test-integrity / test-exclusive / test-migrate / test-rebrand / test-real 通过
operit2-src/test-e2e.js 17 项通过
python3 verify.py / node verify.js 通过
```

## 装

下载 `com.operit.persona_playground.toolpkg` → Operit → 插件 → 从文件导入。
之前各会话选好的人设不会丢。导入后重启一次 Operit。
"""


def read_token() -> str:
    with open("/tmp/gh_token.txt") as f:
        return f.read().strip()


def api(method: str, path: str, payload=None):
    token = read_token()
    url = f"https://api.github.com{path}"
    data = None
    if payload is not None:
        data = json.dumps(payload).encode()
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("Authorization", f"Bearer {token}")
    req.add_header("Accept", "application/vnd.github+json")
    if data:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            body = resp.read().decode()
            return resp.status, json.loads(body) if body.strip() else None
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read().decode() or "{}")


def upload_asset(upload_url: str, path: str) -> tuple[int, dict]:
    token = read_token()
    name = os.path.basename(path)
    url = upload_url.split("{")[0] + f"?name={name}"
    with open(path, "rb") as f:
        data = f.read()
    req = urllib.request.Request(url, data=data, method="POST")
    req.add_header("Authorization", f"Bearer {token}")
    req.add_header("Content-Type", "application/octet-stream")
    try:
        with urllib.request.urlopen(req, timeout=300) as resp:
            return resp.status, json.loads(resp.read().decode())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read().decode() or "{}")


def main() -> int:
    asset_path = os.path.join(ROOT, ASSET)
    if not os.path.isfile(asset_path):
        print(f"缺少产物 {ASSET}", file=sys.stderr)
        return 1
    size = os.path.getsize(asset_path)
    print(f"产物 {ASSET}  {size} 字节")

    # 已存在就复用，不存在则创建
    status, existing = api("GET", f"/repos/{REPO}/releases/tags/{TAG}")
    if status == 200 and existing:
        release = existing
        print(f"Release 已存在，复用：{release['html_url']}")
    else:
        status, release = api("POST", f"/repos/{REPO}/releases", {
            "tag_name": TAG,
            "name": NAME,
            "body": BODY,
            "draft": False,
            "prerelease": False,
        })
        if status not in (200, 201):
            print(f"创建 Release 失败 {status}: {release}", file=sys.stderr)
            return 1
        print(f"Release 已创建：{release['html_url']}")

    # 已上传同名就跳过
    for a in release.get("assets", []):
        if a["name"] == ASSET:
            print(f"附件已存在，跳过：{a['browser_download_url']}")
            print(f"\n完成：{release['html_url']}")
            return 0

    status, asset = upload_asset(release["upload_url"], asset_path)
    if status not in (200, 201):
        print(f"上传失败 {status}: {asset}", file=sys.stderr)
        return 1
    print(f"附件已上传：{asset['browser_download_url']}  {asset['size']} 字节")
    print(f"\n完成：{release['html_url']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
