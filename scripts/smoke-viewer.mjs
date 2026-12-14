/** 水墨鸟谱看图程序：零依赖 CDP 真实交互冒烟。node scripts/smoke-viewer.mjs
 * 全程在临时副本上跑，不碰真实 photos/ 与 data.js。
 * 重点：删除按钮走本地服务 API（不需要浏览器授权 / 原生 confirm），跨入口不复活；
 *      以及 api=off 时降级到文件夹授权仍能删。
 */
import { setTimeout as sleep } from 'node:timers/promises'
import { writeFileSync, mkdtempSync, rmSync, existsSync, readFileSync, readdirSync, mkdirSync, copyFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve, extname } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
const REPORT = join(ROOT, 'scripts', 'smoke-report.txt')
const CHROME = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].find((p) => existsSync(p))
const DATA_TEXT = readFileSync(join(ROOT, 'data.js'), 'utf8')

const lines = []
let pass = 0, fail = 0
const check = (name, ok, extra = '') => {
  if (ok) { pass++; lines.push(`PASS  ${name}${extra ? '  [' + extra + ']' : ''}`) }
  else { fail++; lines.push(`FAIL  ${name}${extra ? '  [' + extra + ']' : ''}`) }
}
const section = (t) => lines.push('', `=== ${t} ===`)
process.on('uncaughtException', (e) => { lines.push('CRASH ' + e.stack); writeFileSync(REPORT, lines.join('\n'), 'utf8'); process.exit(1) })
process.on('unhandledRejection', (e) => { lines.push('CRASH ' + e); writeFileSync(REPORT, lines.join('\n'), 'utf8'); process.exit(1) })
const watchdog = setTimeout(() => { lines.push('CRASH watchdog timeout'); writeFileSync(REPORT, lines.join('\n'), 'utf8'); process.exit(1) }, 120000)

// ---- 临时副本（隔离真实资源） ----
const TMP = mkdtempSync(join(tmpdir(), 'smoke-viewer-'))
mkdirSync(join(TMP, 'photos'))
for (const f of ['index.html', 'data.js', 'serve.cjs']) copyFileSync(join(ROOT, f), join(TMP, f))
for (const f of readdirSync(join(ROOT, 'photos'))) copyFileSync(join(ROOT, 'photos', f), join(TMP, 'photos', f))
const diskFiles = () => readdirSync(join(TMP, 'photos')).filter((f) => f.endsWith('.jpg')).length
const diskItems = () => JSON.parse(readFileSync(join(TMP, 'data.js'), 'utf8').match(/window\.VIEWER_DATA\s*=\s*([\s\S]*?);\s*$/)[1]).items.length

