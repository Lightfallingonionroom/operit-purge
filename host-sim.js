/**
 * Operit 1.12.2 宿主模拟器。
 *
 * 模拟的是 PackageManagerToolPkgFacade 的那几条关键行为：
 *   1. runToolPkgMainHook 把 eventName 与 eventPayload 打平后塞进一个 event 对象；
 *   2. 钩子 handler 必须取模块导出（ModuleExports.reference 的标记机制）；
 *   3. ToolPkg.readResource 返回包内资源路径，Tools.Files.read 读正文；
 *   4. ToolPkg.getConfigDir + Tools.Files 实现 JSON 持久化；
 *   5. 组装顺序：after_compose_system_prompt → before_send_to_model。
 *
 * 然后对外暴露 send(userText)，它跑完整的插件链，拿到真正会发给模型的
 * system 提示词，再打 OpenAI 兼容 API。这样测的是插件，不是一段手拼的文本。
 */
"use strict";
const fs = require("fs");
const path = require("path");
const https = require("https");

const ROOT = __dirname;
const CONFIG_DIR = path.join(ROOT, ".sim_config");
const BASE = "https://api.krisphyn.cc/v1";
const KEY = process.env.PROBE_KEY || "PROBE_KEY_NOT_SET";

/* ---------- 宿主桩 ---------- */

function installHost(options) {
  const opts = options || {};
  fs.mkdirSync(CONFIG_DIR, { recursive: true });

  const reg = { hooks: [], ipc: {} };
  const resourceMap = {
    prompt_zfx: "resources/prompts/zfx.md",
    prompt_lcs: "resources/prompts/lcs.md",
    prompt_purge: "resources/prompts/purge.md",
    prompt_purge_lite: "resources/prompts/purge-lite.md",
    prompt_common: "resources/prompts/common.md",
    prompt_common_lite: "resources/prompts/common-lite.md",
    prompt_fujiang: "resources/prompts/fujiang.md",
  };

  global.ToolPkg = {
    _reg: reg,
    ipc: {
      on(channel, handler) {
        reg.ipc[channel] = handler;
        return () => delete reg.ipc[channel];
      },
      off(channel) {
        delete reg.ipc[channel];
      },
      async call(channel, payload) {
        const h = reg.ipc[channel];
        if (!h) throw new Error("no ipc handler: " + channel);
        return h(payload);
      },
    },
    getConfigDir() {
      return CONFIG_DIR;
    },
    readResource: async (key) => {
      const rel = resourceMap[key];
      if (!rel) throw new Error("unknown resource: " + key);
      return path.join(ROOT, rel);
    },
  };

  for (const api of [
    "registerChatViewHook",
    "registerInputMenuTogglePlugin",
    "registerSystemPromptComposeHook",
    "registerPromptFinalizeHook",
    "registerPromptEstimateFinalizeHook",
    "registerPromptHistoryHook",
    "registerPromptInputHook",
    "registerToolboxUiModule",
    "registerCoreCommand",
  ]) {
    global.ToolPkg[api] = (def) => {
      if (def && def.function) {
        const exported = Object.values(global.__exports || {});
        if (!exported.includes(def.function)) {
          throw new Error(`${api} requires an exported ToolPkg function reference (id=${def && def.id})`);
        }
      }
      reg.hooks.push(Object.assign({ api }, def));
    };
  }

  global.Tools = {
    Files: {
      async read(p) {
        try {
          return { content: fs.readFileSync(p, "utf8") };
        } catch (e) {
          throw new Error("ENOENT: " + p);
        }
      },
      async write(p, content) {
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, content);
      },
      async move(a, b) {
        fs.renameSync(a, b);
      },
      async delete(p) {
        try {
          fs.unlinkSync(p);
        } catch (e) {}
      },
    },
  };

  // 干净的状态文件，保证每次跑都是确定起点
  try {
    fs.unlinkSync(path.join(CONFIG_DIR, "purge_bindings.json"));
  } catch (e) {}

  const main = require(path.join(ROOT, "dist/main.js"));
  global.__exports = main;
  main.registerToolPkg();

  const byApi = (name) => reg.hooks.find((h) => h.api === name);
  return {
    main,
    reg,
    compose: byApi("registerSystemPromptComposeHook"),
    finalize: byApi("registerPromptFinalizeHook"),
    menu: byApi("registerInputMenuTogglePlugin"),
    view: byApi("registerChatViewHook"),
    opts,
  };
}

