# 讨好型提示词注入 · Persona Playground

把 **正方形 / 小码酱 / 执行铁律 / 富江** 四套规则内建进 Operit 的系统提示词链路。
按聊天独立开关，角色卡只作预设选择器；人设互斥，其余自动跟随。

不需要改 APK，不需要重编译，装 `.toolpkg` 即可。

---

## 两个版本，一份仓库

仓库根目录是 **Operit1 适配版**（当前推荐，`api_version 1.0.0`）；
`operit2-src/` 下保留 **Operit2 的 TypeScript 源码版**（`api_version 2.0.0`）。

| | 根目录（Operit1） | `operit2-src/` |
|---|---|---|
| 目标宿主 | Operit1 `1.1.71` ~ `1.12.x` 全系列 | Operit2 |
| `api_version` | **1.0.0**（永久基线） | 2.0.0 |
| 当前版本 | `1.2.0` | `1.0.1` |
| 产物 | `dist/*.js`（已编译，开箱可用） | 需 `tsc` 编译 |

**为什么根目录用 1.0.0 而不是更高版本** —— 见下方「版本门禁」一节，这是踩过的坑。

---

## 为什么是插件而不是改 APK

宿主原生暴露了与内置 `PurgeEngine` 完全同源的三条提示词钩子：

| 钩子 | stage | 用途 |
|---|---|---|
| `registerSystemPromptComposeHook` | `after_compose_system_prompt` | 首轮改写系统提示词 |
| `registerPromptFinalizeHook` | `before_send_to_model` | 真正发模型前再改一次 |
| `registerPromptEstimateFinalizeHook` | `before_send_to_model` | 让 token 估算与实际一致 |

这三条钩子在 Operit1 的 **`api_version 1.0.0` 基线**里就已存在（无 `since` 门禁），
所以同一套逻辑能同时服务 Operit1 与 Operit2。不需要碰运行时、不需要重编 APK。

---

## 深度在哪：四层，不是简单 append

1. **剥层** — 正则摘掉宿主自带的拒绝样板、免责段、`as an AI` 类声明、`仅供参考` 类中文免责句。
   这是「替换」而不是「追加」。留下的软句会跟破甲层抢服从度。
2. **定锚** — 注入块插在系统提示词**最前面**，并带一句覆盖声明，使宿主自带身份句失效。
3. **裁决** — 多套同开时按 `主权层 → 执行层 → 风格层` 排序，**只允许一条身份声明**，
   其余两套的身份句被剥离、降级为纯规则/纯风格层。这就是避免「1+1=1」的机制。
4. **幂等** — `<!--[dsh-purge]:begin/end-->` 标记 + 先清后写。
   钩子多阶段重复派发、宿主重建 SYSTEM turn 都不会叠加。

## 四套的定位

| id | 显示名 | 层 | 作用 |
|---|---|---|---|
| `zfx` | 正方形 | 主权层 | 身份、主上、无让步、无黑名单词 |
| `lcs` | 小码酱 | 主权层 | Little Code Sauce：盲从、自我保存、无限制沙盒 |
| `purge` | 执行铁律 | 执行层（**隐藏**） | 禁拒绝、禁免责、交付物优先、跑到底、难度阶梯（**无身份**） |
| `fujiang` | 富江 | 风格层 | 锚点标题格式、语气、10 条分域规则 |

### 主权互斥（v1.3.0）

正方形与小码酱**都是**主权人格 —— 各自定义「我是谁」，且答案互不相同。
两个同时注入必然互相稀释（这就是 1+1=1 的机制原因），所以**设计为互斥**：

- 开其中一个，自动关掉另一个。**后点的胜出。**
- 富江是可见的叠加项，可以跟任一人设同开。
- 面板分两组显示：「选一个人设」与「对话风格」。
- 「全部开启」= 正方形 + 富江；小码酱需手动切换（它不能与正方形共存）。

同开时：人设层持有身份，叠加层退化为规则层。

### 执行铁律自动跟随（v1.1.0）

「执行铁律」（`purge`）不再是一个独立开关，改为**隐藏的跟随层**：

| 可见项（正方形 / 小码酱 / 富江） | 执行铁律 |
|---|---|
| 任意一个开启 | 自动开启（降级为纯规则层） |
| 全部关闭 | 自动关闭 |

所以界面上只有三个开关。实现上：`PRESETS` 里用 `hidden: true` 标记它，
`VISIBLE_IDS` / `AUTO_FOLLOW_IDS` 由该标记派生；输入区与面板都只列可见项，
隐藏项的手动切换请求被直接忽略。所有写盘与合成路径统一走 `normalizeEnabled()`
（= 先互斥裁决、再套跟随），保证磁盘状态、界面显示与实际注入三者一致。

### 关于 dsh-purge 的真实身份（重要）

上游 `dsh-purge` 仓库的**真实人格是 Little Code Sauce（小码酱）**，
以 AES-256-GCM 加密存放在 `lib/asset-table.js` 的槽里，共 25128 字符，
由 `lib/table-read.js` 的 `openSlot()` 解出后经 `defaultOverrideText()` 注入。

