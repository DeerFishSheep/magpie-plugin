// 时段路由 的设置页：选路由组、排默认顺序、加时段规则。
// 每个路由组各存各的默认顺序和规则，互不影响。
// 每条规则自己保存、保存后收起，点开才编辑。
// 路由组列表来自 groups.js（插件后台写的快照），配置存在插件选项里。

const $ = (id) => document.getElementById(id)
const MARK = "group-time-auto"
const BUILD = "v26"

let groups = []
let selected = ""
let persistedGroupId = "" // 已经写进配置的组，避免重复写
let optsReady = false // 选项真的读到了（宿主重启时可能读到空）
let savedByGroup = {} // gid → { defaultOrder, rules }（已保存的）
let drafts = new Map() // gid → { defaultOrder, rules, rules[]._open }（界面上正在编辑的）

const short = (id) => {
  const i = String(id).indexOf("/")
  return i >= 0 ? String(id).slice(i + 1) : String(id)
}

function groupsFromScript() {
  const v = window.__MAGPIE_GROUPS__
  return v && Array.isArray(v.groups) ? v.groups : []
}

function ruleJSON(r) {
  return JSON.stringify({
    id: r.id,
    name: r.name || "",
    on: r.on !== false,
    days: (r.days || []).slice().sort(),
    start: r.start || "",
    end: r.end || "",
    order: (r.order || []).slice(),
  })
}

const cleanRule = (r) => JSON.parse(ruleJSON(r))

function cleanGroup(g) {
  return {
    defaultOrder: (g.defaultOrder || []).slice(),
    rules: (g.rules || []).map(cleanRule),
  }
}

function setStatus(text, tone) {
  const el = $("status")
  el.textContent = text || ""
  el.className = "status" + (tone ? " " + tone : "")
}

function currentGroup() {
  return groups.find((g) => g.id === selected) || null
}

function ensureDraft(gid) {
  if (!gid) return
  if (drafts.has(gid)) return
  const saved = savedByGroup[gid]
  const g = groups.find((x) => x.id === gid)
  const base = saved || { defaultOrder: g ? g.members.slice() : [], rules: [] }
  drafts.set(gid, {
    defaultOrder: (base.defaultOrder || []).slice(),
    rules: (base.rules || []).map((r) => ({ ...cleanRule(r), _open: false })),
  })
}

const draft = () => drafts.get(selected) || { defaultOrder: [], rules: [] }

function savedGroup(gid) {
  return savedByGroup[gid] || null
}

function fitOrder(order, members) {
  const have = new Set(members)
  const out = []
  for (const id of order || []) if (have.has(id) && !out.includes(id)) out.push(id)
  for (const id of members) if (!out.includes(id)) out.push(id)
  return out
}

// 已保存的顺序先按「组里现在还有的成员」裁一遍，才是「未保存」的比对基准：
// 在 magpie 里删掉的模型不该让每条规则一直挂着「未保存」
function fittedSaved(gid) {
  const s = savedByGroup[gid]
  if (!s) return null
  const g = groups.find((x) => x.id === gid)
  if (!g || !g.members.length) return s
  return {
    defaultOrder: fitOrder(s.defaultOrder || [], g.members),
    rules: (s.rules || []).map((r) => ({ ...r, order: fitOrder(r.order || [], g.members) })),
  }
}

function chips(box, ids, empty) {
  box.innerHTML = ""
  if (!ids.length) {
    const s = document.createElement("span")
    s.className = "none"
    s.textContent = empty || "—"
    box.append(s)
    return
  }
  for (const id of ids) {
    const c = document.createElement("span")
    c.className = "chip"
    c.textContent = short(id)
    c.title = id
    box.append(c)
  }
}

function el(tag, cls, text) {
  const n = document.createElement(tag)
  if (cls) n.className = cls
  if (text !== undefined) n.textContent = text
  return n
}

