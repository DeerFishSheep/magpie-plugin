// 时段路由：按时间自动替换 Magpie 路由组的成员顺序。
//
// 插件本体跑在 magpie 的插件宿主（bun）里：每 15 秒读一次插件选项，
// 算出此刻该用哪套顺序，和路由组当前的成员顺序不一样就调用
// `magpie group set <组> models=<顺序>` 改掉。没有规则生效就还原默认顺序。
//
// 页面（page/）拿不到路由组数据：magpie 的插件页 CSP 是 connect-src 'none'，
// 也没有读路由组的桥接口。所以这里把组列表写成 page/groups.js，
// 页面用 <script src="groups.js"> 读。

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { execFile, spawn } from "node:child_process"
import { fileURLToPath } from "node:url"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PAGE = path.join(HERE, "page")
const GROUPS_JS = path.join(PAGE, "groups.js")
// magpie 可执行文件：Mac 在 app 包里，Linux 服务器在 /usr/local/bin
const BIN_CANDIDATES = [
  process.env.MAGPIE_BIN,
  "/Applications/magpie.app/Contents/MacOS/magpie",
  "/usr/local/bin/magpie",
  "/usr/bin/magpie",
].filter(Boolean)
let binPath = null
function magpieBin() {
  if (binPath) return binPath
  for (const p of BIN_CANDIDATES) {
    try {
      fs.accessSync(p, fs.constants.X_OK)
      binPath = p
      return binPath
    } catch {}
  }
  binPath = "magpie"
  return binPath
}
const CONFIG_DIR = process.env.MAGPIE_CONFIG_DIR || path.join(os.homedir(), ".config", "magpie")
const PLUGIN_ID = "group-time-auto"
const BOOTED_AT = Date.now()
// 出问题时能直接看这个文件：模块什么时候被加载、有没有报错
const LOG_FILE = "/tmp/group-time-auto.log"
function trace(...parts) {
  try {
    fs.appendFileSync(LOG_FILE, new Date().toISOString() + " " + parts.map((p) => (typeof p === "string" ? p : JSON.stringify(p))).join(" ") + "\n")
  } catch {}
}
process.on("uncaughtException", (e) => trace("uncaught:", String(e && e.stack || e)))
process.on("unhandledRejection", (e) => trace("unhandled:", String(e && e.stack || e)))
trace("boot", process.platform, process.argv.slice(0, 3).join(" "))

// 服务器上保存选项不会像 Mac 那样自动重启插件宿主：
// 这里自己来——起一个脱离父进程的小脚本，1 秒后 off/on 本插件。
// 只重启这一个插件，magpie 网关和其他插件照常跑。
function restartSelf() {
  if (process.platform === "darwin") return
  if (globalThis.__groupTimeOrderRestarting) return
  // 刚起来就别再重启了，直接按新配置应用，避免“重启→重载→再写→再重启”的打转
  if (Date.now() - BOOTED_AT < 15000) {
    applyOnce()
    schedule()
    return
  }
  globalThis.__groupTimeOrderRestarting = true
  const bin = magpieBin()
  const q = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'"
  const cmd = "sleep 1; " + q(bin) + " plugin off " + PLUGIN_ID + " >/dev/null 2>&1; " + q(bin) + " plugin on " + PLUGIN_ID + " >/dev/null 2>&1"
  try {
    const child = spawn("/bin/sh", ["-c", cmd], { detached: true, stdio: "ignore" })
    child.unref()
    log("配置变了，重启插件", PLUGIN_ID)
  } catch (e) {
    globalThis.__groupTimeOrderRestarting = false
    log("重启插件失败:", String(e?.message || e))
  }
}
const PLUGINS_JSON = path.join(CONFIG_DIR, "plugins.json")
const PROVIDERS_JSON = path.join(CONFIG_DIR, "providers.json")
const MARK = "group-time-auto"

const log = (...xs) => console.log("[time-order]", ...xs)

function readJSON(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"))
  } catch {
    return null
  }
}

// 插件自己的选项：plugins.json 里 spec 指向本目录、或选项带着我们的标记
function myOptions() {
  const file = readJSON(PLUGINS_JSON)
  const list = Array.isArray(file?.plugins) ? file.plugins : []
  let real = HERE
  try {
    real = fs.realpathSync(HERE)
  } catch {}
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue
    let spec = String(entry.spec || "")
    if (spec.startsWith("file:")) spec = spec.slice(5)
    let same = false
    if (spec) {
      try {
        same = fs.realpathSync(spec) === real
      } catch {}
    }
    const opts = entry.options && typeof entry.options === "object" ? entry.options : null
    if (same || opts?.__id === MARK) return { entry, options: opts || {} }
  }
  return null
}

