/**
 * 旧配置迁移测试：新包目录为空时，从旧包目录搬配置。
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "migrate-"));
const OLD_DIR = path.join(TMP, "com.operit.dsh_purge");
const NEW_DIR = path.join(TMP, "com.operit.persona_playground");
fs.mkdirSync(OLD_DIR, { recursive: true });
fs.mkdirSync(NEW_DIR, { recursive: true });

// 旧包留下的配置：会话 X 开了 zfx + purge
const legacy = {
  chats: {
    "chat-alpha": { enabled: ["zfx", "purge"], updatedAt: 1732700000000 },
    "chat-beta": { enabled: ["lcs", "fujiang"], updatedAt: 1732700001000 },
  },
  cards: {},
  _v: 1,
};
fs.writeFileSync(path.join(OLD_DIR, "purge_bindings.json"), JSON.stringify(legacy), "utf8");

// 打桩：getConfigDir 指向新目录，Files 读写走真实 fs
global.ToolPkg = { getConfigDir: () => NEW_DIR };
global.Tools = {
  Files: {
    read: async (p) => {
      if (!fs.existsSync(p)) throw new Error("ENOENT");
      return { content: fs.readFileSync(p, "utf8") };
    },
    write: async (p, c) => { fs.writeFileSync(p, c, "utf8"); return true; },
    move: async (a, b) => { fs.renameSync(a, b); return true; },
    delete: async (p) => { try { fs.unlinkSync(p); } catch (_) {} return true; },
  },
};

const S = require("/home/work/ad/repo/operit-purge-main/dist/state.js");

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log("  PASS", name); }
  else { fail++; console.log("  FAIL", name, extra === undefined ? "" : " → " + extra); }
}

(async () => {
  console.log("=== 迁移前 ===");
  console.log("  旧目录:", fs.readdirSync(OLD_DIR));
  console.log("  新目录:", fs.readdirSync(NEW_DIR));

  const ids = await S.readChat("chat-alpha", ["zfx", "lcs", "purge", "fujiang"]);
  console.log("\n=== 读 chat-alpha ===");
  console.log("  enabled =", JSON.stringify(ids));
  check("从旧配置读到 zfx+purge", JSON.stringify(ids) === '["zfx","purge"]');

  const ids2 = await S.readChat("chat-beta", ["zfx", "lcs", "purge", "fujiang"]);
  check("chat-beta 读到 lcs+fujiang", JSON.stringify(ids2) === '["lcs","fujiang"]');

  console.log("\n=== 迁移后 ===");
  const newFiles = fs.readdirSync(NEW_DIR);
  console.log("  新目录:", newFiles);
  check("配置已搬到新目录", newFiles.includes("purge_bindings.json"));

  if (newFiles.includes("purge_bindings.json")) {
    const written = JSON.parse(fs.readFileSync(path.join(NEW_DIR, "purge_bindings.json"), "utf8"));
    check("新文件含 chat-alpha", "chat-alpha" in written.chats);
    check("新文件含 chat-beta", "chat-beta" in written.chats);
  }

  console.log("\n=== 幂等：再读一次不重复迁移 ===");
  const again = await S.readChat("chat-alpha", ["zfx", "lcs", "purge", "fujiang"]);
  check("二次读取结果一致", JSON.stringify(again) === '["zfx","purge"]');

  console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
  fs.rmSync(TMP, { recursive: true, force: true });
  process.exit(fail === 0 ? 0 : 1);
})();