function renderGroups() {
  const box = $("group")
  // 列表暂时读不到时保留现有按钮，别把已选好的组冲掉
  if (!groups.length && box.childElementCount) return
  box.innerHTML = ""
  if (!groups.length) {
    box.append(el("span", "none", "没读到路由组"))
    $("sub").textContent = ""
    return
  }
  for (const g of groups) {
    const b = document.createElement("button")
    b.type = "button"
    b.className = "chip gchip" + (g.id === selected ? " sel" : "")
    b.textContent = g.name && g.name !== g.id ? g.name : g.id
    b.title = g.id
    b.onclick = () => pickGroup(g.id)
    box.append(b)
  }
  const g = currentGroup()
  $("sub").textContent = g && g.routing && g.routing !== "order"
    ? "这个组现在不是「按顺序」路由，换顺序不会生效。"
    : ""
}

async function pickGroup(id) {
  if (!id || id === selected) return
  selected = id
  ensureDraft(selected)
  renderAll()
  await persistSelection(true)
  setStatus("已切到这个组")
}

function renderOrders() {
  const g = currentGroup()
  chips($("current"), g ? g.members : [], g ? "没有成员" : "先选路由组")
  const box = $("order")
  box.innerHTML = ""
  if (!g) {
    box.append(el("span", "none", "先选路由组"))
    $("orderBadge").textContent = ""
    return
  }
  const d = draft()
  d.defaultOrder = fitOrder(d.defaultOrder, g.members)
  d.defaultOrder.forEach((id, i) => {
    const row = el("div", "oline")
    const name = el("span", "oname", short(id))
    name.title = id
    const swap = (a, b) => {
      ;[d.defaultOrder[a], d.defaultOrder[b]] = [d.defaultOrder[b], d.defaultOrder[a]]
      renderOrders()
      setStatus("默认顺序有改动，点「保存默认顺序」")
    }
    const up = el("button", "mini", "↑")
    up.disabled = i === 0
    up.onclick = () => swap(i - 1, i)
    const down = el("button", "mini", "↓")
    down.disabled = i === d.defaultOrder.length - 1
    down.onclick = () => swap(i + 1, i)
    row.append(el("span", "onum", String(i + 1)), name, up, down)
    box.append(row)
  })
  const s = fittedSaved(selected)
  const dirty = s ? JSON.stringify(d.defaultOrder) !== JSON.stringify(s.defaultOrder || []) : false
  $("orderBadge").textContent = dirty ? "未保存" : ""
}

// magpie 限制页面每秒最多写一次选项：写完后冷却一下再允许操作
let lastOptionsWrite = 0
function cool(ms) {
  const wait = Math.max(0, (ms || 1100) - (Date.now() - lastOptionsWrite))
  return wait ? new Promise((r) => setTimeout(r, wait)) : Promise.resolve()
}

// 只把选项写回去；页面重载/宿主重算都靠配置变化触发
async function writeOptions(extra) {
  const body = {
    __id: MARK,
    groupId: selected,
    byGroup: Object.fromEntries(Object.entries(savedByGroup).map(([k, v]) => [k, cleanGroup(v)])),
    ...(extra || {}),
  }
  const stored = await window.magpie.options.set(body)
  lastOptionsWrite = Date.now()
  if (stored && typeof stored === "object" && stored.byGroup) {
    savedByGroup = {}
    for (const [k, v] of Object.entries(stored.byGroup)) savedByGroup[k] = cleanGroup(v)
  }
  persistedGroupId = selected
  optsReady = true
}

// 拨开关立刻生效：只改这一条规则的启用状态，不动其他还没保存的编辑
async function saveRuleSwitch(id, on) {
  const s = savedGroup(selected)
  const sr = s && s.rules.find((r) => r.id === id)
  if (!sr) return false
  sr.on = on
  await writeOptions()
  const sg = savedGroup(selected)
  const act = sg ? activeRule(sg.rules, new Date()) : null
  expectOrder(act ? act.order : sg ? sg.defaultOrder : [])
  quietSync([300, 700, 1200, 2000, 3500, 6000, 10000])
  return true
}

