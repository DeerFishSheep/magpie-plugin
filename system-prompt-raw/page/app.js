// Settings page for middleware-system-prompt-raw.
//
// Storage lives in the plugin's own options (plugins.json):
//   {
//     "position": "append",
//     "agents": ["claude"],
//     "presets": [
//       { "name": "A", "text": "…", "enabled": true },
//       { "name": "B", "text": "…", "enabled": true, "match": ["claude"] }
//     ]
//   }
//
// A preset with "match" only applies to models whose name contains one of its
// keywords; a preset without it applies to every model no other preset claims.
// A preset with enabled === false is ignored entirely.
//
// The textarea is only a buffer: magpie.options.set() serialises it, so the
// user never writes JSON or escapes a newline.

const $ = (id) => document.getElementById(id)
const ta = $("prompt")
const nameEl = $("name")
const enabledEl = $("enabled")
const enabledLabel = $("enabledLabel")
const matchEl = $("match")
const matchHint = $("matchHint")
const attachPick = $("attachPick")
const attachAdd = $("attachAdd")
const attachList = $("attachList")
const attachSeg = $("attachSeg")
const attachHint = $("attachHint")
const posEl = $("position")
const segEl = $("seg")
const posHint = $("posHint")
const agents = $("agents")
const agentsHint = $("agentsHint")
const statusEl = $("status")
const countEl = $("count")
const dirtyEl = $("dirty")
const railEl = $("rail")
const skipList = $("skipList")
const skipManual = $("skipManual")
const skipHint = $("skipHint")
const skipAgentList = $("skipAgentList")
const skipAgentManual = $("skipAgentManual")
const skipAgentHint = $("skipAgentHint")
const delEl = $("del")

const HINTS = {
  append: "",
  prepend: "每轮重读整段，缓存失效",
}

let opts = {} // full options object, source of truth
let selected = null // preset name loaded in the editor, null = unsaved new one
let dirty = false
let attachNames = [] // other presets carried by the one being edited, in order
let attachPos = "after" // where they sit relative to this preset's own text
let providerSlugs = [] // providers magpie knows about, read once at boot
let providerCount = -1 // how many the bridge returned, -1 = not asked yet
let skipPicked = new Set() // providers this preset must stay away from
let skipAgents = new Set()
const historicalAgents = new Map()
let agentHistoryNote = "正在读取 Magpie 请求历史…"

const countLines = (s) => (s ? s.split(/\r\n|\r|\n/).length : 0)
const presets = () => (Array.isArray(opts.presets) ? opts.presets : [])
const splitList = (v) => v.split(/[,，]/).map((s) => s.trim()).filter(Boolean)

function paintSeg(value) {
  const v = value === "prepend" ? "prepend" : "append"
  posEl.value = v
  for (const b of segEl.querySelectorAll("button")) b.classList.toggle("on", b.dataset.v === v)
  posHint.textContent = HINTS[v]
}

function refreshMeta() {
  countEl.textContent = `${ta.value.length} 字 · ${countLines(ta.value)} 行`
  dirtyEl.textContent = dirty ? "未保存" : ""
}

function refreshSwitch() {
  const on = enabledEl.checked
  enabledLabel.textContent = on ? "已启用" : "已停用"
  enabledLabel.classList.toggle("off", !on)
}

function refreshMatchHint() {
  const n = splitList(matchEl.value).length
  matchHint.textContent = n ? `只对名字含这 ${n} 个关键词的模型生效` : ""
}

function refreshAgentsHint() {
  const n = splitList(agents.value).length
  agentsHint.textContent = n ? `只对名字含这几项的 agent 生效，其它通用规则给它让开` : ""
}

// What the form holds right now, in the same shape `save` would write. Comparing
// this against the last saved snapshot means reverting your own edit clears the
// "未保存" badge on its own — no need to hunt for what you touched.
function editorSnapshot() {
  const manual = splitList(skipManual.value)
  const skip = [...skipPicked, ...manual].sort()
  return JSON.stringify({
    name: nameEl.value.trim(),
    text: ta.value,
    enabled: enabledEl.checked,
    match: splitList(matchEl.value),
    skip,
    skipAgents: [...new Set([...skipAgents, ...splitList(skipAgentManual.value)])].sort(),
    attach: attachNames.length ? { names: attachNames.slice(), position: attachPos } : null,
    position: posEl.value === "prepend" ? "prepend" : "append",
    agents: splitList(agents.value),
  })
}

