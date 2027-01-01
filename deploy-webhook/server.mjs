// 接收 GitHub 的 push 通知：签名正确、推的是 main，就运行 deploy.sh。由 systemd 启动，只用 Node 自带的模块。
import { spawn } from 'node:child_process'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'

const PORT = 9321
const PATH = '/hooks/bg-deploy'
const REF = 'refs/heads/main'
const MAX_BODY = 2 * 1024 * 1024
const SCRIPT = fileURLToPath(new URL('./deploy.sh', import.meta.url))
const SECRET = readFileSync(`${homedir()}/.config/bg-deploy/secret`, 'utf8').trim()
if (SECRET.length < 32) throw new Error('密钥太短，重新运行 setup.sh')

const log = text => console.log(`${new Date().toISOString()} ${text}`)

/** 部署时又收到推送，只记一次，结束后再部署一遍：脚本总是取最新的 main，不用排很多次 */
let running = false, again = false
function deploy() {
  if (running) { again = true; return }
  running = true
  const done = result => {
    log(`部署结束：${result}`)
    running = false
    if (again) { again = false; deploy() }
  }
  const child = spawn('bash', [SCRIPT], { stdio: 'inherit' })
  child.once('error', e => done(e.message))
  child.once('exit', code => done(code === 0 ? '成功' : `失败（${code}）`))
}

/** GitHub 用密钥给整个请求体算的签名 */
function signed(body, header) {
  const want = Buffer.from(`sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`)
  const got = Buffer.from(String(header ?? ''))
  return got.length === want.length && timingSafeEqual(got, want)
}

function answer(req, body) {
  if (!signed(body, req.headers['x-hub-signature-256'])) return [403, 'bad signature']
  if (req.headers['x-github-event'] === 'ping') return [200, 'pong']
  let ref
  try { ref = JSON.parse(body).ref } catch { return [400, 'not json'] }
  if (req.headers['x-github-event'] !== 'push' || ref !== REF) return [200, 'ignored']
  deploy()
  return [202, 'deploying']
}

const server = createServer((req, res) => {
  const reply = (status, text) => {
    log(`${req.method} ${status} ${text}`)
    res.writeHead(status, { 'content-type': 'text/plain', connection: 'close' }).end(text)
  }
  if (req.method !== 'POST' || req.url !== PATH) return reply(404, 'not found')
  const chunks = []
  let size = 0
  req.on('data', chunk => {
    size += chunk.length
    if (size <= MAX_BODY) chunks.push(chunk)
    else if (!res.headersSent) { reply(413, 'too large'); req.destroy() }
  })
  req.on('end', () => { if (!res.headersSent) reply(...answer(req, Buffer.concat(chunks))) })
  req.on('error', () => {})
})
server.requestTimeout = 20_000
server.headersTimeout = 10_000
server.maxConnections = 20
server.listen(PORT, () => log(`在端口 ${PORT} 等 GitHub 的通知`))
