#!/usr/bin/env bash
# 在服务器上执行：构建，然后清空 ~/static/bg/，再把 dist/ 里的文件复制进去
#
# 用法：
#   npm run deploy
#   SKIP_BUILD=1 npm run deploy   # 不重新构建，直接复制现有的 dist/
set -euo pipefail

TARGET="$HOME/static/bg"

cd "$(dirname "$0")/.."

if [[ -z "${SKIP_BUILD:-}" ]]; then
  npm run build
fi

if [[ ! -f dist/index.html ]]; then
  echo "dist/index.html 不存在，先运行 npm run build" >&2
  exit 1
fi

mkdir -p "$TARGET"
# 删掉目录里原有的全部文件（包括隐藏文件），目录本身保留
find "$TARGET" -mindepth 1 -delete
cp -R dist/. "$TARGET/"

echo "已部署到 $TARGET/"
