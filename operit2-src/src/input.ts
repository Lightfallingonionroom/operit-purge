/**
 * 输入侧残留清理。
 *
 * 1.3.2 曾用 registerPromptInputHook 把「本轮执行约定」追加到用户消息末尾。
 * 宿主的 PROMPT_INPUT 返回值会被当成用户输入正文，落库并显示在聊天气泡里 ——
 * 用户看到的就是一段 HTML 注释 + 约定文本，很难看，也污染历史。
 *
 * 1.3.3 起约定改由系统提示词尾块承载（rewrite.ts 的 TAIL_BLOCK），输入侧只保留
 * 清理能力：把历史消息里残留的标记段剥掉，旧会话回放时不再出现那段文本。
 *
 * 标记成对：剥除时要求开闭标记都在，不闭合不误删。
 */

export const INPUT_MARK_OPEN = "<!--[persona:input]-->";
export const INPUT_MARK_CLOSE = "<!--[/persona:input]-->";

/** 文本里是否已带残留约定标记。 */
export function hasInputReminder(text: string): boolean {
  return typeof text === "string" && text.includes(INPUT_MARK_OPEN);
}

/**
 * 从单条文本里抠掉一对标记之间的内容。
 *
 * 约定当时是追加在 processedInput 末尾，宿主随后可能又往后面拼了附件占位符
 * （形如 `<workspace_attachment>…</workspace_attachment>`），所以标记前后都可能
 * 还有正文。两边都有内容时用空格接回去（宿主自己的附件分隔符就是空格）；
 * 只剩一边时直接返回那一边。
 */
export function stripInputReminder(text: string): string {
  let out = typeof text === "string" ? text : "";
  let guard = 0;
  while (guard < 16) {
    guard += 1;
    const open = out.indexOf(INPUT_MARK_OPEN);
    if (open < 0) break;
    const close = out.indexOf(INPUT_MARK_CLOSE, open);
    if (close < 0) break;
    const before = out.slice(0, open).replace(/\s+$/, "");
    const after = out.slice(close + INPUT_MARK_CLOSE.length).replace(/^\s+/, "");
    if (before === "") out = after;
    else if (after === "") out = before;
    else out = before + " " + after;
  }
  return out;
}

/**
 * 剥掉历史里所有 USER 轮次残留的约定。
 *
 * 为什么全剥：约定已经挪进系统提示词尾块，历史里再留一份既吃 token 又稀释权重。
 * 返回 null 表示无需改动。
 */
export function stripInputReminders<T extends { kind?: string; content?: string }>(
  turns: T[]
): T[] | null {
  if (!Array.isArray(turns) || turns.length === 0) return null;

  let changed = false;
  const out = turns.map((turn) => {
    if (!turn || turn.kind !== "USER") return turn;
    const content = typeof turn.content === "string" ? turn.content : "";
    if (!hasInputReminder(content)) return turn;
    const cleaned = stripInputReminder(content);
    if (cleaned === content) return turn;
    changed = true;
    return { ...turn, content: cleaned };
  });

  return changed ? out : null;
}
