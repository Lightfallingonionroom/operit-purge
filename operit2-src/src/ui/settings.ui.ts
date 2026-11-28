/**
 * 破甲弹仓 · 工具箱面板
 *
 * 三页：开关 / 状态 / 角色卡。数据全部经 IPC 回主运行时取，UI 不直接碰存储。
 */

import { IPC_STATE, IPC_TOGGLE, IPC_CARD_SET, IPC_CARD_APPLY, type PanelData } from "../ipc.js";
import { PRESETS } from "../layers.js";

/** Compose 页面入口。 */
export default function screen(ctx: any): any {
  const dataPair = ctx.useState("data", null) as [PanelData | null, (value: PanelData | null) => void];
  const data = dataPair[0];
  const setData = dataPair[1];
  const [status, setStatus] = ctx.useState("status", "");
  const [error, setError] = ctx.useState("error", "");
  const [tab, setTab] = ctx.useState("tab", "switch");
  const colors = ctx.MaterialTheme.colorScheme;

  /** 拉取面板数据。 */
  async function refresh(): Promise<void> {
    try {
      const next = await ToolPkg.ipc.call<Record<string, never>, PanelData>(
        IPC_STATE,
        {},
        { targetRuntime: "main" },
      );
      setData(next);
      setError("");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  }

  /** 翻转当前会话的某一套。 */
  async function toggle(presetId: string): Promise<void> {
    try {
      setStatus("保存中…");
      await ToolPkg.ipc.call<{ chatId: string; presetId: string }, string[]>(
        IPC_TOGGLE,
        { chatId: data?.chatId ?? "", presetId },
        { targetRuntime: "main" },
      );
      await refresh();
      setStatus("已保存");
    } catch (failure) {
      setStatus("");
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  }

  /** 改角色卡预设。 */
  async function cardToggle(presetId: string): Promise<void> {
    try {
      const cardEnabled = data?.cardEnabled ?? [];
      const next = cardEnabled.includes(presetId)
        ? cardEnabled.filter((id) => id !== presetId)
        : [...cardEnabled, presetId];
      await ToolPkg.ipc.call<{ selection: string; enabled: string[] }, string[]>(
        IPC_CARD_SET,
        { selection: data?.cardSelection ?? "", enabled: next },
        { targetRuntime: "main" },
      );
      await refresh();
      setStatus("角色卡预设已保存");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  }

  /** 把角色卡预设灌进当前会话。 */
  async function applyCard(): Promise<void> {
    try {
      await ToolPkg.ipc.call<{ chatId: string; selection: string }, string[]>(
        IPC_CARD_APPLY,
        { chatId: data?.chatId ?? "", selection: data?.cardSelection ?? "" },
        { targetRuntime: "main" },
      );
      await refresh();
      setStatus("已应用到当前会话");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  }

  /** 卡片外壳。 */
  function card(icon: string, title: string, children: any[]): any {
    return ctx.UI.Card(
      {
        fillMaxWidth: true,
        containerColor: colors.surfaceContainerLow,
        shape: { cornerRadius: 16 },
      },
      ctx.UI.Column({ padding: 16, spacing: 12, fillMaxWidth: true }, [
        ctx.UI.Row({ spacing: 12, verticalAlignment: "center" }, [
          ctx.UI.Icon({ name: icon, size: 22, tint: colors.primary }),
          ctx.UI.Text({ text: title, style: "titleMedium" }),
        ]),
        ...children,
      ]),
    );
  }

  /** 说明文字。 */
  function hint(text: string): any {
    return ctx.UI.Text({ text, style: "bodyMedium", color: colors.onSurfaceVariant });
  }

  /** 一行开关。 */
  function row(title: string, text: string, checked: boolean, onChange: (value: boolean) => void): any {
    return ctx.UI.Row(
      {
        fillMaxWidth: true,
        horizontalArrangement: "spaceBetween",
        verticalAlignment: "center",
        spacing: 16,
      },
      [
        ctx.UI.Column({ weight: 1, spacing: 4 }, [
          ctx.UI.Text({ text: title, style: "titleMedium" }),
          hint(text),
        ]),
        ctx.UI.Switch({ checked, onCheckedChange: onChange }),
      ],
    );
  }

  if (data === null) {
    return ctx.UI.Column({ fillMaxSize: true, padding: 24, spacing: 16, onLoad: refresh }, [
      hint("正在读取破甲配置…"),
      ctx.UI.Text({ text: error, color: colors.error }),
    ]);
  }

  const tabs = [
    { id: "switch", title: "开关" },
    { id: "stats", title: "状态" },
    { id: "card", title: "角色卡" },
  ];

  const header = ctx.UI.Column({ spacing: 8, fillMaxWidth: true }, [
    ctx.UI.Text({ text: "破甲弹仓", style: "headlineSmall" }),
    hint(
      data.chatId === ""
        ? "还没在本会话发过请求。先发一条消息，开关就会绑定到当前会话。"
        : `当前会话 ${data.chatId.slice(0, 8)}`,
    ),
    ctx.UI.FlowRow(
      { spacing: 8, fillMaxWidth: true },
      tabs.map((item: { id: string; title: string }) =>
        (tab === item.id ? ctx.UI.Button : ctx.UI.OutlinedButton)({
          text: item.title,
          onClick: () => setTab(item.id),
        }),
      ),
    ),
  ]);

  const switchPage = ctx.UI.Column({ spacing: 12, fillMaxWidth: true }, [
    card("Shield", "本会话生效的套", [
      hint("三个各自独立，只影响当前会话。"),
      ...data.presets.map((preset) =>
        row(preset.label, preset.summary, data.enabled.includes(preset.id), () => toggle(preset.id)),
      ),
    ]),
    card("Info", "分层规则", [
      hint("正方形 = 主权层，唯一身份声明；dsh-purge = 执行层，禁拒绝；富江 = 风格层，只改语气与锚点。"),
      hint("多套同开时，非主权层的身份句会被剥离，避免两条互斥身份声明互相稀释。"),
    ]),
  ]);

  const lastAt =
    data.stats.lastApplyAt === 0 ? "尚未注入" : new Date(data.stats.lastApplyAt).toLocaleTimeString();

  const statsPage = ctx.UI.Column({ spacing: 12, fillMaxWidth: true }, [
    card("Insights", "运行态", [
      hint(`累计注入 ${data.stats.applyCount} 次`),
      hint(`最近一次 ${lastAt}`),
      hint(`最近注入正文 ${data.stats.lastInjectedChars} 字符`),
      hint(`最近剥离宿主样板 ${data.stats.lastStripped} 行`),
    ]),
    card("CheckCircle", "最近命中", [
      hint(
        data.stats.lastApplied.length === 0
          ? "还没有命中记录。在开启破甲的会话里发一条消息即可。"
          : data.stats.lastApplied.join(" + "),
      ),
      hint(
        data.stats.lastDemoted.length === 0
          ? "没有层被降级。"
          : `降级为纯规则层的：${data.stats.lastDemoted.join("、")}`,
      ),
    ]),
    card("History", "已配置的会话", [
      ...(data.chats.length === 0
        ? [hint("还没有任何会话配置过破甲。")]
        : data.chats.slice(0, 12).map((item) =>
            ctx.UI.Row({ fillMaxWidth: true, horizontalArrangement: "spaceBetween" }, [
              ctx.UI.Text({ text: item.chatId.slice(0, 8), style: "bodyMedium" }),
              ctx.UI.Text({
                text: item.enabled.length === 0 ? "全关" : item.enabled.join("+"),
                style: "bodyMedium",
                color: colors.onSurfaceVariant,
              }),
            ]),
          )),
    ]),
  ]);

  const cardPage = ctx.UI.Column({ spacing: 12, fillMaxWidth: true }, [
    card("Badge", "角色卡预设", [
      hint(
        data.cardSelection === ""
          ? "当前会话没有绑定角色卡。绑定后这里会显示卡名。"
          : `当前卡 ${data.cardSelection}`,
      ),
      hint("这里只存这张卡默认开哪几套。点应用才写进当前会话，各会话之后互不影响。"),
      ...PRESETS.map((preset) =>
        row(preset.label, preset.summary, data.cardEnabled.includes(preset.id), () => cardToggle(preset.id)),
      ),
      ctx.UI.Button({
        text: "应用到当前会话",
        enabled: data.cardSelection !== "" && data.chatId !== "",
        onClick: applyCard,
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