#!/bin/sh
# 从 operit2-src 重新编译 dist，并强制校验产物与源码一致。
#
# 为什么需要这个脚本：仓库里曾经出现「脱钩」—— operit2-src/src/*.ts 与 dist/*.js
# 各改各的，改源码不影响包，改 dist 又会被下一次编译覆盖。原因是 tsconfig 的
# include 指向上游本机路径 ../../o2/plugins/types/**/*.d.ts，那个目录不存在，
# tsc 一编译就报满屏错，于是没人编译，dist 就靠手改活着。
#
# 现在 types/globals.d.ts 自带宿主声明，tsconfig 的 outDir 指回仓库根的 dist，
# 一条命令即可保证「源码 = 产物」。
set -e
cd "$(dirname "$0")"

TSC="${TSC:-}"
if [ -z "$TSC" ]; then
  if [ -x ./node_modules/.bin/tsc ]; then
    TSC=./node_modules/.bin/tsc
  elif command -v tsc >/dev/null 2>&1; then
    TSC=tsc
  elif [ -x /tmp/node_modules/.bin/tsc ]; then
    TSC=/tmp/node_modules/.bin/tsc
  else
    echo "找不到 tsc。装一个：npm i -g typescript（或 npm i typescript 到本目录）" >&2
    exit 1
  fi
fi

echo "== 类型检查 =="
"$TSC" -p operit2-src --noEmit

echo "== 编译到 dist/ =="
rm -rf dist
"$TSC" -p operit2-src

echo "== 产物清单 =="
find dist -name '*.js' | sort

echo "== 跑测试 =="
node operit2-src/test-e2e.js >/dev/null
for t in test.js test-host.js test-integrity.js test-exclusive.js test-migrate.js test-rebrand.js test-real.js test-input.js test-prefill.js; do
  node "$t" >/dev/null
  printf '  ok  %s\n' "$t"
done

echo "源码与产物已同步。"