let savedSnapshot = null

function markDirty() {
  if (savedSnapshot === null) savedSnapshot = editorSnapshot()
  const changed = editorSnapshot() !== savedSnapshot
  dirty = changed
  dirtyEl.textContent = changed ? "未保存" : ""
  refreshMeta()
}

// Where the carried rules sit: before or after this preset's own text.
function paintAttachSeg(value) {
  attachPos = value === "before" ? "before" : "after"
  for (const b of attachSeg.querySelectorAll("button")) b.classList.toggle("on", b.dataset.v === attachPos)
}

function refreshAttachHint() {
  const me = nameEl.value.trim() || "这套"
  if (!attachNames.length) {
    attachHint.textContent = ""
    return
  }
  const seq = attachPos === "before" ? [...attachNames, me] : [me, ...attachNames]
  attachHint.textContent = "注入顺序：" + seq.join(" → ")
}

function attachCtl(text, title, onClick) {
  const b = document.createElement("button")
  b.type = "button"
  b.className = "attach-ctl"
  b.textContent = text
  b.title = title
  b.addEventListener("click", onClick)
  return b
}

function renderAttach() {
  const self = nameEl.value.trim()
  const usable = presets().filter(
    (p) => p.enabled !== false && p.name !== self && !attachNames.includes(p.name),
  )

  attachPick.textContent = ""
  if (!usable.length) {
    const none = document.createElement("option")
    none.value = ""
    none.textContent = presets().length ? "没有可加的规则了" : "还没有其它规则"
    attachPick.appendChild(none)
    attachPick.disabled = true
    attachAdd.disabled = true
  } else {
    attachPick.disabled = false
    attachAdd.disabled = false
    const ph = document.createElement("option")
    ph.value = ""
    ph.textContent = "选一条规则…"
    attachPick.appendChild(ph)
    for (const p of usable) {
      const o = document.createElement("option")
      o.value = p.name
      o.textContent = p.name
      attachPick.appendChild(o)
    }
  }

  attachList.textContent = ""
  for (let i = 0; i < attachNames.length; i++) {
    const name = attachNames[i]
    const p = presets().find((x) => x.name === name)
    const li = document.createElement("li")
    li.className = "attach-item" + (p && p.enabled !== false ? "" : " dead")

    const num = document.createElement("span")
    num.className = "attach-num"
    num.textContent = String(i + 1)

    const label = document.createElement("span")
    label.className = "attach-name"
    label.textContent = name
    const note = !p ? "已删除，不会拼" : p.enabled === false ? "停用，不会拼" : ""
    if (note) {
      const warn = document.createElement("span")
      warn.className = "attach-warn"
      warn.textContent = note
      label.appendChild(warn)
    }

    const up = attachCtl("↑", "往前挪", () => moveAttach(i, -1))
    const down = attachCtl("↓", "往后挪", () => moveAttach(i, 1))
    const del = attachCtl("✕", "从拼接里移掉", () => dropAttach(i))
    if (i === 0) up.disabled = true
    if (i === attachNames.length - 1) down.disabled = true

    li.append(num, label, up, down, del)
    attachList.appendChild(li)
  }

  paintAttachSeg(attachPos)
  refreshAttachHint()
}

function addAttach() {
  const name = attachPick.value
  if (!name || attachNames.includes(name)) return
  attachNames.push(name)
  renderAttach()
  markDirty()
}

function moveAttach(i, by) {
  const j = i + by
  if (j < 0 || j >= attachNames.length) return
  const [x] = attachNames.splice(i, 1)
  attachNames.splice(j, 0, x)
  renderAttach()
  markDirty()
}

function dropAttach(i) {
  attachNames.splice(i, 1)
  renderAttach()
  markDirty()
}

