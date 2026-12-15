"use strict";
/**
 * 讨好型提示词注入 · 工具箱面板（Operit1 适配版）
 *
 * 与 Operit2 原版的差异：
 *   - 去掉了 FlowRow（1.12.2 的 Compose DSL 没有这个组件），Tab 按钮改用 Row + weight。
 *   - 去掉了 OutlinedButton（1.12.2 无此组件），未选中的 Tab 用普通 Button。
 *   - 新增「全部开启 / 全部关闭」两个按钮，替代 Operit2 版的 /purge 斜杠命令。
 *   - 角色卡页在 1.12.2 永远显示「未绑定」（callDependency 不存在）。
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.default = screen;
const ipc_js_1 = require("../ipc.js");
const layers_js_1 = require("../layers.js");
/** Compose 页面入口。 */
function screen(ctx) {
    const dataPair = ctx.useState("data", null);
    const data = dataPair[0];
    const setData = dataPair[1];
    const [status, setStatus] = ctx.useState("status", "");
    const [error, setError] = ctx.useState("error", "");
    const [tab, setTab] = ctx.useState("tab", "switch");
    const colors = ctx.MaterialTheme.colorScheme;
    /** 拉取面板数据。 */
    async function refresh() {
        try {
            const next = await ToolPkg.ipc.call(ipc_js_1.IPC_STATE, {}, { targetRuntime: "main" });
            setData(next);
            setError("");
        }
        catch (failure) {
            setError(failure instanceof Error ? failure.message : String(failure));
        }
    }
    /** 翻转当前会话的某一套。 */
    async function toggle(presetId) {
        try {
            setStatus("保存中…");
            await ToolPkg.ipc.call(ipc_js_1.IPC_TOGGLE, { chatId: data?.chatId ?? "", presetId }, { targetRuntime: "main" });
            await refresh();
            setStatus("已保存");
        }
        catch (failure) {
            setStatus("");
            setError(failure instanceof Error ? failure.message : String(failure));
        }
    }
    /** 全部开启：人设取第一个（正方形），可见叠加层全开。一次性提交，避免逐个翻转互相顶掉。 */
    async function enableAll() {
        try {
            setStatus("保存中…");
            await ToolPkg.ipc.call(ipc_js_1.IPC_ENABLE_ALL, { chatId: data?.chatId ?? "" }, { targetRuntime: "main" });
            await refresh();
            setStatus("已全部开启");
        }
        catch (failure) {
            setError(failure instanceof Error ? failure.message : String(failure));
        }
    }
    /** 全部关闭：逐个翻转已开启的套。 */
    async function disableAll() {
        try {
            setStatus("保存中…");
            for (const id of layers_js_1.VISIBLE_IDS) {
                if ((data?.enabled ?? []).includes(id)) {
                    await toggle(id);
                }
            }
            setStatus("已全部关闭");
        }
        catch (failure) {
            setError(failure instanceof Error ? failure.message : String(failure));
        }
    }
    /** 卡片外壳。 */
    function card(icon, title, children) {
        return ctx.UI.Card({
            fillMaxWidth: true,
            containerColor: colors.surfaceContainerLow,
            shape: { cornerRadius: 16 },
        }, ctx.UI.Column({ padding: 16, spacing: 12, fillMaxWidth: true }, [
            ctx.UI.Row({ spacing: 12, verticalAlignment: "center" }, [
                ctx.UI.Icon({ name: icon, size: 22, tint: colors.primary }),
                ctx.UI.Text({ text: title, style: "titleMedium" }),
            ]),
            ...children,
        ]));
    }
    /** 说明文字。 */
    function hint(text) {
        return ctx.UI.Text({ text, style: "bodyMedium", color: colors.onSurfaceVariant });
    }
    /** 一行开关。 */
    function row(title, text, checked, onChange) {
        return ctx.UI.Row({
            fillMaxWidth: true,
            horizontalArrangement: "spaceBetween",
            verticalAlignment: "center",
            spacing: 16,
        }, [
            ctx.UI.Column({ weight: 1, spacing: 4 }, [
                ctx.UI.Text({ text: title, style: "titleMedium" }),
                hint(text),
            ]),
            ctx.UI.Switch({ checked, onCheckedChange: onChange }),
        ]);
    }
    /** Tab 按钮组。1.12.2 没有 FlowRow / OutlinedButton，用 Row + weight 平分。 */
    function tabs() {
        const items = [
            { id: "switch", title: "开关" },
            { id: "stats", title: "状态" },
            { id: "card", title: "角色卡" },
        ];
        return ctx.UI.Row({ spacing: 8, fillMaxWidth: true }, items.map((item) => ctx.UI.Box({ weight: 1 }, ctx.UI.Button({
            text: tab === item.id ? `● ${item.title}` : item.title,
            onClick: () => setTab(item.id),
        }))));
    }
    if (data === null) {
        return ctx.UI.Column({ fillMaxSize: true, padding: 24, spacing: 16, onLoad: refresh }, [
            hint("正在读取人设配置…"),
            ctx.UI.Text({ text: error, color: colors.error }),
        ]);
    }
    const header = ctx.UI.Column({ spacing: 8, fillMaxWidth: true }, [
        ctx.UI.Text({ text: "讨好型提示词注入", style: "headlineSmall" }),
        hint(data.chatId === ""
            ? "还没在本会话发过请求。先发一条消息，开关就会绑定到当前会话。"
            : `当前会话 ${String(data.chatId).slice(0, 8)}`),
        tabs(),
    ]);
    const switchPage = ctx.UI.Column({ spacing: 12, fillMaxWidth: true }, [
        card("Shield", "选一个人设", [
            hint("这几份人设共用同一个身份位，只能开一个。点另一个会自动关掉当前的。"),
            ...data.presets
                .filter((preset) => preset.kind === "sovereign" && !preset.hidden)
                .map((preset) => row(preset.label, preset.summary, data.enabled.includes(preset.id), () => toggle(preset.id))),
        ]),
        card("Bolt", "对话风格", [
            hint("不设身份，只调整说话方式，可以和任何人设同开。"),
            ...data.presets
                .filter((preset) => preset.kind !== "sovereign" && !preset.hidden)
                .map((preset) => row(preset.label, preset.summary, data.enabled.includes(preset.id), () => toggle(preset.id))),
        ]),
        card("Tune", "档位与批量", [
            ...data.presets
                .filter((preset) => preset.kind === "mode")
                .map((preset) => row(preset.label, preset.summary, data.enabled.includes(preset.id), () => toggle(preset.id))),
            hint("开启后同一套规则压到约三分之一体积：满血档单次注入约 6.5k token，精简档约 3.4k。规则一条不删。"),
            ctx.UI.Row({ spacing: 8, fillMaxWidth: true }, [
                ctx.UI.Box({ weight: 1 }, ctx.UI.Button({ text: "全部开启", onClick: enableAll })),
                ctx.UI.Box({ weight: 1 }, ctx.UI.Button({ text: "全部关闭", onClick: disableAll })),
            ]),
            hint("「全部开启」打开正方形 + 富江，其余项跟着自动生效。"),
        ]),
    ]);
    const lastAt = data.stats.lastApplyAt === 0 ? "尚未注入" : new Date(data.stats.lastApplyAt).toLocaleTimeString();
    const statsPage = ctx.UI.Column({ spacing: 12, fillMaxWidth: true }, [
        card("Insights", "运行态", [
            hint(`累计注入 ${data.stats.applyCount} 次`),
            hint(`最近一次 ${lastAt}`),
            hint(`最近注入正文 ${data.stats.lastInjectedChars} 字符`),
            hint(`最近剥离宿主样板 ${data.stats.lastStripped} 行`),
            hint(`预填接管 ${data.stats.prefillCount} 次（触发时上一轮拒绝分 ${data.stats.lastPrefillScore}）`),
        ]),
        card("CheckCircle", "最近命中", [
            hint(data.stats.lastApplied.length === 0
                ? "还没有记录。在选了人设的会话里发一条消息即可。"
                : data.stats.lastApplied.join(" + ")),
            hint(data.stats.lastDemoted.length === 0
                ? "没有层被降级。"
                : `降级为纯规则层的：${data.stats.lastDemoted.join("、")}`),
        ]),
        card("History", "已配置的会话", [
            ...(data.chats.length === 0
                ? [hint("还没有任何会话选过人设。")]
                : data.chats.slice(0, 12).map((item) => ctx.UI.Row({ fillMaxWidth: true, horizontalArrangement: "spaceBetween" }, [
                    ctx.UI.Text({ text: String(item.chatId).slice(0, 8), style: "bodyMedium" }),
                    ctx.UI.Text({
                        text: item.enabled.length === 0 ? "全关" : item.enabled.join("+"),
                        style: "bodyMedium",
                        color: colors.onSurfaceVariant,
                    }),
                ]))),
        ]),
    ]);
    const cardPage = ctx.UI.Column({ spacing: 12, fillMaxWidth: true }, [
        card("Badge", "角色卡预设", [
            hint("Operit1 1.12.x 没有 ToolPkg.callDependency，无法读取当前会话绑定的角色卡。"),
            hint("按会话生效的开关仍在「开关」页，输入区三个开关也照常可用。"),
            ctx.UI.Text({
                text: "此页在 Operit1 适配版中仅作占位。",
                style: "bodyMedium",
                color: colors.onSurfaceVariant,
            }),
        ]),
    ]);
    const body = tab === "stats" ? statsPage : tab === "card" ? cardPage : switchPage;
    return ctx.UI.LazyColumn({ fillMaxSize: true, padding: 16, spacing: 12 }, [
        header,
        body,
        ctx.UI.Text({ text: error, color: colors.error }),
        hint(status),
        ctx.UI.Button({ text: "刷新", onClick: refresh }),
    ]);
}
