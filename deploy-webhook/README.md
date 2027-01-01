# 推送 main 后自动部署

推送 `main` 后，GitHub 通知服务器，服务器自己拉代码、构建、发布：

```
推送 main → GitHub → 服务器 9321 端口（server.mjs，核对签名和分支）
                     → deploy.sh：拉取 → npm ci → npm run deploy
```

哪一步失败就停在哪一步。类型检查或构建没过，网站仍是上一个版本。最后一步就是原来的 `npm run deploy`，手动部署照旧能用。

| 文件 | 做什么 |
|---|---|
| `setup.sh` | 在服务器上运行一次，生成密钥和 systemd 配置 |
| `server.mjs` | 接收 GitHub 的通知，只用 Node 自带的模块 |
| `deploy.sh` | 部署，也可以手动运行 |
| `bg-deploy.service.template` | systemd 配置的模板 |

**推送 `main` 就等于上线**，手机下次打开会自动换成新版本。**服务器上不跑测试，推送前先在本机运行 `npm test`，全部通过再推。** 没确认好的改动先放在别的分支。

## 第一次设置

都在服务器上做，用平时部署的那个用户（不要用 root），代码目录要在 `main` 分支上。

1. 更新代码，先手动跑一遍。第一次要装依赖，可能会花几分钟。最后一行是「成功」再往下做：

   ```bash
   cd ~/github/BloodGlucoseManagement
   git pull
   bash deploy-webhook/deploy.sh
   ```

2. 生成密钥和配置。它不改系统文件，会打印出后面几步要用的命令和密钥：

   ```bash
   bash deploy-webhook/setup.sh
   ```

3. 照打印出来的做：启动接收程序、在阿里云控制台的「防火墙」放行 TCP 9321、在 GitHub 上添加 Webhook。

4. 添加后 GitHub 会先发一个 ping。在 Settings → Webhooks 里点开这一条，「Recent Deliveries」里是绿色的勾就通了。

密钥只在服务器的 `~/.config/bg-deploy/secret` 和 GitHub 上，不要写进代码仓库。

## 平时怎么看

```bash
tail ~/.local/state/bg-deploy/history.log     # 每次部署一行：成功或停在哪一步
less ~/.local/state/bg-deploy/last.log        # 最近一次的完整输出
sudo journalctl -u bg-deploy -n 50            # 接收程序收到了什么
```

**部署失败不会通知你。** GitHub 上的绿勾只说明通知送到了，不代表部署成功。推送几分钟后看一眼 `history.log`。

想重新部署，运行 `bash deploy-webhook/deploy.sh`，或者在 GitHub 的「Recent Deliveries」里点「Redeliver」。

## 出问题时

| 看到什么 | 怎么办 |
|---|---|
| GitHub 显示连接超时 | 看阿里云防火墙有没有放行 9321；`systemctl status bg-deploy` 看程序在不在运行 |
| GitHub 显示 403 | 密钥不一样。重新运行 `setup.sh` 会再打印一次，填到 GitHub |
| GitHub 显示 200、`ignored` | 推的不是 `main`，不用管 |
| 推送后 GitHub 没有送到 | GitHub 不会自动重发，点「Redeliver」 |
| 停在「检查代码目录」 | 服务器上有改过没提交的文件，或者不在 `main` 分支。脚本不会覆盖它们，`last.log` 里列出了是哪些 |
| 停在「拉取代码」 | 试了三次都连不上 GitHub，过一会儿重新部署。仓库改成私有的话，要给服务器配好拉取权限 |
| 停在「安装依赖」或「构建和发布」 | 看 `last.log`。下载依赖超时就重新部署，代码有错就改好再推送 |

`server.mjs` 更新后要重启才生效：`sudo systemctl restart bg-deploy`。Node 换了安装位置，要重新运行 `setup.sh` 并照着做第 1 步。

## 停用

```bash
sudo systemctl disable --now bg-deploy
sudo rm /etc/systemd/system/bg-deploy.service
```

再到 GitHub 删掉这个 Webhook，在阿里云防火墙删掉 9321 的规则。网站和 `npm run deploy` 不受影响。

## 安全

- 9321 端口对外开放，走的是 http。请求里没有密钥，只有用密钥算出来的签名，签名不对的一律拒绝。别人就算截到一次请求再发一遍，也只会重新部署最新的 `main`。
- 能推送 `main` 的人，就能在服务器上以这个用户的身份运行代码。请只给信得过的人推送权限，并给 GitHub 账号开两步验证。