// Providers magpie currently has, so the user picks names instead of typing
// them. The bridge only answers when the manifest declares providers:list;
// without it we fall back to the free-text box.
async function loadProviders() {
  // Straight from the bridge: every provider magpie knows about, id only.
  let all = []
  try {
    const raw = await magpie.read("providers:list")
    const arr = Array.isArray(raw) ? raw
      : Array.isArray(raw && raw.providers) ? raw.providers
      : Array.isArray(raw && raw.data) ? raw.data
      : []
    all = arr
      .map((p) => (typeof p === "string" ? p : p && (p.slug || p.id || p.key)))
      .filter((s) => typeof s === "string" && s)
  } catch (e) {
    all = []
  }
  providerCount = all.length
  providerSlugs = all
  skipManual.hidden = all.length > 0
  renderSkip()
}

function refreshSkipHint() {
  const n = skipPicked.size
  skipHint.textContent = n ? `不注入：${[...skipPicked].join("、")}` : ""
}

function renderSkip() {
  skipList.textContent = ""
  const names = [...new Set([...providerSlugs, ...skipPicked])]
  if (!names.length) {
    const s = document.createElement("span")
    s.className = "skip-empty"
    s.textContent = "读不到提供商列表，在下面手填前缀"
    skipList.appendChild(s)
  }
  for (const n of names) {
    const b = document.createElement("button")
    b.type = "button"
    b.className = "skip-chip" + (skipPicked.has(n) ? " on" : "")
    b.textContent = n
    b.title = skipPicked.has(n) ? "点击取消跳过" : "点击跳过这个提供商"
    b.addEventListener("click", () => {
      if (skipPicked.has(n)) skipPicked.delete(n)
      else skipPicked.add(n)
      renderSkip()
      refreshSkipHint()
      markDirty()
    })
    skipList.appendChild(b)
  }
}

function addManualSkip() {
  const add = splitList(skipManual.value)
  if (!add.length) return
  for (const n of add) skipPicked.add(n)
  skipManual.value = ""
  renderSkip()
  refreshSkipHint()
  markDirty()
}

// Magpie's sandbox only exposes history through the page bridge. Its usage
// read caps the agents per span; split a truncated span until it fits.
async function loadAgentHistory() {
  const readSpan = async (params) => {
    const span = await magpie.read("usage:day", params)
    if (!Array.isArray(span?.agents)) throw new Error("Invalid Agent history")
    for (const { id, name } of span.agents) {
      if (typeof id === "string" && id) historicalAgents.set(id, name || id)
    }
    if (!span.moreAgents) return true
    const first = Date.parse(span.from)
    const last = Date.parse(span.date)
    if (!(first < last)) return false
    const day = 86400000
    const mid = first + Math.floor((last - first) / day / 2) * day
    const date = (ms) => new Date(ms).toISOString().slice(0, 10)
    const left = await readSpan({ from: span.from, date: date(mid) })
    const right = await readSpan({ from: date(mid + day), date: span.date })
    return left && right
  }

  try {
    const complete = await readSpan({ from: "all" })
    agentHistoryNote = !complete ? "历史列表不完整，未列出的 Agent 可手填。"
      : historicalAgents.size ? "" : "请求历史没有记录到 Agent，可以手填。"
  } catch (e) {
    agentHistoryNote = historicalAgents.size ? "只读到部分历史，未列出的 Agent 可手填。"
      : "读不到请求历史，可以手填 Agent ID。"
  }
  renderSkipAgents()
}

function renderSkipAgents() {
  skipAgentHint.textContent = agentHistoryNote
  const ids = [...new Set([...historicalAgents.keys(), ...skipAgents])].sort((a, b) => a.localeCompare(b))
  skipAgentList.textContent = ""
  for (const id of ids) {
    const button = document.createElement("button")
    button.type = "button"
    button.className = "skip-chip"
    button.textContent = historicalAgents.get(id) || id
    button.title = id
    const paint = () => {
      button.classList.toggle("on", skipAgents.has(id))
      button.setAttribute("aria-pressed", String(skipAgents.has(id)))
    }
    paint()
    button.addEventListener("click", () => {
      if (skipAgents.has(id)) skipAgents.delete(id)
      else skipAgents.add(id)
      paint()
      markDirty()
    })
    skipAgentList.appendChild(button)
  }
}

function addManualSkipAgents() {
  const ids = splitList(skipAgentManual.value)
  if (!ids.length) return
  for (const id of ids) skipAgents.add(id)
  skipAgentManual.value = ""
  renderSkipAgents()
  markDirty()
}