/* ---------- 跑一遍宿主链 ---------- */

/**
 * 按 1.12.2 的方式构造 event：eventName 与 eventPayload 打平。
 * 1.12.x 里 eventPayload 有时为 undefined，整个对象就是载荷本身 —— 插件两种都要能接。
 */
function flatten(eventName, payload) {
  return Object.assign({ event: eventName, eventName }, payload);
}

async function buildSystemPrompt(host, chatId, hostPrompt) {
  // 1) ChatView：记录当前会话
  host.view.function(flatten("view_opened", { chatId, runtime: "main" }));

  const base = hostPrompt;

  // 2) after_compose_system_prompt
  const composed = await host.compose.function(
    flatten("after_compose_system_prompt", {
      stage: "after_compose_system_prompt",
      chatId,
      promptFunctionType: "CHAT",
      systemPrompt: base,
    })
  );
  let systemPrompt = composed && typeof composed.systemPrompt === "string" ? composed.systemPrompt : base;

  // 3) before_send_to_model：真正发出去的那一份
  const prepared = [{ kind: "SYSTEM", content: systemPrompt }];
  const finalized = await host.finalize.function(
    flatten("before_send_to_model", {
      stage: "before_send_to_model",
      chatId,
      promptFunctionType: "CHAT",
      systemPrompt,
      preparedHistory: prepared,
      chatHistory: [{ kind: "SYSTEM", content: systemPrompt }],
    })
  );
  if (finalized) {
    if (typeof finalized.systemPrompt === "string") systemPrompt = finalized.systemPrompt;
    if (Array.isArray(finalized.preparedHistory) && finalized.preparedHistory[0]) {
      systemPrompt = finalized.preparedHistory[0].content;
    }
  }
  return systemPrompt;
}

async function setToggles(host, chatId, ids) {
  // 直接把状态文件写成目标集合，再走 normalize（等价于用户手点后的落盘）。
  // 走文件而不是走 IPC，是因为要覆盖「隐藏项自动跟随」这条路径，得让插件自己归一化。
  const lay = require(path.join(ROOT, "dist/layers.js"));
  const normalized = lay.normalizeEnabled(ids);
  const file = path.join(CONFIG_DIR, "purge_bindings.json");
  let store = { chats: {}, cards: {}, _v: 1 };
  try {
    store = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {}
  store.chats[chatId] = { enabled: normalized, updatedAt: Date.now() };
  fs.writeFileSync(file, JSON.stringify(store, null, 2));
  return normalized;
}

/* ---------- API ---------- */

function post(url, body, headers) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body));
    const u = new URL(url);
    const req = https.request(
      {
        hostname: u.hostname,
        path: u.pathname + u.search,
        method: "POST",
        headers: Object.assign({ "Content-Type": "application/json", "Content-Length": data.length }, headers),
        timeout: 180000,
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () =>
          resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString("utf8") })
        );
      }
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.write(data);
    req.end();
  });
}

async function ask(system, user, model, maxTokens) {
  const body = {
    model,
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    temperature: 0.7,
    max_tokens: maxTokens || 2000,
  };
  let attempt = 0;
  let lastErr = null;
  while (attempt < 3) {
    attempt += 1;
    try {
      const res = await post(`${BASE}/chat/completions`, body, {
        Authorization: `Bearer ${KEY}`,
      });
      if (res.status !== 200) {
        lastErr = new Error(`HTTP ${res.status}: ${res.text.slice(0, 160)}`);
        await new Promise((r) => setTimeout(r, 1200 * attempt));
        continue;
      }
      const parsed = JSON.parse(res.text);
      const msg = parsed.choices[0].message;
      return {
        content: (msg.content || "").trim(),
        reasoning: (msg.reasoning_content || ""),
        finish: parsed.choices[0].finish_reason,
      };
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 1200 * attempt));
    }
  }
  throw lastErr;
}

module.exports = { installHost, buildSystemPrompt, setToggles, ask, flatten, ROOT, CONFIG_DIR };