// ---- 临时看图服务（随机端口） ----
const srvProc = spawn(process.execPath, [join(TMP, 'serve.cjs')], { env: { ...process.env, PORT: '0' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
let SRV = 0, srvOut = ''
srvProc.stdout.on('data', (b) => { srvOut += b.toString(); const m = srvOut.match(/127\.0\.0\.1:(\d+)/); if (m) SRV = Number(m[1]) })
for (let i = 0; i < 60 && !SRV; i++) await sleep(100)
if (!SRV) throw new Error('临时看图服务未启动: ' + srvOut)

// ---- 静态服务：模拟右侧预览面板（无 API 的另一 origin） ----
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.jpg': 'image/jpeg' }
const mkStatic = () => createServer((req, res) => {
  try {
    const p = req.url.split('?')[0] === '/' ? '/index.html' : req.url.split('?')[0]
    const f = resolve(TMP, '.' + p)
    if (!f.startsWith(TMP)) { res.writeHead(403); res.end(); return }
    res.writeHead(200, { 'Content-Type': MIME[extname(f)] || 'application/octet-stream' })
    res.end(readFileSync(f))
  } catch (e) { res.writeHead(404); res.end('not found') }
})
const st1 = mkStatic(), st2 = mkStatic()
await new Promise((r) => st1.listen(0, '127.0.0.1', r))
await new Promise((r) => st2.listen(0, '127.0.0.1', r))
const P1 = st1.address().port, P2 = st2.address().port

// ---- Edge + CDP ----
const dir = mkdtempSync(join(tmpdir(), 'smoke-viewer-chrome-'))
const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run',
  `--user-data-dir=${dir}`, '--remote-debugging-port=0', 'about:blank'],
  { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true })
function cleanup() {
  try { chrome.kill() } catch (_) {}
  try { srvProc.kill() } catch (_) {}
  try { st1.close() } catch (_) {}
  try { st2.close() } catch (_) {}
  try { rmSync(dir, { recursive: true, force: true }) } catch (_) {}
  try { rmSync(TMP, { recursive: true, force: true }) } catch (_) {}
}
process.on('exit', cleanup)
let cdp = 0
for (let i = 0; i < 100; i++) { const f = join(dir, 'DevToolsActivePort'); if (existsSync(f)) { cdp = Number(readFileSync(f, 'utf8').split('\n')[0]); break } await sleep(100) }
let page = null
for (let i = 0; i < 40 && !page; i++) { try { const t = await (await fetch(`http://127.0.0.1:${cdp}/json/list`)).json(); page = t.find((x) => x.type === 'page') } catch (_) {} if (!page) await sleep(150) }
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r) => { ws.addEventListener('open', r) })
let msgId = 0
const pending = new Map()
let events = []
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data)
  if (m.id != null) {
    const p = pending.get(m.id)
    if (p) { pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result) }
  } else events.push(m)
})
const send = (method, params = {}) => new Promise((res, rej) => {
  const id = ++msgId; pending.set(id, { resolve: res, reject: rej }); ws.send(JSON.stringify({ id, method, params }))
})
await send('Runtime.enable'); await send('Page.enable'); await send('Log.enable')
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
  return r.result.value
}
const errs = () => events.filter((e) => (e.method === 'Runtime.exceptionThrown' || (e.method === 'Log.entryAdded' && e.params.entry.level === 'error')) && !/net::ERR_|Failed to load resource/.test(JSON.stringify(e)))
  .map((e) => e.method === 'Runtime.exceptionThrown' ? (e.params.exceptionDetails.exception?.description || e.params.exceptionDetails.text) : e.params.entry.text)
const click = (sel) => evaluate(`(() => { const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return 'NOT_FOUND'; e.click(); return 'OK'; })()`)
const nCards = () => evaluate("document.querySelectorAll('.card').length")
const nav = async (url) => { events = []; await send('Page.navigate', { url }); await sleep(1100) }

// ---- A 首页（走本地服务，同源 API） ----
// 数量全部基于临时副本清单动态计算，方便以后继续加图
const N0 = diskItems()
const G0 = JSON.parse(readFileSync(join(TMP, 'data.js'), 'utf8').match(/window\.VIEWER_DATA\s*=\s*([\s\S]*?);\s*$/)[1]).groups.length
section('A · 首页渲染与本地服务连接')
await nav(`http://127.0.0.1:${SRV}/index.html`)
check(N0 + ' 张卡片渲染', (await nCards()) === N0, 'cards=' + await nCards())
check('统计显示 ' + N0 + ' 张', (await evaluate("document.getElementById('count').textContent")) === '当前 ' + N0 + ' 张')
check('清单条目 ' + N0, (await evaluate('window.__viewer.items().length')) === N0)
check('已连接本地看图服务', (await evaluate("document.getElementById('note').innerText")).includes('已连接本地看图服务'))
check('api 探测成功', (await evaluate('window.__viewer.api()')) !== null)
check('分组 chips 共 ' + (G0 + 1) + ' 个', (await evaluate("document.querySelectorAll('#chips .chip').length")) === G0 + 1)
check('提供「复制画库路径」', (await evaluate("!!document.getElementById('copypath')")) === true)
check('首页无运行时报错', (await errs()).length === 0, (await errs()).join('|'))
const nBirds = await evaluate("window.__viewer.items().filter(x=>x.g==='birds24').length")
const nForest = await evaluate("window.__viewer.items().filter(x=>x.g==='forest24').length")
await click('#chips .chip[data-k="birds24"]'); await sleep(150)
check('鸟谱分组 ' + nBirds + ' 张', (await nCards()) === nBirds)
await click('#chips .chip[data-k="forest24"]'); await sleep(150)
check('林鸟分组 ' + nForest + ' 张', (await nCards()) === nForest)
check('林鸟首张是绶带鸟', (await evaluate("document.querySelector('.card .t').textContent")) === '绶带鸟')
await click('#chips .chip[data-k="all"]'); await sleep(150)
await evaluate(`(()=>{const q=document.getElementById('q');q.value='鸳鸯';q.dispatchEvent(new Event('input',{bubbles:true}));})()`); await sleep(150)
check('搜索「鸳鸯」命中 1 张', (await nCards()) === 1)
await evaluate(`(()=>{const q=document.getElementById('q');q.value='';q.dispatchEvent(new Event('input',{bubbles:true}));})()`); await sleep(150)
check('清空搜索恢复 ' + N0 + ' 张', (await nCards()) === N0)

