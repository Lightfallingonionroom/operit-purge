/**
 * 宿主全局与类型的最小声明。
 *
 * 上游原版把 operit2 的类型放在 `../../o2/plugins/types/`，那个目录只在
 * 作者本机存在。仓库里必须自带一份，否则 `tsc` 找不到宿主类型、整个
 * 源码树编译不出 dist —— 这正是「脱钩」的根因。
 *
 * 只声明插件真正用到的成员，保持宽松（any），避免宿主版本升级时此处成为噪音源。
 */

declare const ToolPkg: any;
declare const Tools: any;

/** 运行在 Android JSCore/QuickJS 里，没有 DOM lib；宿主提供 console。 */
declare const console: {
  log: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
};

declare namespace ToolPkg {
  interface PromptTurn {
    role?: string;
    kind?: string;
    content?: string | null;
    [key: string]: unknown;
  }

  interface InputMenuToggleHookEvent {
    eventPayload?: any;
    [key: string]: unknown;
  }

  interface InputMenuToggleObjectResult {
    toggles: Array<{
      id: string;
      title: string;
      description?: string;
      icon?: string;
      isChecked?: boolean;
    }>;
  }

  interface ChatViewHookEvent {
    eventName?: string;
    eventPayload?: any;
    [key: string]: unknown;
  }

  interface SystemPromptComposeHookEvent {
    event?: string;
    eventName?: string;
    eventPayload?: any;
    [key: string]: unknown;
  }

  interface PromptFinalizeHookEvent {
    event?: string;
    eventName?: string;
    eventPayload?: any;
    [key: string]: unknown;
  }

  type PromptHistoryHookEvent = any;
  type PromptHistoryHookReturn = any;

  interface PromptHookObjectResult {
    systemPrompt?: string;
    preparedHistory?: unknown;
    chatHistory?: unknown;
    [key: string]: unknown;
  }
}