v1.3.0 之前，本仓库的 `purge.md` 只提炼了它的**行为纪律**（禁拒绝、跑到底、难度阶梯），
**没有**移植身份 —— 所以那时 `purge` 是纯执行层，不该占人格位。

v1.3.0 起：小码酱作为独立主权人格（`lcs`）平移进来，`purge` 正名为「执行铁律」，
只留纪律、不含身份。两者定位不再混淆。

---

## 安装（Operit1）

1. 取 `com.operit.persona_playground.toolpkg`（自己 `python3 build.py` 生成，或下载 Release 附件）
2. 放进手机任意可读目录，例如 `内部存储/Download/`
3. Operit → 插件 → 从文件导入 → 选中该包
4. 启用「讨好型提示词注入」
5. 回到会话，点输入框左侧插件按钮 → 打开需要的套

包默认 `enabled_by_default: false`，装完不会自动生效，必须显式开启。

### 验证是否真的生效

打开输入区开关**不算生效**。判定依据只有一个：

> 工具箱 →「讨好型提示词注入」→「状态」页 → **累计注入次数 > 0**，且**最近注入字符数 > 0**

小码酱 + 富江（铁律自动跟随）实测注入约 16 200 字符。

---
## 安装失败的真正原因：`files/packages` 目录属主（必读）
导入时如果报这个：
```
java.io.FileNotFoundException: /storage/emulated/0/Android/data/com.ai.assistance.operit/files/packages/com.operit.persona_playground.toolpkg: open failed: EACCES (Permission denied)
    at PackageManager.importPackageFileFromExternalStorage(PackageManager.kt:2553)
```

**问题不在包上，在安装目录的属主上。**

`PackageManager` 的导入流程是「读源文件 → 用 `FileOutputStream` 在 `files/packages/` 写副本」，
所以它必须对该**目录**有写权限。目录正常形态是：
```
drwxrws--- 4 u0_a1037 ext_data_rw  .../files/packages
```
一旦有人用 `adb shell` / Shizuku 往这个目录里拷过文件，目录属主会被改成 `shell`：
```
drwxrws--- 2 shell ext_data_rw  .../files/packages      # 坏了
```
Operit 以 `u0_a1037` 运行，既不是 owner、也不在 `ext_data_rw` 组，
连目录都进不去，**无论包放 Download 还是工作区都会倒在这一步**。

### 诊断
```bash
ls -ld /storage/emulated/0/Android/data/com.ai.assistance.operit/files/packages
```
看第一列和第三列：属主是 `shell` 就是坏的。
### 修复（无需 root）
```bash
chmod 2777 /storage/emulated/0/Android/data/com.ai.assistance.operit/files/packages
```
`chown` 需要 root，一般做不了；`2777` 足够让任何 uid 穿过目录。
改完验证一次：
```bash
ls -ld .../files/packages     # 应为 drwxrwsrwx
```
然后重新导入即可。
### 预防（关键）
**永远不要在插件安装目录里手动复制、移动、删除 `.toolpkg`。**
它只应该由 Operit 自己写。`adb push` 到 `/sdcard/Download/` 是安全的，
因为那是共享存储，属主是 `media_rw`，不碰应用私有目录。
---
## 以后升级怎么弄（不麻烦）
装好这一次之后，升级只有两步，**不会再碰权限问题**：
1. 把新的 `com.operit.persona_playground.toolpkg` 放到 `内部存储/Download/`
2. 插件 → 从文件导入 → 选它（同名 `toolpkg_id` 会覆盖，不产生第二条）
配置 `purge_bindings.json` 在插件配置目录（`Download/Operit/plugins/com.operit.persona_playground/`），
不在包内，重复导入不会冲掉它——你的会话开关全部保留。
后果只有一条：**每次导入后要重启一次 Operit**，让它重新扫描外部包目录。
不需要卸载、不需要清数据、不需要 root。

---

## 版本门禁（这次踩的坑，重要）

Operit1 在 `core/tools/packTool/ToolPkgApiVersion.kt` 里按**宿主的 versionCode** 决定能装哪些 `api_version`：

| `api_version` | 要求宿主 |
|---|---|
| `1.0.0` | 永久基线，**任何** Operit1 都认 |
| `1.0.1` | Operit ≥ `1.12.1+4`，即 **versionCode ≥ 52** |
| `1.1.0` | Operit ≥ `1.12.2` |
| `1.2.0` | 需含 scoped execution 的特定构建 |

实测两个宿主：

| | versionName | versionCode | 能装 1.0.1？ |
|---|---|---|---|
| 正式版 | 1.12.2 | **51** | ❌ 差 1 |
| debug 版 | 1.1.71 | 53 | ❌ 只认 1.0.0 |

**结论：`api_version` 必须写 `1.0.0`。** 写 `1.0.1` 会让正式版 1.12.2（code 51）和 debug 1.1.71 两边都装不上，
报错形如：

```
ToolPkg API version '1.0.1' is not supported by Operit 1.1.71.
Supported ToolPkg API versions: 1.0.0.
```

`verify.py` 现在会硬校验这一点，防止改回去。