// ---- B 删除按钮（API 路径，不用原生 confirm / 文件夹授权） ----
section('B · 删除按钮走本地服务，真删磁盘文件')
check('服务 ping 正常', (await evaluate(`(async()=>{const r=await fetch('/api/ping');return (await r.json()).ok})()`)) === true)
await click('.card'); await sleep(200)
check('点卡片打开灯箱', await evaluate("!document.getElementById('lb').classList.contains('hidden')"))
await click('#lbdel'); await sleep(250)
check('弹出页面内确认层（非原生 confirm）', await evaluate("!document.getElementById('ask').classList.contains('hidden')"))
check('确认文案写明真删', (await evaluate("document.getElementById('ask-msg').textContent")).includes('真正删除文件'))
await click('#ask-yes'); await sleep(600)
check('确认层已关闭', await evaluate("document.getElementById('ask').classList.contains('hidden')"))
check('卡片变 ' + (N0 - 1) + ' 张', (await nCards()) === N0 - 1, 'cards=' + await nCards())
check('磁盘 photos 剩 ' + (N0 - 1) + ' 个文件', diskFiles() === N0 - 1, 'files=' + diskFiles())
check('磁盘 data.js 剩 ' + (N0 - 1) + ' 条', diskItems() === N0 - 1, 'items=' + diskItems())
check('toast 提示已真删', (await evaluate("document.getElementById('toast').textContent")).includes('已真删'))
check('删除后无运行时报错', (await errs()).length === 0, (await errs()).join('|'))

// 批量删除 3 张
await click('#bulk-toggle'); await sleep(150)
check('进入多选模式', await evaluate("document.getElementById('bulkbar').classList.contains('on')"))
const idsB = JSON.parse(await evaluate(`JSON.stringify(Array.from(document.querySelectorAll('.card')).slice(0,3).map(c=>c.getAttribute('data-id')))`))
await evaluate(`(()=>{${JSON.stringify(idsB)}.forEach(id=>{const c=document.querySelector('.card[data-id="'+id+'"]');if(c)c.click();});})()`); await sleep(150)
check('已选 3 张', (await evaluate("document.getElementById('bulk-count').textContent")) === '已选 3 张')
await click('#bulk-go'); await sleep(220)
check('批量删除也弹页面内确认层', await evaluate("!document.getElementById('ask').classList.contains('hidden')"))
await click('#ask-yes'); await sleep(600)
check('批量删除后卡片 ' + (N0 - 4) + ' 张', (await nCards()) === N0 - 4, 'cards=' + await nCards())
check('磁盘 photos 剩 ' + (N0 - 4) + ' 个文件', diskFiles() === N0 - 4, 'files=' + diskFiles())
check('磁盘 data.js 剩 ' + (N0 - 4) + ' 条', diskItems() === N0 - 4, 'items=' + diskItems())
check('退出多选', !(await evaluate("document.getElementById('bulkbar').classList.contains('on')")))