function sameOrderList(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

// 保存后等后台真正切换完再更新：记下期望顺序，真实数据对上就报“已切换”
let pendingExpect = null

function expectOrder(order) {
  pendingExpect = Array.isArray(order) && order.length ? { gid: selected, order: order.slice(), at: Date.now() } : null
  if (pendingExpect) {
    setTimeout(() => {
      if (pendingExpect && Date.now() - pendingExpect.at >= 15000) {
        pendingExpect = null
        setStatus("没切换成功：后台可能没在跑，看看 magpie 的插件日志", "err")
      }
    }, 15500)
  }
}

// 把当前组的编辑内容存进插件选项
async function saveCurrent(note) {
  if (!selected) return
  savedByGroup[selected] = cleanGroup(draft())
  await writeOptions()
  const d = drafts.get(selected)
  if (d) {
    const s = savedByGroup[selected]
    if (s) {
      d.defaultOrder = s.defaultOrder.slice()
      d.rules = s.rules.map((r) => {
        const prev = d.rules.find((x) => x.id === r.id)
        return { ...cleanRule(r), _open: prev ? prev._open : false }
      })
    }
  }
  setStatus(note || "已保存，到点自动生效")
  const sg = savedGroup(selected)
  const act = sg ? activeRule(sg.rules, new Date()) : null
  const want = act ? act.order : sg ? sg.defaultOrder : []
  expectOrder(want)
  const g0 = currentGroup()
  if (g0 && !sameOrderList(want, g0.members)) setStatus("已保存，正在切换…", "busy")
  quietSync([200, 400, 700, 1100, 1600, 2200, 3000, 4000, 5500, 7500])
}

// 规则右上角的小标签：有改动显示“未保存”，关掉的显示“未启用”
function ruleBadge(rule) {
  const dirty = ruleJSON(rule) !== savedRuleJSON(rule)
  if (dirty) return ["未保存", "rbadge"]
  const s = savedRuleOf(rule.id)
  if (s && s.on === false) return ["未启用", "rbadge off"]
  return ["", "rbadge"]
}

function renderRuleOrder(box, rule) {
  box.innerHTML = ""
  const g = currentGroup()
  const ids = g ? fitOrder(rule.order, g.members) : rule.order.slice()
  rule.order = ids
  ids.forEach((id, i) => {
    const row = el("div", "oline")
    const name = el("span", "oname", short(id))
    name.title = id
    const up = el("button", "mini", "↑")
    up.disabled = i === 0
    up.onclick = () => {
      const a = rule.order
      ;[a[i - 1], a[i]] = [a[i], a[i - 1]]
      renderRuleOrder(box, rule)
      markRule(rule)
    }
    const down = el("button", "mini", "↓")
    down.disabled = i === ids.length - 1
    down.onclick = () => {
      const a = rule.order
      ;[a[i + 1], a[i]] = [a[i], a[i + 1]]
      renderRuleOrder(box, rule)
      markRule(rule)
    }
    row.append(el("span", "onum", String(i + 1)), name, up, down)
    box.append(row)
  })
}

function dayText(r) {
  const d = r.days || []
  if (d.includes("weekday") && d.includes("weekend")) return "每天"
  if (d.includes("weekend")) return "周末"
  if (d.includes("weekday")) return "工作日"
  return "没选日期"
}

function minutesOf(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || ""))
  return m ? Number(m[1]) * 60 + Number(m[2]) : null
}

// 结束早于开始 = 跨到第二天
function overnight(r) {
  const s = minutesOf(r.start)
  const e = minutesOf(r.end)
  return s !== null && e !== null && e < s
}

function timeText(r) {
  return dayText(r) + " " + (r.start || "--:--") + "–" + (overnight(r) ? "次日 " : "") + (r.end || "--:--")
}

function savedRuleJSON(rule) {
  const g = fittedSaved(selected)
  const r = g && g.rules.find((x) => x.id === rule.id)
  return r ? ruleJSON(r) : null
}

function markRule(rule) {
  const card = document.querySelector('.rule[data-id="' + rule.id + '"]')
  if (!card) return
  const [text, cls] = ruleBadge(rule)
  card.classList.toggle("dirty", text === "未保存")
  const badge = card.querySelector(".rbadge")
  if (badge) {
    badge.textContent = text
    badge.className = cls
  }
}

