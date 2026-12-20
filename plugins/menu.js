const fs = require("fs");
const os = require("os");
const path = require("path");
const moment = require("moment-timezone");
const DB_DIR = path.join(__dirname, "..", "database");
const SETTINGS_FILE = path.join(DB_DIR, "settings.json");
// menu picture; settings.json on existing installs still holds the old default, so that counts as "not customised"
const DEFAULT_IMAGE = "https://files.catbox.moe/akl0sw.jpg";
const OLD_DEFAULT_IMAGE = "https://files.catbox.moe/a6pqf1.jpg";
const VERSION_FILE = path.join(__dirname, "..", "version.json");

const DEFAULT_SETTINGS = {
  botName: "Zev Bot",
  menuImage: DEFAULT_IMAGE,
  owner: "COD-LUCAS"
};

try {
  if (!fs.existsSync(SETTINGS_FILE)) {
    if (!fs.existsSync(DB_DIR)) fs.mkdirSync(DB_DIR, { recursive: true });
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(DEFAULT_SETTINGS, null, 2));
  }
} catch (e) {}

// read per call so .setbotname / .setowner show up without a restart
const loadSettings = () => {
  try { return { ...DEFAULT_SETTINGS, ...JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8")) }; }
  catch (e) { return DEFAULT_SETTINGS; }
};

// A-Z / a-z -> monospace math letters (𝚉𝚎𝚟 𝙱𝚘𝚝); everything else is left as is
function mono(str) {
  return [...String(str)].map(ch => {
    const c = ch.codePointAt(0);
    if (c >= 65 && c <= 90)  return String.fromCodePoint(0x1D670 + c - 65);
    if (c >= 97 && c <= 122) return String.fromCodePoint(0x1D68A + c - 97);
    return ch;
  }).join("");
}

function botVersion() {
  try { return JSON.parse(fs.readFileSync(VERSION_FILE, "utf8")).version || "-"; }
  catch (e) { return "-"; }
}

function formatUptime(seconds) {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (d > 0) return `${d}d ${h}h ${m}m ${s}s`;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

// Built from the plugins the loader already holds (no re-require, so no top-level code re-runs)
// category -> [{ cmds, desc }], one entry per plugin
function buildMenuCache() {
  const categories = {};
  for (const plugin of global.pluginLoader?.plugins || []) {
    if (!plugin.command || plugin === module.exports) continue;
    const raw = (plugin.category || "basic").toUpperCase();
    const category = MERGE[raw] || raw;
    (categories[category] ||= []).push({
      cmds: Array.isArray(plugin.command) ? plugin.command : [plugin.command],
      desc: plugin.desc || plugin.description || "",
    });
  }
  return categories;
}

// few big sections instead of many one-line ones
const MERGE = {
  DOWNLOADER: 'DOWNLOAD', 'ANTI-FUNCTIONS': 'GROUP', APP: 'SETTINGS', STICKER: 'STICKER & CONVERT',
  CONVERTER: 'STICKER & CONVERT', UTILITY: 'TOOLS', MEDIA: 'TOOLS', INFO: 'TOOLS', MISC: 'TOOLS', BASIC: 'TOOLS',
};

const ORDER = ['DOWNLOAD', 'STICKER & CONVERT', 'GROUP', 'TOOLS', 'SETTINGS', 'OWNER'];

module.exports = {
  command: ["menu", "help"],
  category: "misc",

  async execute(sock, m, context) {
    try {
      const prefix = context.prefix || ".";
      const userName = m.pushName ? m.pushName.replace(/[\r\n]+/gm, "") : m.sender.split('@')[0];

      const settings  = loadSettings();
      const botName   = settings.botName;
      const uptime    = formatUptime(process.uptime());
      const CACHED_MENU = buildMenuCache();
      const totalCmds = Object.values(CACHED_MENU).reduce((n, list) => n + list.reduce((k, p) => k + p.cmds.length, 0), 0);

      // ── .help <command>: what one command does ───────────────────
      const ask = (context.args?.[0] || "").replace(/^[.!#/]/, "").toLowerCase();
      if (ask) {
        const p = global.pluginLoader?.map.get(ask);
        const info = p
          ? `*${prefix}${ask}*\n> ${p.desc || p.description || "No description"}` +
            (p.usage ? `\n\n*Usage:* ${p.usage}` : "") +
            ([].concat(p.command).length > 1 ? `\n*Also:* ${[].concat(p.command).filter(c => c !== ask).map(c => prefix + c).join(" ")}` : "")
          : `_No command called ${prefix}${ask}. Send ${prefix}menu to see them all._`;
        return sock.sendMessage(m.chat, { text: info }, { quoted: m });
      }

      // ── Header ────────────────────────────────────────────────────
      const now     = moment().tz("Asia/Kolkata");
      const mode    = (process.env.MODE || "public").toLowerCase();
      const usedMB  = Math.round(process.memoryUsage().rss / 1024 / 1024);
      const totalGB = (os.totalmem() / 1024 / 1024 / 1024).toFixed(0);

      let text = `■━━━━━━━━━━━━━━━━━■\n`;
      text += `      \`${mono(botName)}\`\n`;
      text += `■━━━━━━━━━━━━━━━━━■\n\n`;
      text += `*■ Owner    : ${settings.owner}*\n`;
      text += `*■ User     : ${userName}*\n`;
      text += `*■ Prefix   : ${prefix}*\n`;
      text += `*■ Mode     : ${mode}*\n`;
      text += `*■ Date     : ${now.format("DD/MM/YYYY")}*\n`;
      text += `*■ Time     : ${now.format("hh:mm:ss A")}*\n`;
      text += `*■ Uptime   : ${uptime}*\n`;
      text += `*■ RAM      : ${usedMB} MB / ${totalGB} GB*\n`;
      text += `*■ Platform : ${os.platform() === "linux" ? "Linux" : os.platform()}*\n`;
      text += `*■ Version  : ${botVersion()}*\n`;
      text += `*■ Cmds     : ${totalCmds}*\n`;
      text += `■━━━━━━━━━━━━━━━━━■\n\n`;

      // owner-only sections stay out of everyone else's menu
      const hidden = context.isOwner ? [] : ["OWNER", "SETTINGS"];
      const cats = Object.keys(CACHED_MENU).filter(c => !hidden.includes(c))
        .sort((a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99) || a.localeCompare(b));
      for (const cat of cats) {
        const cmds = [...new Set(CACHED_MENU[cat].flatMap(p => p.cmds))].sort();
        // section title in monospace, one command per line with ■
        text += `\`${cat}\`\n`;
        text += cmds.map(c => `■ ${prefix}${c}`).join("\n") + `\n\n`;
      }
      text += `_Type ${prefix}help song to see how a command works._\n`;
      text += `_Paste any Instagram, YouTube, TikTok, Facebook, X or Pinterest link and I'll download it._`;

      // ── Image ─────────────────────────────────────────────────────
      const imageUrl = (!settings.menuImage || settings.menuImage === OLD_DEFAULT_IMAGE) ? DEFAULT_IMAGE : settings.menuImage;
      let imageBuffer;

      if (imageUrl && imageUrl.startsWith('http')) {
        try {
          const axios = require('axios');
          const response = await axios.get(imageUrl, { responseType: 'arraybuffer', timeout: 10000 });
          imageBuffer = Buffer.from(response.data);
        } catch (e) {
          imageBuffer = { url: DEFAULT_IMAGE };
        }
      } else {
        imageBuffer = { url: DEFAULT_IMAGE };
      }

      await sock.sendMessage(m.chat, { image: imageBuffer, caption: text }, { quoted: m });

    } catch (e) {
      console.error("Menu error:", e);
      await m.reply("_Failed to load menu_");
    }
  }
};