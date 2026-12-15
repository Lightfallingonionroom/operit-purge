/**
 * 面板与主运行时之间的 IPC 频道名。
 *
 * 单独成文件是为了让 UI 与 main 引用同一份常量 —— 之前两边各写一遍字面量，
 * 改一处忘另一处就会静默失联。
 */
export const IPC_STATE = "com.operit.persona_playground.panel.state";
export const IPC_TOGGLE = "com.operit.persona_playground.panel.toggle";
export const IPC_ENABLE_ALL = "com.operit.persona_playground.panel.enableAll";
export const IPC_CARD_SET = "com.operit.persona_playground.panel.card.set";
export const IPC_CARD_APPLY = "com.operit.persona_playground.panel.card.apply";

/** 面板数据契约。UI 与 main 共用，避免字段名漂移。 */
export interface PanelData {
  chatId: string;
  enabled: string[];
  presets: Array<{ id: string; label: string; summary: string; kind: string; hidden: boolean }>;
  chats: Array<{ chatId: string; enabled: string[]; updatedAt: number }>;
  stats: {
    applyCount: number;
    lastApplyAt: number;
    lastApplied: string[];
    lastDemoted: string[];
    lastInjectedChars: number;
    lastStripped: number;
    lastChatId: string;
    prefillCount: number;
    lastPrefillScore: number;
  };
  cardSelection: string;
  cardEnabled: string[];
}