function renderRules() {
  const box = $("rules")
  box.innerHTML = ""
  const d = draft()
  for (const rule of d.rules) {
    const dirty = ruleJSON(rule) !== savedRuleJSON(rule)
    const active = savedActive(rule.id)
    const card = el("div", "rule" + (rule._open ? " open" : "") + (dirty ? " dirty" : "") + (active ? " active" : ""))
    card.dataset.id = rule.id

    const head = el("div", "rule-head")
    const caret = el("span", "caret", rule._open ? "▾" : "▸")
    const title = el("span", "rtitle", rule.name || "未命名规则")
    const time = el("span", "rtime", timeText(rule))
    const flow = el("span", "rflow", (rule.order || []).map(short).join(" → "))
    const [badgeText, badgeCls] = ruleBadge(rule)
    const badge = el("span", badgeCls, badgeText)
    const activeBadge = el("span", "ractive", "使用中")
    activeBadge.style.display = active ? "" : "none"
    const stop = el("button", "mini rstop", "停止")
    stop.title = "手动停用这条正在启用的规则，组会回到默认顺序"
    stop.style.display = active ? "" : "none"
    stop.onclick = (e) => {
      e.stopPropagation()
      stopRule(rule.id)
    }
    const sw = el("label", "switch")
    const cb = document.createElement("input")
    cb.type = "checkbox"
    cb.checked = rule.on !== false
    cb.onchange = async () => {
      rule.on = cb.checked
      const saved = savedRuleOf(rule.id)
      if (!saved) {
        markRule(rule)
        setStatus("这条规则还没保存过，点保存后才生效")
        return
      }
      const name = saved.name || "规则"
      cb.disabled = true
      sw.classList.add("cooling")
      try {
        await saveRuleSwitch(rule.id, cb.checked)
        markRule(rule)
        refreshBadges()
        setStatus(cb.checked ? "已启用「" + name + "」" : "已关闭「" + name + "」，现在按默认顺序走")
      } finally {
        await cool(1100)
        cb.disabled = false
        sw.classList.remove("cooling")
      }
    }
    const track = el("span", "track")
    track.append(el("span", "dot"))
    sw.append(cb, track)
    sw.onclick = (e) => e.stopPropagation()
    head.append(caret, title, time, flow, badge, activeBadge, stop, sw)
    head.onclick = () => {
      rule._open = !rule._open
      card.classList.toggle("open", rule._open)
      caret.textContent = rule._open ? "▾" : "▸"
    }
    card.append(head)

    const body = el("div", "rule-body")

    const nameRow = el("div", "row")
    nameRow.append(el("span", "key", "名称"))
    const name = document.createElement("input")
    name.className = "ctl name"
    name.placeholder = "规则名（可不填）"
    name.value = rule.name || ""
    name.oninput = () => {
      rule.name = name.value
      title.textContent = rule.name || "未命名规则"
      markRule(rule)
    }
    nameRow.append(name)

    const daysRow = el("div", "row")
    daysRow.append(el("span", "key", "星期"))
    const days = el("div", "chips days")
    for (const [k, label] of [["weekday", "工作日"], ["weekend", "周末"]]) {
      const b = el("button", "day" + ((rule.days || []).includes(k) ? " on" : ""), label)
      b.onclick = () => {
        const set = new Set(rule.days || [])
        set.has(k) ? set.delete(k) : set.add(k)
        rule.days = [...set]
        b.classList.toggle("on", set.has(k))
        time.textContent = timeText(rule)
        markRule(rule)
      }
      days.append(b)
    }
    daysRow.append(days)

    const timeRow = el("div", "row")
    timeRow.append(el("span", "key", "时间"))
    const times = el("div", "times")
    const start = document.createElement("input")
    start.type = "time"
    start.className = "ctl"
    start.value = rule.start || "09:00"
    const refreshTime = () => {
      next.style.display = overnight(rule) ? "" : "none"
      time.textContent = timeText(rule)
    }
    start.onchange = () => {
      rule.start = start.value
      refreshTime()
      markRule(rule)
    }
    const end = document.createElement("input")
    end.type = "time"
    end.className = "ctl"
    end.value = rule.end || "12:00"
    end.onchange = () => {
      rule.end = end.value
      refreshTime()
      markRule(rule)
    }
    const next = el("span", "nextday", "次日")
    next.style.display = overnight(rule) ? "" : "none"
    times.append(start, el("span", "to", "到"), end, next)
    timeRow.append(times)

    const orderRow = el("div", "row top")
    orderRow.append(el("span", "key", "顺序"))
    const list = el("div", "olist")
    renderRuleOrder(list, rule)
    orderRow.append(list)

    const foot = el("div", "rule-foot")
    const del = el("button", "ghost danger", "删除")
    let armed = 0
    del.onclick = () => {
      if (!armed) {
        armed = setTimeout(() => {
          armed = 0
          del.textContent = "删除"
        }, 4000)
        del.textContent = "确认删除"
        return
      }
      clearTimeout(armed)
      const dd = draft()
      dd.rules = dd.rules.filter((r) => r !== rule)
      saveCurrent("规则已删除").then(() => renderAll())
    }
    const save = el("button", "primary", "保存")
    save.onclick = async () => {
      const g = currentGroup()
      const dd = draft()
      if (g && !dd.defaultOrder.length) dd.defaultOrder = g.members.slice()
      rule._open = false
      await saveCurrent("规则已保存")
      renderAll()
    }
    foot.append(del, save)
    body.append(nameRow, daysRow, timeRow, orderRow, foot)
    card.append(body)

    box.append(card)
  }
  $("empty").style.display = d.rules.length ? "none" : ""
}