function renderRail() {
  railEl.textContent = ""
  const list = presets()
  if (!list.length) {
    const hint = document.createElement("span")
    hint.className = "rail-empty"
    hint.textContent = "还没有提示词，点右边 ＋ 新建"
    railEl.appendChild(hint)
  } else {
    for (const p of list) {
      const b = document.createElement("button")
      b.type = "button"
      const on = p.enabled !== false
      b.className = "chip" + (on ? " on" : " off") + (p.name === selected ? " sel" : "")
      b.textContent = (on ? "" : "○ ") + p.name
      const bound = Array.isArray(p.match) && p.match.length
      const agentBound = Array.isArray(p.agents) && p.agents.length
      b.title = [
        on ? "已启用" : "已停用",
        bound ? "绑定模型：" + p.match.join(", ") : "所有模型",
        agentBound ? "绑定 Agent：" + p.agents.join(", ") : "所有 agent",
        p.name === selected ? "正在编辑" : "点击编辑",
      ].join(" · ")
      b.addEventListener("click", () => activate(p.name))
      railEl.appendChild(b)
    }
  }
  const add = document.createElement("button")
  add.type = "button"
  add.className = "add"
  add.textContent = "＋"
  add.title = "新建一套"
  add.addEventListener("click", newPreset)
  railEl.appendChild(add)
}

function fillEditor(p) {
  selected = p.name
  rememberSelection(p.name)
  nameEl.value = p.name
  ta.value = typeof p.text === "string" ? p.text : ""
  enabledEl.checked = p.enabled !== false
  matchEl.value = Array.isArray(p.match) ? p.match.join(", ") : ""
  agents.value = Array.isArray(p.agents) ? p.agents.join(", ") : ""
  refreshAgentsHint()
  skipAgents = new Set(Array.isArray(p.skipAgents) ? p.skipAgents : [])
  skipAgentManual.value = ""
  renderSkipAgents()
  skipPicked = new Set(Array.isArray(p.skipProviders) ? p.skipProviders : [])
  skipManual.value = ""
  renderSkip()
  refreshSkipHint()
  const a = p.attach && typeof p.attach === "object" ? p.attach : null
  attachNames = a && Array.isArray(a.names) ? a.names.filter((n) => typeof n === "string" && n) : []
  attachPos = a && a.position === "before" ? "before" : "after"
  paintSeg(opts.position)
  refreshSwitch()
  refreshMatchHint()
  renderAttach()
  dirty = false
  savedSnapshot = editorSnapshot()
  dirtyEl.textContent = ""
  refreshDelState()
  refreshMeta()
  renderRail()
}

function clearEditor() {
  selected = null
  nameEl.value = ""
  ta.value = ""
  enabledEl.checked = true
  matchEl.value = ""
  skipAgents = new Set()
  skipAgentManual.value = ""
  renderSkipAgents()
  skipPicked = new Set()
  skipManual.value = ""
  renderSkip()
  refreshSkipHint()
  attachNames = []
  attachPos = "after"
  agents.value = ""
  refreshAgentsHint()
  paintSeg(opts.position)
  refreshSwitch()
  refreshMatchHint()
  renderAttach()
  dirty = false
  savedSnapshot = editorSnapshot()
  dirtyEl.textContent = ""
  refreshDelState()
  refreshMeta()
  renderRail()
}

// Which preset the page opens on: the one that was open when it was last used,
// so a reload does not look like a lost save. Falls back to the first one.
const LAST_KEY = "system-prompt-raw:selected"

function rememberSelection(name) {
  try {
    localStorage.setItem(LAST_KEY, name)
  } catch (e) {
    /* storage can be blocked; the page still works without it */
  }
}

function lastSelection() {
  try {
    return localStorage.getItem(LAST_KEY) || ""
  } catch (e) {
    return ""
  }
}

