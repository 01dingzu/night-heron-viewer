/* 水墨鸟谱看图 · 本地小服务（零依赖）
 * 作用：让「删除」在任何浏览器 / 任何入口都能真正删磁盘文件，
 *      不依赖 window.confirm、showDirectoryPicker 等浏览器权限。
 * 用法: node serve.cjs   然后打开 http://127.0.0.1:17878/index.html
 */
const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')

const ROOT = __dirname
const PORT = Number(process.env.PORT || 17878)
const PHOTOS = path.join(ROOT, 'photos')
const DATA = path.join(ROOT, 'data.js')
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.jpg': 'image/jpeg', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json; charset=utf-8' }

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
}
function json(res, code, obj) {
  cors(res)
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(obj))
}
function readData() {
  const txt = fs.readFileSync(DATA, 'utf8')
  const m = txt.match(/window\.VIEWER_DATA\s*=\s*([\s\S]*?);\s*$/)
  if (!m) throw new Error('data.js 格式异常')
  return JSON.parse(m[1])
}
function writeData(d) {
  fs.writeFileSync(DATA, 'window.VIEWER_DATA = ' + JSON.stringify(d, null, 2) + ';\n', 'utf8')
}

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1')
  const p = u.pathname

  if (req.method === 'OPTIONS') { cors(res); res.writeHead(204); res.end(); return }
  if (p === '/api/ping') {
    try { return json(res, 200, { ok: true, items: readData().items.length }) }
    catch (e) { return json(res, 500, { ok: false, error: String(e.message) }) }
  }
  if (p === '/api/delete' && req.method === 'POST') {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      try {
        const { ids } = JSON.parse(body || '{}')
        if (!Array.isArray(ids) || !ids.length) return json(res, 400, { ok: false, error: 'ids 为空' })
        if (!ids.every((x) => /^[a-z0-9_-]{1,40}$/i.test(x))) return json(res, 400, { ok: false, error: 'id 非法' })
        // 原子一点：先改清单，再删文件
        const d = readData()
        const before = d.items.length
        d.items = d.items.filter((it) => ids.indexOf(it.id) < 0)
        writeData(d)
        let removed = 0
        for (const id of ids) {
          const f = path.join(PHOTOS, id + '.jpg')
          try { fs.unlinkSync(f); removed++ } catch (e) { if (e.code !== 'ENOENT') throw e }
        }
        return json(res, 200, { ok: true, removed, items: d.items.length, requested: ids.length, dropped: before - d.items.length })
      } catch (e) { return json(res, 500, { ok: false, error: String(e.message) }) }
    })
    return
  }

  let file = p === '/' ? '/index.html' : p
  const f = path.resolve(ROOT, '.' + file)
  if (!f.startsWith(ROOT)) { res.writeHead(403); res.end(); return }
  fs.readFile(f, (err, buf) => {
    if (err) { res.writeHead(404); res.end('not found'); return }
    cors(res)
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' })
    res.end(buf)
  })
})

server.listen(PORT, '127.0.0.1', () => console.log('看图服务已启动: http://127.0.0.1:' + server.address().port + '/index.html'))
