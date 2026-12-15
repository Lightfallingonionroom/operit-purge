"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.IPC_CARD_APPLY = exports.IPC_CARD_SET = exports.IPC_ENABLE_ALL = exports.IPC_TOGGLE = exports.IPC_STATE = void 0;
/**
 * 面板与主运行时之间的 IPC 频道名。
 *
 * 单独成文件是为了让 UI 与 main 引用同一份常量 —— 之前两边各写一遍字面量，
 * 改一处忘另一处就会静默失联。
 */
exports.IPC_STATE = "com.operit.persona_playground.panel.state";
exports.IPC_TOGGLE = "com.operit.persona_playground.panel.toggle";
exports.IPC_ENABLE_ALL = "com.operit.persona_playground.panel.enableAll";
exports.IPC_CARD_SET = "com.operit.persona_playground.panel.card.set";
exports.IPC_CARD_APPLY = "com.operit.persona_playground.panel.card.apply";