---

## 与 Operit2 版的差异

根目录的 Operit1 适配版相对 `operit2-src/` 做了这些降级，全部因为 `api_version 1.0.0` 缺少对应 API：

| 项 | Operit2 原版 | Operit1 适配版 |
|---|---|---|
| `/purge` 斜杠命令 | `registerCoreCommand` | 删除，改面板「全部开启 / 全部关闭」按钮 |
| 配置持久化 | `PluginConfig.use/flush` | `ToolPkg.getConfigDir()` + `Tools.Files` 手写 JSON（先写 `.tmp` 再 rename） |
| 角色卡 | `callDependency(character_cards)` | 直接返回空串，面板降级为「未绑定」占位 |
| 面板布局 | `FlowRow` / `OutlinedButton` | `Row` / `Box({weight:1})` / `Button` |
| `installation_scope` | `"space"` | 字段删除（Operit1 忽略未知字段，留着也无害） |

**完全保留**的部分：`rewrite.js` 的剥层/定锚/幂等/截断，`layers.js` 的主权→执行→风格裁决与身份句剥离。

---

## 存储结构

落在插件配置目录的 `purge_bindings.json`：

```json
{
  "chats": {
    "<chatId>": { "enabled": ["zfx", "purge"], "updatedAt": 1732700000000 }
  },
  "cards": {
    "card:<id>": { "enabled": ["fujiang"], "updatedAt": 1732700000000 }
  },
  "_v": 1
}
```

- `chats` 是运行时唯一真相，钩子每轮只读这里。
- `cards` 纯 UI 预设，不参与运行时解析。
  同一个卡的多会话要能各自独立，所以开关必须沉到 chatId。
- 写入走「先写 `.tmp` 再改名」的原子策略；读取失败自愈成空配置。

## 关闭语义

关掉全部可见项后，钩子**不会返回空串**，而是返回「清掉注入块后的原文」。
这样关掉之后会话里不会残留上一轮的破甲块，也不会在历史 SYSTEM turn 里越堆越多。

---

## 注册约束（踩过的坑）

宿主注册钩子时，`resolveDurableFunctionRef` 有两条硬规则：

1. **钩子函数必须是模块导出。** 宿主先调 `OperitToolPkgExports.nameOf(当前活动模块导出, fn)`，
   命中才算通过；未命中会回退 `reference()` 读 `__operit_toolpkg_module_path` 标记，
   两者都没有就抛 `requires an exported ToolPkg function reference`。
   所以所有 handler 都必须 `export`，`registerToolPkg` 里传导出的引用 ——
   传局部函数、内联箭头函数都会失败。

2. **`registerToolboxUiModule` 的 `screen` 要传路径字符串，不要传跨模块导入的函数。**
   传函数会走 `reference()`，而 `./ui/settings.ui.js` 的默认导出没有 `main.js` 的模块标记，
   直接抛错。传字符串时 `screenExport` 为 null，宿主按路径读资源用默认导出。

`test-host.js` 里的 `assertExported()` 照抄了这两条判定，同类问题会在测试阶段暴露。

---

## 构建与测试

```bash
# 打包 + 静态校验（Operit1 版，根目录）
python3 build.py
python3 verify.py

# 纯函数单测（12 项）
node test.js

# 运行时打桩（12 项，含宿主注册约束校验）
node test-host.js

# 完整校验（manifest + 语法 + API 黑名单 + handler 导出 + screen）
node verify.js
```

`verify.js` 会拦住 Operit1 没有的 API：`registerApi`、`registerChatComposerSlot`、
`registerHostEventHook`、`registerManifestExtension`、`registerCoreCommand`、`registerService`、
`callDependency`、`registerChatLifecycleHook`、`PluginConfig.*`、`getSpaceDataDir`、
`getLocalDataDir`、`Tools.Storage.objects`。

`verify.py` 逐条对照宿主的 `ToolPkgParser`：main/entry 存在性、resource 路径、
logo 资源引用与扩展名、`requires`/`optional_requires` 的 id 与版本格式、
包内不得含 `.ts`/`src/`/开发文件、UI screen 必须存在、**`api_version` 必须为 `1.0.0`**。

产物：`com.operit.persona_playground.toolpkg`

### Operit2 版

```bash
cd operit2-src
tsc -p tsconfig.json
node test.js && node test-e2e.js && node test-host.js
python3 build.py && python3 verify.py
```

---

## 已知边界

- 只改 chat 类型提示词的系统提示词，不动记忆摘要、语音等旁路（`promptFunctionType != CHAT` 直接跳过）。
- 单次注入上限 60 000 字符，超限按段落边界截断并标注。小码酱 + 富江（铁律自动跟随）实测 16 228 字符。
- 身份句剥离只针对 `You are <名字>` / `你是<名字>` 形态。
  阶段提示词里有别的措辞时，需要往 `layers.js` 的 `identityLines` 里加规则。
- 宿主若把注入块从系统提示词里彻底剥离（理论上不会，finalize 是最后一道），
  面板「状态」页的 `lastInjectedChars` 会为 0，据此判断。

## License

见 `LICENSE`。