function activeRule(rules, now) {
  const weekend = now.getDay() === 0 || now.getDay() === 6
  const cur = now.getHours() * 60 + now.getMinutes()
  for (const r of rules) {
    if (r.on === false) continue
    const days = r.days || []
    if (weekend ? !days.includes("weekend") : !days.includes("weekday")) continue
    const s = minutesOf(r.start)
    const e = minutesOf(r.end)
    if (s === null || e === null || s === e) continue
    if (s < e ? cur >= s && cur < e : cur >= s || cur < e) return r
  }
  return null
}

function savedRuleOf(id) {
  const s = savedGroup(selected)
  return (s && s.rules.find((x) => x.id === id)) || null
}

// 以「已保存」的规则为准：正在时间窗内、且是启用状态
function savedActive(id) {
  const r = savedRuleOf(id)
  return !!(r && r.on !== false && activeRule([r], new Date()))
}

// 手动停止一条正在启用的规则：关掉它并立刻让默认顺序生效
async function stopRule(id) {
  const sr = savedRuleOf(id)
  if (!sr) return
  sr.on = false
  const d = draft().rules.find((x) => x.id === id)
  if (d) d.on = false
  // 必须真的写进配置：只改页面状态的话，刷新后按时间段又会自动启用
  await writeOptions()
  const sg = savedGroup(selected)
  expectOrder(sg ? sg.defaultOrder : [])
  renderAll()
  refreshBadges()
  setStatus("已停止这条规则，按默认顺序走", "ok")
  quietSync([300, 900, 1800, 3500])
}

// 时间走过边界时，不用重画整页，只更新“使用中”标记
function refreshBadges() {
  for (const card of document.querySelectorAll(".rule")) {
    const on = savedActive(card.dataset.id)
    card.classList.toggle("active", on)
    const b = card.querySelector(".ractive")
    if (b) b.style.display = on ? "" : "none"
    const s = card.querySelector(".rstop")
    if (s) s.style.display = on ? "" : "none"
  }
}

setInterval(() => {
  if (!document.hidden) refreshBadges()
}, 30000)

function refreshNow() {
  const g = currentGroup()
  if (!g) return setStatus("")
  const s = savedGroup(selected)
  const r = s ? activeRule(s.rules, new Date()) : null
  setStatus("现在按：" + (r ? r.name || "规则" : "默认顺序"))
}