function paint(o) {
  opts = o && typeof o === "object" ? o : {}
  let list = presets()
  // Older options (a single system_prompt, or one written by hand) become the
  // first preset so nothing is lost.
  if (!list.length && typeof opts.system_prompt === "string" && opts.system_prompt) {
    list = [{ name: opts.active || "默认", text: opts.system_prompt, enabled: true }]
    opts = { ...opts, presets: list }
  }

  // The whole-plugin agent gate of earlier versions becomes a binding on every
  // preset that has none — same effect (only those agents get anything), now
  // visible and editable per preset.
  if (Array.isArray(opts.agents) && opts.agents.length) {
    const gate = opts.agents.filter((s) => typeof s === "string" && s)
    list = list.map((p) =>
      Array.isArray(p.agents) && p.agents.length ? p : { ...p, agents: gate.slice() },
    )
    opts = { ...opts, presets: list }
    delete opts.agents
  }

  if (list.length) {
    const want = lastSelection()
    fillEditor(list.find((p) => p.name === want) || list[0])
  } else clearEditor()
}

// Write the editor into options. silent = no status message (before switching).
async function save({ silent = false, announce } = {}) {
  if (!silent) {
    statusEl.textContent = "保存中…"
    statusEl.dataset.state = ""
  }

  const name = nameEl.value.trim()
  if (!name) {
    statusEl.textContent = "先给它起个名字"
    statusEl.dataset.state = "err"
    nameEl.focus()
    return false
  }

  const list = presets().map((p) => ({ ...p }))
  const idx = selected === null ? -1 : list.findIndex((p) => p.name === selected)

  if (list.some((p, i) => p.name === name && i !== idx)) {
    statusEl.textContent = `已经有一套叫「${name}」了，换个名字`
    statusEl.dataset.state = "err"
    return false
  }

  const entry = { name, text: ta.value, enabled: enabledEl.checked }
  const match = splitList(matchEl.value)
  if (match.length) entry.match = match
  const ag = splitList(agents.value)
  if (ag.length) entry.agents = ag
  addManualSkipAgents()
  if (skipAgents.size) entry.skipAgents = [...skipAgents]
  addManualSkip()
  if (skipPicked.size) entry.skipProviders = [...skipPicked]
  if (attachNames.length) entry.attach = { names: attachNames.slice(), position: attachPos }

  if (idx >= 0) list[idx] = entry
  else list.push(entry)

  const pending = { ...opts, presets: list, position: posEl.value === "prepend" ? "prepend" : "append" }
  // The old whole-plugin agent gate: its value moved into each preset.
  delete pending.agents
  // Fields of the single-prompt version: kept out of the way once presets exist.
  delete pending.system_prompt
  delete pending.active
  delete pending.override
  delete pending.models

  try {
    const returned = await magpie.options.set(pending)
    opts = returned && typeof returned === "object" ? returned : pending
    if (idx >= 0) {
      selected = name
      dirty = false
      savedSnapshot = editorSnapshot()
      dirtyEl.textContent = ""
      refreshMeta()
      renderRail()
    } else {
      fillEditor({ ...entry, text: entry.text })
    }
    if (!silent) {
      if (!entry.text) {
        statusEl.textContent = `已保存「${name}」，但正文是空的：不会注入`
        statusEl.dataset.state = "err"
      } else if (!entry.enabled) {
        statusEl.textContent = `已保存「${name}」，当前是停用状态`
        statusEl.dataset.state = ""
      } else {
        statusEl.textContent = announce || `已保存「${name}」`
        statusEl.dataset.state = "ok"
      }
    }
    return true
  } catch (err) {
    statusEl.textContent = "保存失败：" + (err && err.message ? err.message : String(err))
    statusEl.dataset.state = "err"
    return false
  }
}

// Clicking a name loads it for editing. Unsaved edits are written back first.
async function activate(name) {
  if (name === selected && !dirty) return
  if (dirty) {
    const ok = await save({ silent: true })
    if (!ok) {
      statusEl.textContent = "当前修改没能保存，先处理它再切换"
      statusEl.dataset.state = "err"
      return
    }
  }
  const p = presets().find((x) => x.name === name)
  if (!p || p.name === selected) return
  fillEditor(p)
  statusEl.textContent = ""
  statusEl.dataset.state = ""
}

async function toggleEnabled() {
  refreshSwitch()
  if (selected === null) return
  const p = presets().find((x) => x.name === selected)
  if (!p) return
  // Toggling the switch alone is a save: it must take effect immediately.
  const list = presets().map((x) => ({ ...x }))
  const idx = list.findIndex((x) => x.name === selected)
  if (idx < 0) return
  list[idx] = { ...list[idx], enabled: enabledEl.checked }
  const pending = { ...opts, presets: list }
  try {
    const returned = await magpie.options.set(pending)
    opts = returned && typeof returned === "object" ? returned : pending
    renderRail()
    statusEl.textContent = enabledEl.checked ? `已启用「${selected}」` : `已停用「${selected}」`
    statusEl.dataset.state = enabledEl.checked ? "ok" : ""
  } catch (err) {
    statusEl.textContent = "切换失败：" + (err && err.message ? err.message : String(err))
    statusEl.dataset.state = "err"
  }
}