function groupsNow() {
  const file = readJSON(PROVIDERS_JSON)
  const groups = Array.isArray(file?.groups) ? file.groups : []
  return groups
    .filter((g) => g && typeof g.id === "string" && !g.hidden)
    .map((g) => ({
      id: g.id,
      name: g.name || g.id,
      routing: g.routing || "",
      members: Array.isArray(g.members) ? g.members.slice() : [],
    }))
}

// 组列表写给页面：内容变了才写
let wroteGroups = ""
function publishGroups(groups) {
  const body = JSON.stringify({ savedAt: new Date().toISOString(), groups })
  const js = "window.__MAGPIE_GROUPS__ = " + body + ";\n"
  try {
    fs.mkdirSync(PAGE, { recursive: true })
    // 内容没变就不写：插件目录里任何写入都会被 magpie 当成插件改动，
    // 触发宿主重启；每次启动都重写一次就会变成 重启→写→重启 的死循环。
    try {
      const cur = fs.readFileSync(GROUPS_JS, "utf8")
      if (cur.replace(/"savedAt":"[^"]*"/, "") === js.replace(/"savedAt":"[^"]*"/, "")) {
        wroteGroups = body
        return
      }
    } catch {}
    // 先写临时文件再改名：页面随时来读都不会读到写了一半的内容
    const tmp = GROUPS_JS + ".tmp"
    fs.writeFileSync(tmp, js)
    fs.renameSync(tmp, GROUPS_JS)
    wroteGroups = body
  } catch (e) {
    log("写 groups.js 失败:", String(e?.message || e))
  }
}

function minutesOf(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || ""))
  if (!m) return null
  const h = Number(m[1])
  const mi = Number(m[2])
  if (h > 23 || mi > 59) return null
  return h * 60 + mi
}

function activeRule(rules, now) {
  const weekend = now.getDay() === 0 || now.getDay() === 6
  const cur = now.getHours() * 60 + now.getMinutes()
  for (const r of rules) {
    if (!r || r.on === false) continue
    const days = Array.isArray(r.days) ? r.days : []
    if (weekend ? !days.includes("weekend") : !days.includes("weekday")) continue
    const s = minutesOf(r.start)
    const e = minutesOf(r.end)
    if (s === null || e === null || s === e) continue
    const inside = s < e ? cur >= s && cur < e : cur >= s || cur < e
    if (inside) return r
  }
  return null
}

// 顺序里先保留还在组里的成员，再把组里多出来的按现状补在后面
function fitOrder(order, members) {
  const have = new Set(members)
  const out = []
  for (const id of Array.isArray(order) ? order : []) {
    if (have.has(id) && !out.includes(id)) out.push(id)
  }
  for (const id of members) if (!out.includes(id)) out.push(id)
  return out
}

const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i])

// 下一次状态可能变化的时间：每条规则的起点、终点，以及跨天的零点。
// 到那一刻再查一次，中间完全不碰。
function nextBoundary(rules, now) {
  let best = null
  const consider = (d) => {
    if (d > now && (!best || d < best)) best = d
  }
  const mid = new Date(now)
  mid.setHours(24, 0, 0, 0)
  consider(mid)
  for (let i = 0; i < 8; i++) {
    const day = new Date(now)
    day.setDate(day.getDate() + i)
    day.setHours(0, 0, 0, 0)
    for (const r of rules) {
      if (!r || r.on === false) continue
      const s = minutesOf(r.start)
      const e = minutesOf(r.end)
      for (const m of [s, e]) {
        if (m === null) continue
        const d = new Date(day)
        d.setHours(Math.floor(m / 60), m % 60, 0, 0)
        consider(d)
      }
    }
  }
  return best
}

function configFor(options) {
  const groupId = String(options.groupId || "")
  if (!groupId) return null
  const by = options.byGroup && typeof options.byGroup === "object" ? options.byGroup : null
  const cfg = by ? by[groupId] : null
  if (cfg && typeof cfg === "object") {
    return {
      groupId,
      rules: Array.isArray(cfg.rules) ? cfg.rules : [],
      def: Array.isArray(cfg.defaultOrder) ? cfg.defaultOrder : [],
    }
  }
  // 旧格式：没有 byGroup 时，顶层那一条归当前组
  if (!by && Array.isArray(options.rules)) {
    return {
      groupId,
      rules: options.rules,
      def: Array.isArray(options.defaultOrder) ? options.defaultOrder : [],
    }
  }
  return null
}