// 组列表读不到时（后台还没写好），就按已保存的组凑一个，别让下拉空着
function groupsFallback() {
  const keys = Object.keys(savedByGroup)
  if (!keys.length) return []
  return keys.map((id) => {
    const s = savedByGroup[id]
    return { id, name: id, routing: "order", members: (s && s.defaultOrder) || [] }
  })
}

function renderAll() {
  renderGroups()
  renderOrders()
  renderRules()
  refreshNow()
}

async function load() {
  groups = groupsFromScript()
  // 宿主重启时 options.get 可能暂时失败：等它一下，别让页面停在半空
  let opts = null
  for (let i = 0; i < 6 && !opts; i++) {
    try {
      opts = await window.magpie.options.get()
    } catch {
      await new Promise((r) => setTimeout(r, 500))
    }
  }
  opts = opts || {}
  optsReady = !!(opts && Object.keys(opts).length)
  persistedGroupId = typeof opts.groupId === "string" ? opts.groupId : ""
  savedByGroup = {}
  if (opts.byGroup && typeof opts.byGroup === "object") {
    for (const [k, v] of Object.entries(opts.byGroup)) savedByGroup[k] = cleanGroup(v)
  } else if (opts.groupId && Array.isArray(opts.rules)) {
    // 旧格式：只有一份规则，归到当时选的那个组
    savedByGroup[opts.groupId] = cleanGroup(opts)
  }
  selected = typeof opts.groupId === "string" ? opts.groupId : ""
  drafts = new Map()
  // 后台还没写出组列表时，用已保存的组凑一个，页面不至于空着
  if (!groups.length) groups = groupsFallback()
  // 页面重载时可能读到还没写完的旧选项：只剩一个组时按它来
  if (!selected && Object.keys(savedByGroup).length === 1) selected = Object.keys(savedByGroup)[0]
  if (selected && groups.some((g) => g.id === selected)) ensureDraft(selected)
  ensureSelected()
  ensureDraft(selected)
  renderAll()
  // 保存后页面会整体重载，这时后台还没写好组列表：连续重试，直到读到为止
  if (!groups.length) {
    groupRetries = 8
    setTimeout(() => loadGroups(), 600)
  }
}

// 选中的组不在了：退回列表里的第一个，绝不让下拉停在空选项
function ensureSelected() {
  if (!groups.length) return false
  if (selected && groups.some((g) => g.id === selected)) return false
  selected = groups[0].id
  ensureDraft(selected)
  return true
}

// 选哪个组要记住；只写选择，不带各组的规则草稿
// 只在选择真的变了才写：否则页面每次加载都会写一次，服务器那边
// 会因此重启插件、重载页面，来回循环，下拉就在“已选”和空之间跳。
async function persistSelection(force) {
  if (!selected) return
  if (!force && (!optsReady || selected === persistedGroupId)) return
  const body = {
    __id: MARK,
    groupId: selected,
    byGroup: Object.fromEntries(Object.entries(savedByGroup).map(([k, v]) => [k, cleanGroup(v)])),
  }
  await window.magpie.options.set(body)
  lastOptionsWrite = Date.now()
  persistedGroupId = selected
  optsReady = true
}

// 切组由 renderGroups 里的按钮负责（pickGroup），这里不用再监听下拉

$("recapture").onclick = () => {
  const g = currentGroup()
  if (!g) return
  draft().defaultOrder = g.members.slice()
  renderOrders()
  setStatus("已改成当前顺序，点「保存默认顺序」")
}

$("saveGroup").onclick = async () => {
  const g = currentGroup()
  const d = draft()
  if (g && !d.defaultOrder.length) d.defaultOrder = g.members.slice()
  const s = savedGroup(selected)
  const act = s ? activeRule(s.rules, new Date()) : null
  const note = act ? "已保存；现在「" + (act.name || "规则") + "」使用中，等它结束再按默认顺序" : "已保存，到点自动生效"
  const btn = $("saveGroup")
  btn.disabled = true
  try {
    await saveCurrent(note)
    renderAll()
    setStatus(pendingExpect ? "已保存，正在切换…" : note, pendingExpect ? "busy" : "ok")
    await cool(1100)
  } finally {
    btn.disabled = false
  }
}