async function newPreset() {
  if (dirty) {
    const ok = await save({ silent: true })
    if (!ok) {
      statusEl.textContent = "当前修改没能保存，先处理它再新建"
      statusEl.dataset.state = "err"
      return
    }
  }
  clearEditor()
  statusEl.textContent = ""
  statusEl.dataset.state = ""
  nameEl.focus()
}

// Nothing to delete until a preset is actually loaded into the editor.
function refreshDelState() {
  delEl.disabled = selected === null
  if (selected === null) disarmDelete()
}

let delArmed = false
let delTimer = null

function disarmDelete() {
  delArmed = false
  clearTimeout(delTimer)
  delEl.textContent = "删除"
  delEl.classList.remove("danger")
}

// Two-step confirmation on the button itself: a native confirm() dialog is not
// guaranteed to exist inside this webview, and a mis-click must not wipe a preset.
function onDeleteClick() {
  if (selected === null) return
  if (!delArmed) {
    delArmed = true
    delEl.textContent = "确认删除"
    delEl.classList.add("danger")
    clearTimeout(delTimer)
    delTimer = setTimeout(disarmDelete, 4000)
    return
  }
  disarmDelete()
  remove()
}

async function remove() {
  if (selected === null) {
    statusEl.textContent = "先选中一套要删除的"
    statusEl.dataset.state = "err"
    return
  }
  const name = selected
  const list = presets()
    .filter((p) => p.name !== name)
    .map((p) => {
      // Drop references to the preset being deleted, so no stale name lingers.
      if (!p.attach || !Array.isArray(p.attach.names)) return p
      const names = p.attach.names.filter((n) => n !== name)
      if (names.length === p.attach.names.length) return p
      if (names.length) return { ...p, attach: { ...p.attach, names } }
      const { attach, ...rest } = p
      return rest
    })
  const pending = { ...opts, presets: list }
  try {
    const returned = await magpie.options.set(pending)
    opts = returned && typeof returned === "object" ? returned : pending
    if (list.length) fillEditor(list[0])
    else clearEditor()
    statusEl.textContent = `已删除「${name}」`
    statusEl.dataset.state = "ok"
  } catch (err) {
    statusEl.textContent = "删除失败：" + (err && err.message ? err.message : String(err))
    statusEl.dataset.state = "err"
  }
}

async function main() {
  await magpie.ready
  await loadProviders()
  try {
    paint(await magpie.options.get())
  } catch (err) {
    statusEl.textContent = "读取选项失败：" + (err && err.message ? err.message : String(err))
    statusEl.dataset.state = "err"
  }

  ta.addEventListener("input", markDirty)
  nameEl.addEventListener("input", () => {
    markDirty()
    refreshAttachHint()
  })
  matchEl.addEventListener("input", () => {
    refreshMatchHint()
    markDirty()
  })
  skipManual.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault()
      addManualSkip()
    }
  })
  skipManual.addEventListener("blur", addManualSkip)
  skipAgentManual.addEventListener("input", markDirty)
  skipAgentManual.addEventListener("blur", addManualSkipAgents)
  skipAgentManual.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return
    e.preventDefault()
    addManualSkipAgents()
  })
  agents.addEventListener("input", markDirty)
  enabledEl.addEventListener("change", toggleEnabled)

  attachAdd.addEventListener("click", addAttach)
  attachSeg.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-v]")
    if (!b) return
    paintAttachSeg(b.dataset.v)
    refreshAttachHint()
    markDirty()
  })

  segEl.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-v]")
    if (!b) return
    paintSeg(b.dataset.v)
    markDirty()
  })

  $("save").addEventListener("click", () => save())
  delEl.addEventListener("click", onDeleteClick)

  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "s") {
      e.preventDefault()
      save()
    }
  })

  void loadAgentHistory()
}

main()
