#!/usr/bin/env bash
# 在服务器上由 webhook 触发，也可以手动运行：bash deploy-webhook/deploy.sh
#
# 拉取 main → 装依赖 → 跑全部测试 → npm run deploy（构建并发布）。
# 哪一步失败就停在哪一步，还没发布的话网站仍是上一个版本。
# 结果记在 ~/.local/state/bg-deploy/：history.log 每次一行，last.log 是最近一次的完整输出。
set -euo pipefail

BRANCH=main
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STATE="$HOME/.local/state/bg-deploy"
mkdir -p "$STATE"
export GIT_TERMINAL_PROMPT=0 # 拉代码要密码时直接失败，不要一直等着输入

# 同一时间只部署一次，后来的排队。-o：不让 npm 的子进程占着锁
if [[ -z "${BG_DEPLOY_LOCKED:-}" ]]; then
  exec flock -o "$STATE/lock" env BG_DEPLOY_LOCKED=1 bash "$REPO/deploy-webhook/deploy.sh"
fi

step='准备'
commit='未知版本'
record() { echo "$(date '+%F %T')  $1" | tee -a "$STATE/history.log"; }
on_exit() {
  local code=$?
  if [[ $code -eq 0 ]]; then record "成功  $commit"; else record "失败  $commit  停在「${step}」，详情见 $STATE/last.log"; fi
}

fetch() {
  local i
  for i in 1 2 3; do
    # 一分钟都没什么速度就断开重来，免得一直卡着
    git -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=60 fetch origin "$BRANCH" && return 0
    echo "第 $i 次拉取失败"
    [[ $i -eq 3 ]] || sleep "${BG_DEPLOY_RETRY_SECONDS:-15}"
  done
  return 1
}

# 写成函数，先整个读进来再执行：下面更新代码时会换掉这个文件
main() {
  trap on_exit EXIT
  cd "$REPO"

  step='找 Node'
  command -v node >/dev/null && command -v npm >/dev/null || { echo '没有找到 node 或 npm'; exit 1; }
  echo "node $(node --version)，npm $(npm --version)"

  step='检查代码目录'
  if [[ "$(git symbolic-ref --short -q HEAD || true)" != "$BRANCH" ]]; then
    echo "$REPO 现在不在 $BRANCH 分支上，先运行 git switch $BRANCH"; exit 1
  fi
  if [[ -n "$(git status --porcelain --untracked-files=no)" ]]; then
    echo "$REPO 里有改过但没提交的文件，不会覆盖。先处理掉再部署："
    git status --short --untracked-files=no
    exit 1
  fi

  step='拉取代码'
  fetch
  git merge --ff-only FETCH_HEAD
  commit="$(git log -1 --format='%h %s')"

  step='安装依赖'
  npm ci --include=dev --cache .npm-cache

  step='测试'
  # 服务器可能比较慢：放宽超时，偶尔没赶上的再试。真有问题的测试三次都会失败
  npm test -- --testTimeout=60000 --retry=2

  step='构建和发布'
  npm run deploy
}

main > >(tee "$STATE/last.log") 2>&1
exit
