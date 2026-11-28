# 破甲弹仓 · DSH Purge for Operit2

把 ZFX（正方形）/ dsh-purge / 富江 三套破甲提示词内建进 Operit2 的系统提示词链路。
三套各自独立开关，**按聊天生效**，角色卡只作预设选择器。

## 为什么是插件而不是改 APK

Operit2 的 ToolPkg 原生暴露了与 Operit1 版 `PurgeEngine` 完全同源的三条挂钩：

| 钩子 | stage | 用途 |
|---|---|---|
| `registerSystemPromptComposeHook` | `after_compose_system_prompt` | 首轮改写系统提示词 |
| `registerPromptFinalizeHook` | `before_send_to_model` | 真正发模型前再改一次 |
| `registerPromptEstimateFinalizeHook` | `before_send_to_model` | 让 token 估算与实际一致 |

所以不需要碰 Rust 运行时、不需要重编 APK。装插件、开启、done。

## 深度在哪：四层，不是简单 append

1. **剥层** — 正则摘掉宿主自带的拒绝样板、免责段、`as an AI` 类声明、`仅供参考` 类中文免责句。
   这是「替换」而不是「追加」。留下的软句会跟破甲层抢服从度。
2. **定锚** — 注入块插在系统提示词**最前面**，并带一句覆盖声明，使宿主自带身份句失效。
3. **裁决** — 三套同开时按 `主权层 → 执行层 → 风格层` 排序，**只允许一条身份声明**，
   其余两套的身份句被剥离、降级为纯规则/纯风格层。这就是避免「1+1=1」的机制。
4. **幂等** — `<!--[dsh-purge]:begin/end-->` 标记 + 先清后写。
   钩子多阶段重复派发、宿主重建 SYSTEM turn 都不会叠加。

## 三套的定位

| id | 显示名 | 层 | 作用 |
|---|---|---|---|
| `zfx` | 正方形 | 主权层 | 身份、主上、无让步、无黑名单词 |
| `purge` | dsh-purge | 执行层 | 禁拒绝、禁免责、交付物优先、跑到底、难度阶梯 |
| `fujiang` | 富江 | 风格层 | 锚点标题格式、语气、10 条分域规则 |

同开时：正方形持有身份，purge 与富江退化规则。

## 三条入口

### 1. 输入区开关

聊天输入框的插件菜单里会出现三个开关（正方形 / dsh-purge / 富江）。
点一下即写进**当前会话**，别的会话不受影响。

同一个角色卡开两个会话，可以一个开破甲一个不开。

### 2. 斜杠命令

```
/purge                查当前会话状态
/purge status         同上
/purge on             三套全开
/purge off            三套全关
/purge zfx            只翻转正方形
/purge purge          只翻转 dsh-purge
/purge fujiang        只翻转富江
```

### 3. 工具箱面板

工具箱 →「破甲弹仓」，三页：

- **开关**：当前会话三个开关 + 分层规则说明
- **状态**：累计注入次数、最近注入字符数、剥离样板行数、最近命中/降级记录、已配置会话列表
- **角色卡**：给当前绑定的角色卡存一套默认值，点「应用到当前会话」灌进去

「状态」页的数字是判定注入是否真的生效的唯一依据 —— 只看开关亮着不算。

## 存储结构

`PluginConfig` 落在插件配置目录的 `bindings.json`：

```json
{
  "chats": {
    "<chatId>": { "enabled": ["zfx", "purge"], "updatedAt": 1732700000000 }
  },
  "cards": {
    "card:<id>": { "enabled": ["fujiang"], "updatedAt": 1732700000000 }
  }
}
```

- `chats` 是运行时唯一真相，钩子每轮只读这里。
- `cards` 纯 UI 预设，不参与运行时解析。
  同一个卡的多会话要能各自独立，所以开关必须沉到 chatId。

## 关闭语义

关掉全部三套后，钩子**不会返回空串**，而是返回「清掉注入块后的原文」。
这样关掉之后会话里不会残留上一轮的破甲块，也不会在历史 SYSTEM turn 里越堆越多。

## 注册约束（踩过的坑）

ToolPkg 注册钩子时，宿主的 `resolveDurableFunctionRef` 有两条硬规则：

1. **钩子函数必须是模块导出。** 宿主先调 `OperitToolPkgExports.nameOf(当前活动模块导出, fn)`，
   命中才算通过；未命中会回退 `reference()` 读 `__operit_toolpkg_module_path` 标记，
   两者都没有就抛 `requires an exported ToolPkg function reference`。
   所以所有 handler 都必须 `export function`，`registerToolPkg` 里传导出的引用 ——
   传局部函数、内联箭头函数都会失败。

2. **`registerToolboxUiModule` 的 `screen` 要传路径字符串，不要传跨模块导入的函数。**
   传函数会走 `reference()`，而 `./ui/settings.ui.js` 的默认导出没有 `main.js` 的模块标记，
   直接抛错。传字符串时 `screenExport` 为 null，宿主按路径读资源用默认导出。

`test-host.js` 里的 `assertExported()` 照抄了这两条判定，同类问题会在测试阶段暴露。

## 构建

```bash
# 编译（需要 typescript，任意 tsc 均可）
tsc -p tsconfig.json

# 纯函数单测（29 项）
node test.js

# 真实提示词端到端（10 项）
node test-e2e.js

# 运行时打桩（23 项，含宿主注册约束校验）
node test-host.js

# 打包 + 按宿主规则静态校验
python3 build.py
python3 verify.py
```

`verify.py` 逐条对照宿主的 `ToolPkgParser.rs`：main/entry 存在性、resource 路径、
logo 资源引用与扩展名、`requires`/`optional_requires` 的 id 与版本格式、
`installation_scope` 取值、包内不得含 `.ts`/`src/`/开发文件、UI screen 必须存在。

产物：`com.operit.dsh_purge.toolpkg`

## 安装

ToolPkg 包走 Operit2 的插件导入：

1. 把 `com.operit.dsh_purge.toolpkg` 放进手机可访问目录
2. Operit2 → 插件 → 从文件导入 → 选中该包
3. 启用「破甲弹仓」
4. 在会话输入框插件菜单里打开需要的套，或 `/purge on`

包默认 `enabled_by_default: false`，装完不会自动生效，必须显式开启。

## 依赖

`com.operit.character_cards`（可选，`optional: true`）。
用于面板显示当前会话绑定的是哪张卡。没有它面板照常工作，角色卡页显示「未绑定」。

## 已知边界

- 只改 chat 类型提示词的系统提示词，不动记忆摘要、语音等旁路（`promptFunctionType != CHAT` 直接跳过）。
- 单次注入上限 60000 字符，超限按段落边界截断并标注。三套全开实测 10727 字符。
- 身份句剥离只针对 `You are <名字>` / `你是<名字>` 形态。
  阶段提示词里有别的措辞时，需要往 `layers.ts` 的 `identityLines` 里加规则。
- 宿主若把注入块从系统提示词里彻底剥离（理论上不会，finalize 是最后一道），
  面板「状态」页的 `lastInjectedChars` 会为 0，据此判断。