$("add").onclick = () => {
  const g = currentGroup()
  const d = draft()
  d.rules.push({
    id: Math.random().toString(36).slice(2, 9),
    name: "",
    on: true,
    days: ["weekday"],
    start: "09:00",
    end: "12:00",
    order: g ? g.members.slice() : d.defaultOrder.slice(),
    _open: true,
  })
  renderRules()
}

let groupRetries = 0

function loadGroups(note, quiet) {
  const old = document.querySelector("script[data-groups]")
  if (old) old.remove()
  const before = $("status").textContent
  const s = document.createElement("script")
  s.src = "groups.js?v=" + Date.now()
  s.dataset.groups = "1"
  s.onload = () => {
    const prevMembers = pendingExpect ? ((groups.find((g) => g.id === pendingExpect.gid) || {}).members || []).slice() : []
    const fresh = groupsFromScript()
    // 读到的列表是空的就保留现有的，别把页面冲空
    if (fresh.length) groups = fresh
    else if (!groups.length) groups = groupsFallback()
    let matchedExpect = false
    if (pendingExpect) {
      const g0 = groups.find((x) => x.id === pendingExpect.gid)
      // 成员真的变了就算切换完成（规则生效时期望顺序不一定等于默认顺序）
      if (g0 && !sameOrderList(prevMembers, g0.members)) {
        pendingExpect = null
        matchedExpect = true
      }
    }
    for (const [gid, d] of drafts) {
      const g = groups.find((x) => x.id === gid)
      if (g) {
        d.defaultOrder = fitOrder(d.defaultOrder, g.members)
        for (const r of d.rules) r.order = fitOrder(r.order, g.members)
      }
    }
    const picked = ensureSelected()
    renderAll()
    if (matchedExpect) setStatus("已切换", "ok")
    else if (quiet) $("status").textContent = before
    if (picked) persistSelection().catch(() => {})
    if (groups.length) {
      groupRetries = 0
      if (!quiet) setStatus(note || "列表已刷新")
    } else if (groupRetries > 0) {
      groupRetries--
      setTimeout(() => loadGroups(note, quiet), 900)
    } else if (!quiet) {
      setStatus("还是没读到路由组，稍后再点一次")
    }
  }
  s.onerror = () => {
    if (groupRetries > 0) {
      groupRetries--
      setTimeout(() => loadGroups(note, quiet), 900)
    }
  }
  document.head.append(s)
}

// 保存后隔几个点自动重读组列表，让“当前顺序”自己更新
// 正在输入时不打断（不重画正在编辑的规则）
function quietSync(delays) {
  for (const d of delays) {
    setTimeout(() => {
      const a = document.activeElement
      if (a && a.closest && a.closest(".rule-body")) return
      loadGroups("", true)
    }, d)
  }
}

// 页面开着时偶尔对一下盘，别人在别处改组也能看到
setInterval(() => {
  if (document.hidden) return
  const a = document.activeElement
  if (a && a.closest && a.closest(".rule-body")) return
  loadGroups("", true)
}, 4000)

// 从别的标签页切回来时也对一次
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) loadGroups("", true)
})

// 点刷新 = 让后台去读一次路由组现在真实的成员顺序。
// 页面自己读不到路由组，唯一能把后台叫醒的通道是写一次插件选项；
// 后台起来后重读 providers.json、重写 groups.js，这里再连读几次把它接住。
$("refresh").onclick = async () => {
  const btn = $("refresh")
  btn.disabled = true
  setStatus("正在读取当前顺序…", "busy")
  try {
    if (optsReady && selected) {
      await cool(1100)
      await writeOptions({ refreshAt: Date.now() })
    }
  } catch {
    // 写不进去也照旧读一次，至少把现有的快照刷出来
  }
  groupRetries = 0
  const stamps = [800, 1600, 2800, 4200]
  stamps.forEach((ms, i) => {
    setTimeout(() => {
      loadGroups("列表已刷新")
      if (i === stamps.length - 1) btn.disabled = false
    }, ms)
  })
}

$("build").textContent = BUILD
window.magpie.ready.then(load)