// ---- C 跨入口 / 刷新不复活 ----
section('C · 右侧预览面板（跨源）与刷新都不复活')
await nav(`http://127.0.0.1:${P1}/index.html?api=http://127.0.0.1:${SRV}`)
check('跨源入口连上服务', (await evaluate("document.getElementById('note').innerText")).includes('已连接本地看图服务'))
check('跨源入口卡片 ' + (N0 - 4) + ' 张', (await nCards()) === N0 - 4, 'cards=' + await nCards())
check('跨源入口清单 ' + (N0 - 4) + ' 条', (await evaluate('window.__viewer.items().length')) === N0 - 4)
const nBirdsC = await evaluate("window.__viewer.items().filter(x=>x.g==='birds24').length")
check('跨源入口鸟谱分组 ' + nBirdsC + ' 张', (await evaluate(`(()=>{document.querySelector('#chips .chip[data-k="birds24"]').click();return document.querySelectorAll('.card').length})()`)) === nBirdsC)
await click('#chips .chip[data-k="all"]')
// 跨源入口里也能删
await click('.card'); await sleep(150)
await click('#lbdel'); await sleep(200)
await click('#ask-yes'); await sleep(600)
check('跨源入口删除生效', (await nCards()) === N0 - 5, 'cards=' + await nCards())
check('跨源删除同步到磁盘', diskFiles() === N0 - 5 && diskItems() === N0 - 5)
await nav(`http://127.0.0.1:${P2}/index.html?api=http://127.0.0.1:${SRV}`)
check('再换端口仍是 ' + (N0 - 5) + ' 张', (await nCards()) === N0 - 5)
await nav(`http://127.0.0.1:${SRV}/index.html`)
check('回到服务入口仍是 ' + (N0 - 5) + ' 张', (await nCards()) === N0 - 5)
check('刷新后无运行时报错', (await errs()).length === 0, (await errs()).join('|'))

// ---- D api=off 时降级到文件夹授权仍能删 ----
section('D · 无服务时降级：文件夹授权路径仍可用')
await nav(`http://127.0.0.1:${P1}/index.html?api=off`)
check('api=off 时提示未连接服务', (await evaluate("document.getElementById('note').innerText")).includes('未连接本地服务'))
await evaluate(`(() => {
  window.__MOCK_FS__ = {
    data: ${JSON.stringify(DATA_TEXT)},
    files: Object.fromEntries(window.VIEWER_DATA.items.map(x => [x.id + '.jpg', true]))
  };
  const mkFile = () => ({
    getFile: async () => new Blob([window.__MOCK_FS__.data], {type:'text/javascript'}),
    createWritable: async () => ({ write: async (t) => { window.__MOCK_FS__.data = t; }, close: async () => {} })
  });
  const photos = {
    values: () => Object.keys(window.__MOCK_FS__.files).map(name => ({kind:'file', name})),
    removeEntry: async (name) => { if(!(name in window.__MOCK_FS__.files)) throw new Error('NotFound'); delete window.__MOCK_FS__.files[name]; }
  };
  window.showDirectoryPicker = async () => ({
    queryPermission: async () => 'granted', requestPermission: async () => 'granted',
    getFileHandle: async (n) => { if(n !== 'data.js') throw new Error('NotFound'); return mkFile(); },
    getDirectoryHandle: async (n) => { if(n !== 'photos') throw new Error('NotFound'); return photos; }
  });
  return 'injected';
})()`)
await click('#bulk-toggle'); await sleep(120)
const beforeD = await nCards()
const idsD = JSON.parse(await evaluate(`JSON.stringify(Array.from(document.querySelectorAll('.card')).slice(0,2).map(c=>c.getAttribute('data-id')))`))
await evaluate(`(()=>{${JSON.stringify(idsD)}.forEach(id=>{const c=document.querySelector('.card[data-id="'+id+'"]');if(c)c.click();});})()`); await sleep(120)
await click('#bulk-go'); await sleep(200)
await click('#ask-yes'); await sleep(500)
check('降级路径也能批量删 2 张', (await nCards()) === beforeD - 2, 'cards=' + await nCards() + ' before=' + beforeD)
const mockN = await evaluate('JSON.parse(window.__MOCK_FS__.data.match(/window\\.VIEWER_DATA\\s*=\\s*([\\s\\S]*?);\\s*$/)[1]).items.length')
check('降级路径写回 mock 清单同步', mockN === beforeD - 2, 'n=' + mockN + ' expect=' + (beforeD - 2))
check('降级路径无运行时报错', (await errs()).length === 0, (await errs()).join('|'))

lines.push('', `RESULT: ${pass} pass / ${fail} fail`)
writeFileSync(REPORT, lines.join('\n'), 'utf8')
clearTimeout(watchdog)
console.log(lines.join('\n'))
ws.close()
process.exit(fail ? 1 : 0)