let timer = null
function schedule() {
  if (timer) clearTimeout(timer)
  timer = null
  try {
    const mine = myOptions()
    const cfg = mine ? configFor(mine.options) : null
    const rules = cfg ? cfg.rules : []
    const now = new Date()
    const at = nextBoundary(rules, now) || new Date(now.getTime() + 6 * 3600 * 1000)
    const wait = Math.min(Math.max(at.getTime() - now.getTime() + 1500, 3000), 12 * 3600 * 1000)
    timer = setTimeout(() => {
      applyOnce()
      schedule()
    }, wait)
  } catch (e) {
    log("排下一次检查失败:", String(e?.message || e))
    timer = setTimeout(() => {
      applyOnce()
      schedule()
    }, 15 * 60 * 1000)
  }
}

let busy = false
function applyOnce() {
  if (busy) return
  busy = true
  try {
    const groups = groupsNow()
    publishGroups(groups)
    const mine = myOptions()
    if (!mine) return
    const { entry, options } = mine
    const off = entry.off === true || entry.enabled === false
    const cfg = off ? null : configFor(options)
    if (!cfg) return
    const { groupId, rules, def } = cfg
    const group = groups.find((g) => g.id === groupId)
    if (!group) return
    const rule = activeRule(rules, new Date())
    const want = fitOrder(rule ? rule.order : def, group.members)
    if (!want.length) return
    if (same(want, group.members)) return
    const arg = "models=" + want.join(",")
    execFile(magpieBin(), ["group", "set", groupId, arg], { timeout: 15000 }, (err, stdout, stderr) => {
      if (err) {
        log("切换失败:", groupId, String(err.message || err), String(stderr || "").trim().slice(0, 300))
      } else {
        log("切换:", groupId, "→", rule ? "规则 " + (rule.name || rule.id || "") : "默认顺序", want.join(" → "))
        // 改完立刻把新的组顺序写给页面，页面下一次静默刷新就能看到
        publishGroups(groupsNow())
      }
    })
  } finally {
    busy = false
  }
}

// 宿主重新加载同一个模块时先停掉旧的定时器，避免叠着跑
if (globalThis.__groupTimeOrderTimer) clearTimeout(globalThis.__groupTimeOrderTimer)
globalThis.__groupTimeOrderTimer = null
setTimeout(() => {
  applyOnce()
  schedule()
}, 1200)

// 配置一改就应用一次（页面保存后不用等到下一个边界）。
// fs.watch 在部分环境下（服务器、改名写入）不可靠，所以再配一个 2 秒的
// mtime 对比：只 stat 一个文件，成本可以忽略。
let lastConfigStamp = 0
function configStamp() {
  try {
    return fs.statSync(PLUGINS_JSON).mtimeMs || 0
  } catch {
    return 0
  }
}
lastConfigStamp = configStamp()

try {
  if (globalThis.__groupTimeOrderWatcher) {
    try {
      globalThis.__groupTimeOrderWatcher.close()
    } catch {}
  }
  const bounce = () => {
    clearTimeout(globalThis.__groupTimeOrderWatchTimer)
    globalThis.__groupTimeOrderWatchTimer = setTimeout(() => {
      if (process.platform === "darwin") {
        applyOnce()
        schedule()
      } else {
        restartSelf()
      }
    }, 500)
  }
  let watcher
  try {
    watcher = fs.watch(CONFIG_DIR, { persistent: false }, (_event, name) => {
      if (!name || String(name).includes("plugins.json")) bounce()
    })
  } catch {
    watcher = fs.watch(PLUGINS_JSON, { persistent: false }, bounce)
  }
  watcher.on?.("error", () => {})
  globalThis.__groupTimeOrderWatcher = watcher
} catch (e) {
  log("监听配置失败:", String(e?.message || e))
}

if (globalThis.__groupTimeOrderStampTimer) clearInterval(globalThis.__groupTimeOrderStampTimer)
globalThis.__groupTimeOrderStampTimer = setInterval(() => {
  const t = configStamp()
  if (t && t !== lastConfigStamp) {
    lastConfigStamp = t
    if (process.platform === "darwin") {
      applyOnce()
      schedule()
    } else {
      restartSelf()
    }
  }
}, 2000)

export default async function groupTimeOrder() {
  return {}
}
