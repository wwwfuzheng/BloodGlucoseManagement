#!/usr/bin/env bash
# 在服务器上运行一次：bash deploy-webhook/setup.sh
#
# 生成密钥和 systemd 配置，放在 ~/.config/bg-deploy/（在代码仓库外面）。不改系统文件，也不启动任何东西，
# 剩下的几步会打印出来。可以重复运行，会沿用原来的密钥。
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(dirname "$HERE")"
CONF="$HOME/.config/bg-deploy"
die() { echo "$1" >&2; exit 1; }

for c in git node npm flock; do
  command -v "$c" >/dev/null || die "没有找到 ${c}，先装好再运行"
done
NODE="$(command -v node)"

# systemd 读不到 .bashrc，把这几个命令现在所在的目录写进配置
RUN_PATH="$(for c in node npm flock git; do dirname "$(command -v "$c")"; done | awk '!seen[$0]++' | paste -sd: -):/usr/local/bin:/usr/bin:/bin"
[[ "$REPO$NODE$RUN_PATH" =~ ^[A-Za-z0-9/._:@-]+$ ]] || die "路径里只能有字母、数字和 . _ - @：$REPO $RUN_PATH"

umask 077
mkdir -p "$CONF"
[[ -s "$CONF/secret" ]] || head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' > "$CONF/secret"
sed -e "s|__REPO__|$REPO|g" -e "s|__NODE__|$NODE|g" -e "s|__PATH__|$RUN_PATH|g" -e "s|__USER__|$(id -un)|g" \
  "$HERE/bg-deploy.service.template" > "$CONF/bg-deploy.service"

cat <<TEXT
配置已经写到 $CONF/

接下来：

1. 启动接收程序
   sudo cp $CONF/bg-deploy.service /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable bg-deploy
   sudo systemctl restart bg-deploy

2. 在阿里云控制台打开这台服务器的「防火墙」，添加规则：TCP，端口 9321

3. 在 GitHub 仓库的 Settings → Webhooks → Add webhook 填
   Payload URL   http://服务器的公网IP:9321/hooks/bg-deploy
   Content type  application/json
   Secret        $(cat "$CONF/secret")
   事件          Just the push event
TEXT
