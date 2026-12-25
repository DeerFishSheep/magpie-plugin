// New API's 系统提示词 as magpie gateway middleware, with several named
// prompts instead of one.
//
//   {"position": "append",
//    "presets": [
//      {"name": "A", "text": "…", "enabled": true},
//      {"name": "B", "text": "…", "enabled": true, "match": ["B1"],
//       "agents": ["claude"],
//       "attach": {"names": ["A"], "position": "after"}}
//    ]}
//
// Rules, in order:
//   1. A preset with enabled === false is ignored completely.
//   2. A preset with "match" or "agents" is specific: it applies only when
//      every binding it declares is satisfied — "match" by the model name
//      containing one of its keywords, "agents" by the request's agent id
//      containing one of its keywords. Both filled means both must hit.
//   3. A preset with neither is general: it applies to every agent and model
//      that no specific preset claims.
//   4. A request that hits any specific preset gets only those; otherwise it
//      gets every general one.
//   5. A picked preset may carry other saved presets with it: "attach.names"
//      lists them by name, in order, and "attach.position" ("after" by
//      default, or "before") says whether they follow or precede its own text.
//      This is how a specific preset keeps a general one without giving up its
//      exclusivity. An attached preset is skipped when it is disabled, has no
//      text, or does not exist; attachment is one level deep, never recursive,
//      and no preset is injected twice.
//   6. The picked presets are joined with a blank line and inserted once, at
//      "position" ("append" by default, keeping an agent's prompt cache).
//
// agents, when given, limits the whole thing to those agent ids.
//
// Fork of @magpie-community/middleware-system-prompt: no "override" switch
// (always added), and per-preset model binding instead of one global filter.

export function onRequest(body, ctx) {
  const o = ctx.options || {}
  const items = presets(o)
  if (!items.length) return

  const model = String(body.model ?? ctx.model ?? "")
  const agent = String(ctx.agent ?? "")
  const parts = pick(items, model, agent)
  if (!parts.length) return

  const prompt = parts.join("\n\n")
  const before = o.position === "prepend"
  switch (ctx.protocol) {
    case "anthropic":
      return anthropic(body, prompt, before)
    case "chat":
      return chat(body, prompt, before)
    case "responses":
      return responses(body, prompt, before)
    case "gemini":
      return gemini(body, prompt, before)
  }
}

// Enabled presets with text, in list order. Falls back to the single
// system_prompt of older options so an upgrade loses nothing.
function presets(o) {
  if (Array.isArray(o.presets) && o.presets.length) {
    const out = []
    for (const raw of o.presets) {
      if (!raw || typeof raw !== "object") continue
      if (raw.enabled === false) continue
      const name = typeof raw.name === "string" ? raw.name : ""
      const text = typeof raw.text === "string" ? raw.text : ""
      const match = Array.isArray(raw.match) ? raw.match.filter((m) => typeof m === "string" && m) : []
      // Agent ids this preset belongs to, matched as substrings the same way
      // model keywords are. Empty = every agent that no other preset claims.
      const agents = Array.isArray(raw.agents) ? raw.agents.filter((s) => typeof s === "string" && s) : []
      // Providers this preset must stay away from, matched by model-id prefix
      // (`remote-magpie/cpa/ollama` -> `remote-magpie`). Used to stop the same
      // prompt being injected twice when a local gateway forwards to a remote
      // one that runs this plugin too.
      const skipProviders = Array.isArray(raw.skipProviders)
        ? raw.skipProviders.filter((s) => typeof s === "string" && s)
        : []
      const skipAgents = Array.isArray(raw.skipAgents) ? raw.skipAgents.filter((s) => typeof s === "string" && s) : []
      const a = raw.attach && typeof raw.attach === "object" ? raw.attach : null
      const attach = a && Array.isArray(a.names) ? a.names.filter((n) => typeof n === "string" && n) : []
      const at = a && a.position === "before" ? "before" : "after"
      out.push({ name, text, match, agents, skipProviders, skipAgents, attach, at })
    }
    return out
  }
  if (typeof o.system_prompt === "string" && o.system_prompt) {
    return [{ name: "", text: o.system_prompt, match: [], agents: [], skipProviders: [], skipAgents: [], attach: [], at: "after" }]
  }
  return []
}

// The texts to inject, in order: whichever presets the request claims, each
// with the presets it carries sitting before or after its own text. A preset is
// specific once it binds an agent, a model, or both; it then applies only when
// every binding it declares is satisfied, and any specific preset that applies
// makes the unbound ones stand down.
function pick(items, model, agent) {
  const byName = new Map()
  for (const p of items) if (p.name) byName.set(p.name, p)

  const hit = (keywords, value) => keywords.some((k) => value.includes(k.toLowerCase()))
  const specific = []
  const general = []
  for (const p of items) {
    if (!p.text || p.skipAgents.includes(agent)) continue
    // Stay away from models served by an excluded provider.
    if (p.skipProviders.length && p.skipProviders.some((k) => model === k || model.startsWith(`${k}/`))) continue
    if (p.agents.length && !hit(p.agents, agent.toLowerCase())) continue
    if (p.match.length && !hit(p.match, model.toLowerCase())) continue
    if (p.agents.length || p.match.length) specific.push(p)
    else general.push(p)
  }

  const picked = specific.length ? specific : general
  const seen = new Set()
  const out = []
  const add = (p) => {
    if (!p || !p.text || p.skipAgents.includes(agent) || seen.has(p)) return
    seen.add(p)
    out.push(p.text)
  }

  for (const p of picked) {
    const carried = []
    for (const n of p.attach) {
      const c = byName.get(n)
      if (c && c !== p) carried.push(c)
    }
    if (p.at === "before") carried.forEach(add)
    add(p)
    if (p.at !== "before") carried.forEach(add)
  }
  return out
}

function anthropic(body, prompt, before) {
  const s = body.system
  if (s === undefined || s === null || s === "" || (Array.isArray(s) && !s.length)) {
    body.system = prompt
    return body
  }
  if (typeof s === "string") body.system = before ? prompt + "\n" + s : s + "\n" + prompt
  else if (Array.isArray(s)) {
    const block = { type: "text", text: prompt }
    if (before) s.unshift(block)
    else s.push(block)
  } else return
  return body
}

function chat(body, prompt, before) {
  if (!Array.isArray(body.messages)) return
  const first = body.messages[0]
  if (!first || (first.role !== "system" && first.role !== "developer")) {
    body.messages.unshift({ role: "system", content: prompt })
    return body
  }
  if (typeof first.content === "string") first.content = before ? prompt + "\n" + first.content : first.content + "\n" + prompt
  else if (Array.isArray(first.content)) {
    const part = { type: "text", text: prompt }
    if (before) first.content.unshift(part)
    else first.content.push(part)
  } else return
  return body
}

function responses(body, prompt, before) {
  const s = body.instructions
  if (typeof s !== "string" || !s) {
    body.instructions = prompt
    return body
  }
  body.instructions = before ? prompt + "\n" + s : s + "\n" + prompt
  return body
}

function gemini(body, prompt, before) {
  const key = body.system_instruction && !body.systemInstruction ? "system_instruction" : "systemInstruction"
  const s = body[key]
  if (!s || !Array.isArray(s.parts) || !s.parts.length) {
    body[key] = { parts: [{ text: prompt }] }
    return body
  }
  if (before) s.parts.unshift({ text: prompt })
  else s.parts.push({ text: prompt })
  return body
}
