#!/usr/bin/env node
/**
 * 佩洛洛妙妙屋 (Peroro-menu) 日常维护自动化工具（Node.js 20+ 零第三方依赖）
 *
 * 用法速览：
 *   node scripts/maintain.mjs check [--ci]                       # 体检校验 JSON / 标签 / 学院归属 / 头像资源 / 页面脚本
 *   node scripts/maintain.mjs fix                                # 自动清洗全角标点、多余空格、空皮残留标签并格式化
 *   node scripts/maintain.mjs add-kivo <ID...> [--school "学院"] # 从 KivoWiki 自动抓取新角色信息与立绘头像并写入数据
 *   node scripts/maintain.mjs swap "原角色" "目标空皮角色"        # 安全换皮（迁移 XP/雷区/长度/倾向，锁死各自学院与头像）
 *   node scripts/maintain.mjs vacate "角色名"                    # 一键下皮重置为空皮状态
 *   node scripts/maintain.mjs compress-avatars [--max 240]       # (Windows) 批量压缩超尺寸 PNG 角色头像，降低流量消耗
 */

import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const INDEX_DIR = path.join(REPO_ROOT, "index");
const DATA_PATH = path.join(INDEX_DIR, "data.json");
const CHAR_PATH = path.join(INDEX_DIR, "characters.json");
const AVATARS_DIR = path.join(INDEX_DIR, "assets", "avatars");

const VALID_LENGTHS = new Set(["句", "段", "长段", "屏"]);
const VALID_TENDENCIES = new Set([
  "待定",
  "主动",
  "被动",
  "皆可",
  "皆可(偏主动)",
  "皆可(偏被动)",
  "皆可 (偏主动)",
  "皆可 (偏被动)",
]);
const VALID_CONTENTS = new Set(["有粮", "无粮", "隐藏"]);

const SECTION_PREFIX_MAP = {
  "=== SRT ===": ["SRT"],
  "=== 七囚人 ===": ["七囚人"],
  "=== 其他 ===": ["什亭之匣", "克罗诺斯", "其他", "未知", "联邦学生会"],
  "=== 十字神名 ===": ["十字神明"],
  "=== 千年科技学院 ===": ["千年"],
  "=== 圣三一 ===": ["圣三一"],
  "=== 山海经 ===": ["山海经"],
  "=== 格黑娜 ===": ["格黑娜"],
  "=== 海兰德铁道学院 ===": ["海兰德"],
  "=== 奥德赛海洋学校 ===": ["奥德赛"],
  "=== 狂猎艺术学院 ===": ["狂猎"],
  "=== 瓦尔基里 ===": ["瓦尔基里"],
  "=== 百鬼夜行 ===": ["百鬼夜行"],
  "=== 联邦学生会 ===": ["联邦学生会"],
  "=== 赤冬 ===": ["赤冬"],
  "=== 阿拜多斯 ===": ["阿拜多斯"],
  "=== 阿里乌斯 ===": ["阿里乌斯"],
};

// KivoWiki school ID -> 默认分区与学院前缀映射
const KIVO_SCHOOL_MAP = {
  1: { section: "=== 阿拜多斯 ===", school: "阿拜多斯" },
  2: { section: "=== 圣三一 ===", school: "圣三一" },
  3: { section: "=== 格黑娜 ===", school: "格黑娜" },
  4: { section: "=== 千年科技学院 ===", school: "千年" },
  5: { section: "=== 赤冬 ===", school: "赤冬" },
  6: { section: "=== 百鬼夜行 ===", school: "百鬼夜行" },
  7: { section: "=== 山海经 ===", school: "山海经" },
  8: { section: "=== 瓦尔基里 ===", school: "瓦尔基里" },
  9: { section: "=== 阿里乌斯 ===", school: "阿里乌斯" },
  10: { section: "=== SRT ===", school: "SRT" },
  14: { section: "=== 狂猎艺术学院 ===", school: "狂猎" },
  15: { section: "=== 奥德赛海洋学校 ===", school: "奥德赛海洋学校" },
  23: { section: "=== 海兰德铁道学院 ===", school: "海兰德" },
  24: { section: "=== 七囚人 ===", school: "七囚人" },
};

function resolveAvatarRelPath(raw) {
  if (!raw) return "";
  const s = String(raw).trim();
  if (!s) return "";
  if (/^(https?:)?\/\//.test(s)) return s;
  if (s.startsWith("assets/")) return s;
  if (/^\d+$/.test(s)) return `assets/avatars/${s}.webp`;
  return `assets/avatars/${s}`;
}

function hasBalancedParens(str) {
  let depth = 0;
  for (const ch of str) {
    if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

// 扫描原始 JSON 文本中 "database" 顶层是否存在重复角色键（防止 JSON.parse 静默吞掉前一条）
function findDuplicateDatabaseKeys(rawJsonText) {
  const dbIdx = rawJsonText.indexOf('"database"');
  if (dbIdx === -1) return [];
  const sub = rawJsonText.slice(dbIdx);
  const seen = new Set();
  const dups = [];
  // 匹配 4 空格缩进的角色键行
  const re = /^[ ]{4}"((?:[^"\\]|\\.)*)"\s*:\s*\{/gm;
  let m;
  while ((m = re.exec(sub)) !== null) {
    const key = JSON.parse(`"${m[1]}"`);
    if (seen.has(key)) dups.push(key);
    seen.add(key);
  }
  return dups;
}

function runCheck({ ci = false } = {}) {
  const errors = [];
  const warnings = [];

  if (!fs.existsSync(DATA_PATH)) {
    errors.push("缺少核心数据文件 index/data.json");
  }
  if (!fs.existsSync(CHAR_PATH)) {
    errors.push("缺少角色档案字典文件 index/characters.json");
  }
  if (errors.length) return finishReport({ errors, warnings, stats: null, ci });

  let rawDataText = "";
  let data = null;
  let charMeta = null;

  try {
    rawDataText = fs.readFileSync(DATA_PATH, "utf8");
    data = JSON.parse(rawDataText);
  } catch (e) {
    errors.push(`index/data.json JSON 语法解析失败：${e.message}`);
  }

  try {
    charMeta = JSON.parse(fs.readFileSync(CHAR_PATH, "utf8"));
  } catch (e) {
    errors.push(`index/characters.json JSON 语法解析失败：${e.message}`);
  }

  if (errors.length) return finishReport({ errors, warnings, stats: null, ci });

  const dupKeys = findDuplicateDatabaseKeys(rawDataText);
  for (const dk of dupKeys) {
    errors.push(`data.json 中存在重复的角色键名：「${dk}」（会导致前一条数据被静默覆盖）`);
  }

  // 校验 wishData
  if (!Array.isArray(data.wishData)) {
    errors.push("data.json 顶层缺少 wishData 数组");
  } else {
    data.wishData.forEach((w, idx) => {
      if (!w || typeof w.text !== "string" || !w.text.trim()) {
        errors.push(`wishData 第 ${idx + 1} 条缺少有效的愿望内容 (text)`);
      }
      if (!w || typeof w.author !== "string" || !w.author.trim()) {
        errors.push(`wishData 第 ${idx + 1} 条缺少有效的许愿人署名 (author)`);
      }
    });
  }

  // 校验 database
  let total = 0;
  let free = 0;
  let occupied = 0;
  let curSection = "";

  const db = data.database || {};
  for (const [key, item] of Object.entries(db)) {
    if (!key || !key.trim()) {
      errors.push(`data.json 存在空白角色键名 (${JSON.stringify(key)})，请运行 node scripts/maintain.mjs fix 清理`);
      continue;
    }
    if (key !== key.trim()) {
      errors.push(`角色键名「${key}」首尾含有多余空格，会导致头像或搜索匹配异常`);
    }
    if (!item || typeof item !== "object") {
      errors.push(`角色「${key}」的数据结构不是有效对象`);
      continue;
    }

    const tags = item.tags || {};
    if (tags.school === "分割线" || tags.content === "隐藏") {
      curSection = key;
      continue;
    }

    total++;
    const desc = String(item.desc || "");
    const isUnoccupied = desc.includes("状态: 未被占用");
    if (isUnoccupied) free++;
    else occupied++;

    const school = String(tags.school || "");
    const length = String(tags.length || "");
    const tendency = String(tags.tendency || "");
    const content = String(tags.content || "");

    if (!school) {
      errors.push(`角色「${key}」缺少 tags.school（所属学院）`);
    } else {
      if (/[（），；／]/.test(school)) {
        errors.push(`角色「${key}」的 tags.school「${school}」包含全角括号或标点`);
      }
      if (!hasBalancedParens(school)) {
        errors.push(`角色「${key}」的 tags.school「${school}」括号不闭合或有多余括号`);
      }
      if (school.includes("格黑那")) {
        errors.push(`角色「${key}」的 tags.school 存在错别字「${school}」（应为「格黑娜」）`);
      }
      const allowedPrefixes = SECTION_PREFIX_MAP[curSection];
      if (allowedPrefixes && !allowedPrefixes.some((p) => school.startsWith(p))) {
        errors.push(
          `角色「${key}」位于分区 ${curSection}，但 tags.school 却是「${school}」（疑似换皮粘贴时误覆盖了学院！）`
        );
      }
      const canonicalSchool = charMeta[key.trim()]?.school;
      if (canonicalSchool && canonicalSchool !== school) {
        warnings.push(
          `角色「${key}」当前 tags.school 为「${school}」，与 characters.json 登记的原始学院「${canonicalSchool}」不一致`
        );
      }
    }

    // 校验 length
    if (!length) {
      errors.push(`角色「${key}」缺少 tags.length`);
    } else if (length !== "待定") {
      if (/[，、／\s]/.test(length)) {
        errors.push(`角色「${key}」的 tags.length「${length}」分隔符不规范（请使用半角斜杠 /，如 句/段）`);
      } else {
        const parts = length.split("/");
        for (const p of parts) {
          if (!VALID_LENGTHS.has(p)) {
            errors.push(`角色「${key}」的 tags.length 包含未知选项「${p}」（允许值：句/段/长段/屏 或 待定）`);
          }
        }
      }
    }

    // 校验 tendency
    if (!tendency) {
      errors.push(`角色「${key}」缺少 tags.tendency`);
    } else if (!VALID_TENDENCIES.has(tendency)) {
      errors.push(`角色「${key}」的 tags.tendency 值「${tendency}」不在标准范围内`);
    }

    // 校验 content
    if (!content || !VALID_CONTENTS.has(content)) {
      errors.push(`角色「${key}」的 tags.content 值「${content}」非法（应为 有粮 或 无粮）`);
    }

    // 状态与标签一致性检查
    if (isUnoccupied && (length !== "待定" || tendency !== "待定")) {
      warnings.push(`空皮角色「${key}」状态为未被占用，但 length/tendency 未重置为「待定」（当前：${length} / ${tendency}）`);
    }
    if (!isUnoccupied && (length === "待定" || tendency === "待定")) {
      warnings.push(`已入驻角色「${key}」的 length 或 tendency 仍为「待定」`);
    }
    if (!isUnoccupied && !desc.trim()) {
      errors.push(`已入驻角色「${key}」的 desc 描述为空`);
    }

    // 校验头像资源文件是否存在
    const rawAvatar = item.avatar || charMeta[key.trim()]?.avatar || "";
    if (!rawAvatar) {
      warnings.push(`角色「${key}」尚未配置专属头像，网页将使用佩洛洛默认图标`);
    } else {
      const rel = resolveAvatarRelPath(rawAvatar);
      if (!/^(https?:)?\/\//.test(rel)) {
        const abs = path.join(INDEX_DIR, rel);
        if (!fs.existsSync(abs)) {
          errors.push(`角色「${key}」引用的头像文件不存在：index/${rel}`);
        }
      }
    }
  }

  // 校验所有学院校徽图片是否存在
  const requiredSchools = [
    "ABYDOS", "ARIUS", "ETC", "GEHENNA", "HIGHLANDER", "HYAKKIYAKO",
    "MILLENNIUM", "ODYSSEY", "REDWINTER", "SHANHAIJING", "SRT", "TRINITY", "VALKYRIE", "WILDHUNT",
  ];
  for (const code of requiredSchools) {
    const p = path.join(INDEX_DIR, "assets", `school_${code}.png`);
    if (!fs.existsSync(p)) {
      errors.push(`缺少学院校徽图片：index/assets/school_${code}.png`);
    }
  }

  // 校验页面内联 JS 语法是否合法
  for (const htmlFile of ["index.html", "admin.html"]) {
    const hp = path.join(INDEX_DIR, htmlFile);
    if (!fs.existsSync(hp)) continue;
    const html = fs.readFileSync(hp, "utf8");
    const blocks = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
    blocks.forEach((m, idx) => {
      if (!m[1].trim()) return;
      try {
        new vm.Script(m[1], { filename: `${htmlFile}#script${idx + 1}` });
      } catch (e) {
        errors.push(`网页 ${htmlFile} 内联脚本语法错误：${e.message}`);
      }
    });
  }

  return finishReport({
    errors,
    warnings,
    stats: { total, occupied, free, wishes: data.wishData.length },
    ci,
  });
}

function finishReport({ errors, warnings, stats, ci }) {
  console.log("=== 佩洛洛菜单 · 数据与资源体检报告 ===");
  if (stats) {
    console.log(
      `收录角色：${stats.total} 名 | 已入驻：${stats.occupied} 名 | 可认领空皮：${stats.free} 名 | 许愿墙：${stats.wishes} 条`
    );
  }
  if (warnings.length > 0) {
    console.log(`\n[提示警告 ${warnings.length} 项]`);
    warnings.forEach((w) => console.log(`  ⚠ ${w}`));
  }
  if (errors.length > 0) {
    console.error(`\n[错误阻断 ${errors.length} 项]`);
    errors.forEach((e) => console.error(`  ✖ ${e}`));
  } else {
    console.log("\n✓ 所有必检项全部通过！JSON 语法、学院归属、标签格式与本地图片资源均正常。");
  }

  if (ci && process.env.GITHUB_STEP_SUMMARY) {
    const lines = [
      "## 🐥 佩洛洛菜单 · PR 自动体检报告",
      "",
    ];
    if (stats) {
      lines.push(
        "| 收录总人数 | 已入驻角色 | 可认领空皮 | 许愿墙条目 | 体检结果 |",
        "| :---: | :---: | :---: | :---: | :---: |",
        `| **${stats.total}** | **${stats.occupied}** | **${stats.free}** | **${stats.wishes}** | ${
          errors.length === 0 ? "✅ **通过**" : `❌ **发现 ${errors.length} 个错误**`
        } |`,
        ""
      );
    }
    if (errors.length > 0) {
      lines.push("### ❌ 必须修复的错误", "");
      errors.forEach((e) => lines.push(`- ${e}`));
      lines.push("");
    }
    if (warnings.length > 0) {
      lines.push("### ⚠️ 提示与建议（不阻断合并）", "");
      warnings.forEach((w) => lines.push(`- ${w}`));
      lines.push("");
    }
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n", "utf8");
  }

  if (errors.length > 0) process.exit(1);
}

function normalizeSchoolValue(raw) {
  let s = String(raw || "")
    .trim()
    .replace(/（/g, "(")
    .replace(/）/g, ")")
    .replace(/\(\(+/g, "(")
    .replace(/\)\)+/g, ")")
    .replace(/^格黑那/, "格黑娜");
  return s;
}

function normalizeDescText(desc, isUnoccupied) {
  if (isUnoccupied) return "目前无人认领\n状态: 未被占用";
  return String(desc || "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => {
      if (/^(xp|雷区)[:：]/i.test(line.trim())) {
        return line
          .trim()
          .replace(/^xp[:：]\s*/i, "XP:")
          .replace(/^雷区[:：]\s*/i, "雷区:")
          .replace(/，/g, ",");
      }
      return line.trim();
    })
    .filter(Boolean)
    .join("\n");
}

function runFix() {
  const data = JSON.parse(fs.readFileSync(DATA_PATH, "utf8"));
  const charMeta = fs.existsSync(CHAR_PATH)
    ? JSON.parse(fs.readFileSync(CHAR_PATH, "utf8"))
    : {};

  const fixedDb = {};
  let fixCount = 0;

  for (const [rawKey, rawItem] of Object.entries(data.database || {})) {
    const key = rawKey.trim();
    if (!key) {
      fixCount++;
      continue;
    }
    if (key !== rawKey) fixCount++;

    const item = JSON.parse(JSON.stringify(rawItem));
    if (item.tags?.school === "分割线" || item.tags?.content === "隐藏") {
      fixedDb[key] = item;
      continue;
    }

    const isUnoccupied = Boolean(item.desc && item.desc.includes("状态: 未被占用"));
    const newDesc = normalizeDescText(item.desc, isUnoccupied);
    if (newDesc !== item.desc) {
      item.desc = newDesc;
      fixCount++;
    }

    if (item.tags) {
      const normSchool = normalizeSchoolValue(item.tags.school);
      if (normSchool !== item.tags.school) {
        item.tags.school = normSchool;
        fixCount++;
      }
      if (isUnoccupied) {
        if (item.tags.length !== "待定") {
          item.tags.length = "待定";
          fixCount++;
        }
        if (item.tags.tendency !== "待定") {
          item.tags.tendency = "待定";
          fixCount++;
        }
        if (!item.tags.content) {
          item.tags.content = "无粮";
          fixCount++;
        }
      } else if (item.tags.length && item.tags.length !== "待定") {
        const normLen = item.tags.length
          .split(/[\/／、,，\s]+/)
          .map((s) => s.trim())
          .filter(Boolean)
          .join("/");
        if (normLen !== item.tags.length) {
          item.tags.length = normLen;
          fixCount++;
        }
      }
    }

    if (!charMeta[key]) {
      charMeta[key] = {
        avatar: item.avatar || "",
        school: item.tags?.school || "",
        ...(item.aliases ? { aliases: item.aliases } : {}),
      };
      fixCount++;
    }

    fixedDb[key] = item;
  }

  data.database = fixedDb;
  fs.writeFileSync(DATA_PATH, JSON.stringify(data, null, 2) + "\n", "utf8");
  fs.writeFileSync(CHAR_PATH, JSON.stringify(charMeta, null, 2) + "\n", "utf8");
  console.log(`✓ 自动清洗与格式化完成（共修正 ${fixCount} 处细节），正在复检...`);
  runCheck();
}

function resizePngOnWindows(srcPath, destPath, maxSide = 240) {
  if (process.platform !== "win32") {
    if (srcPath !== destPath) fs.copyFileSync(srcPath, destPath);
    return false;
  }
  const psScript = `
Add-Type -AssemblyName System.Drawing
$src = [System.Drawing.Image]::FromFile($args[0])
$max = [int]$args[2]
if ($src.Width -le $max -and $src.Height -le $max) {
  $src.Dispose()
  if ($args[0] -ne $args[1]) { Copy-Item -Force $args[0] $args[1] }
  Write-Output "KEPT"
  exit 0
}
$ratio = [Math]::Min($max / [double]$src.Width, $max / [double]$src.Height)
$w = [Math]::Max(1, [int][Math]::Round($src.Width * $ratio))
$h = [Math]::Max(1, [int][Math]::Round($src.Height * $ratio))
$bmp = New-Object System.Drawing.Bitmap($w, $h)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
$g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
$g.DrawImage($src, 0, 0, $w, $h)
$g.Dispose()
$src.Dispose()
$tmp = $args[1] + ".tmp.png"
$bmp.Save($tmp, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
Move-Item -Force $tmp $args[1]
Write-Output "RESIZED:$($w)x$($h)"
`;
  try {
    const out = execFileSync(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", psScript, srcPath, destPath, String(maxSide)],
      { encoding: "utf8" }
    ).trim();
    return out.startsWith("RESIZED");
  } catch (e) {
    if (srcPath !== destPath) fs.copyFileSync(srcPath, destPath);
    return false;
  }
}

async function runAddKivo(args) {
  const ids = [];
  let customSchool = "";
  let customName = "";
  let keepRaw = false;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--school" && args[i + 1]) {
      customSchool = args[++i];
    } else if (args[i] === "--name" && args[i + 1]) {
      customName = args[++i];
    } else if (args[i] === "--raw") {
      keepRaw = true;
    } else if (/^\d+$/.test(args[i])) {
      ids.push(Number(args[i]));
    }
  }

  if (ids.length === 0) {
    console.error('用法：node scripts/maintain.mjs add-kivo <KivoWiki角色ID...> [--school "狂猎(艺术评议会)"] [--name "自定义全名"]');
    process.exit(1);
  }

  const data = JSON.parse(fs.readFileSync(DATA_PATH, "utf8"));
  const charMeta = JSON.parse(fs.readFileSync(CHAR_PATH, "utf8"));
  fs.mkdirSync(AVATARS_DIR, { recursive: true });

  for (const id of ids) {
    console.log(`正在从 KivoWiki 查询角色 ID=${id} ...`);
    const res = await fetch(`https://api.kivo.wiki/api/v1/data/students/${id}`);
    if (!res.ok) {
      throw new Error(`KivoWiki API 请求失败 (ID=${id}, HTTP ${res.status})`);
    }
    const payload = await res.json();
    const s = payload.data;
    if (!s) {
      throw new Error(`KivoWiki 未找到 ID=${id} 的学生数据`);
    }

    const fullName =
      customName && ids.length === 1
        ? customName.trim()
        : [s.family_name, s.given_name].map((x) => String(x || "").trim()).filter(Boolean).join(" ");

    if (!fullName) {
      throw new Error(`无法自动拼接角色全名 (ID=${id})，请使用 --name "姓 名" 指定`);
    }

    const mapped = KIVO_SCHOOL_MAP[s.school] || { section: "=== 其他 ===", school: "其他" };
    const finalSchool = customSchool ? normalizeSchoolValue(customSchool) : mapped.school;

    // 选择所属分区标题
    let targetSection = mapped.section;
    for (const [sec, prefixes] of Object.entries(SECTION_PREFIX_MAP)) {
      if (prefixes.some((p) => finalSchool.startsWith(p))) {
        targetSection = sec;
        break;
      }
    }

    // 挑选初始立绘差分图第一张，若无则回退到 avatar
    let imgUrl = "";
    if (Array.isArray(s.gallery)) {
      const spriteGal = s.gallery.find((g) => /立绘/.test(g.title) && Array.isArray(g.images) && g.images.length > 0);
      if (spriteGal) imgUrl = spriteGal.images[0];
      else if (s.gallery[0]?.images?.[0]) imgUrl = s.gallery[0].images[0];
    }
    if (!imgUrl && s.avatar) imgUrl = s.avatar;
    if (imgUrl.startsWith("//")) imgUrl = "https:" + imgUrl;

    let avatarFileName = "";
    if (imgUrl) {
      avatarFileName = `k${id}.png`;
      const tmpDest = path.join(AVATARS_DIR, `k${id}.raw.png`);
      const finalDest = path.join(AVATARS_DIR, avatarFileName);
      const imgRes = await fetch(imgUrl);
      if (!imgRes.ok) throw new Error(`下载角色立绘失败：${imgUrl}`);
      const buf = Buffer.from(await imgRes.arrayBuffer());
      fs.writeFileSync(tmpDest, buf);
      if (keepRaw) {
        fs.renameSync(tmpDest, finalDest);
      } else {
        resizePngOnWindows(tmpDest, finalDest, 240);
        if (fs.existsSync(tmpDest)) fs.unlinkSync(tmpDest);
      }
      const finalSizeKB = (fs.statSync(finalDest).size / 1024).toFixed(1);
      console.log(`  ✓ 已保存头像 index/assets/avatars/${avatarFileName} (${finalSizeKB} KB)`);
    }

    // 自动提取常用音译/外号别名
    const aliasSet = new Set();
    [s.nick_name, s.given_name_zh_tw, s.given_name_cn, s.given_name_en, s.given_name_jp]
      .map((x) => String(x || "").trim())
      .filter((x) => x && x !== s.given_name)
      .forEach((x) => aliasSet.add(x.toLowerCase()));
    const aliasesStr = [...aliasSet].join(" ");

    charMeta[fullName] = {
      avatar: avatarFileName || charMeta[fullName]?.avatar || "",
      school: finalSchool,
      ...(aliasesStr ? { aliases: aliasesStr } : {}),
    };

    const newEntry = {
      desc: "目前无人认领\n状态: 未被占用",
      tags: {
        school: finalSchool,
        length: "待定",
        tendency: "待定",
        content: "无粮",
      },
    };

    if (data.database[fullName]) {
      console.log(`  ℹ 角色「${fullName}」已存在于 data.json，仅更新 characters.json 头像与别名映射`);
    } else {
      // 插入到目标学院分区的末尾（下一个 === 分割线 === 之前）
      const entries = Object.entries(data.database);
      let secIdx = entries.findIndex(([k]) => k === targetSection);
      if (secIdx === -1) {
        entries.push([fullName, newEntry]);
      } else {
        let insertAt = entries.length;
        for (let j = secIdx + 1; j < entries.length; j++) {
          if (entries[j][1]?.tags?.school === "分割线") {
            insertAt = j;
            break;
          }
        }
        entries.splice(insertAt, 0, [fullName, newEntry]);
      }
      data.database = Object.fromEntries(entries);
      console.log(`  ✓ 已将「${fullName}」(${finalSchool}) 插入分区 ${targetSection}`);
    }
  }

  fs.writeFileSync(DATA_PATH, JSON.stringify(data, null, 2) + "\n", "utf8");
  fs.writeFileSync(CHAR_PATH, JSON.stringify(charMeta, null, 2) + "\n", "utf8");
  console.log("\n全部角色处理完成！正在执行自动体检...");
  runCheck();
}

function runSwap(fromName, toName) {
  if (!fromName || !toName) {
    console.error('用法：node scripts/maintain.mjs swap "原角色名" "目标空皮角色名"');
    process.exit(1);
  }
  const data = JSON.parse(fs.readFileSync(DATA_PATH, "utf8"));
  const src = data.database[fromName];
  const dst = data.database[toName];
  if (!src) throw new Error(`未找到原角色：「${fromName}」`);
  if (!dst) throw new Error(`未找到目标角色：「${toName}」`);
  if (src.desc?.includes("状态: 未被占用")) {
    throw new Error(`原角色「${fromName}」当前本身就是空皮，无法迁出`);
  }
  if (!dst.desc?.includes("状态: 未被占用")) {
    throw new Error(`目标角色「${toName}」当前已被占用，如需覆盖请先执行 vacate 下皮`);
  }

  // 仅迁移玩家描述与对戏属性，严格保留各自原有的 school 标签！
  dst.desc = src.desc;
  dst.tags.length = src.tags.length;
  dst.tags.tendency = src.tags.tendency;
  dst.tags.content = src.tags.content;

  src.desc = "目前无人认领\n状态: 未被占用";
  src.tags.length = "待定";
  src.tags.tendency = "待定";
  src.tags.content = "无粮";

  fs.writeFileSync(DATA_PATH, JSON.stringify(data, null, 2) + "\n", "utf8");
  console.log(`✓ 换皮完成：「${fromName}」(${src.tags.school}) → 「${toName}」(${dst.tags.school})，双方学院与头像均保持原样！`);
  runCheck();
}

function runVacate(charName) {
  if (!charName) {
    console.error('用法：node scripts/maintain.mjs vacate "角色名"');
    process.exit(1);
  }
  const data = JSON.parse(fs.readFileSync(DATA_PATH, "utf8"));
  const target = data.database[charName];
  if (!target) throw new Error(`未找到角色：「${charName}」`);
  target.desc = "目前无人认领\n状态: 未被占用";
  target.tags.length = "待定";
  target.tags.tendency = "待定";
  target.tags.content = "无粮";
  fs.writeFileSync(DATA_PATH, JSON.stringify(data, null, 2) + "\n", "utf8");
  console.log(`✓ 已将「${charName}」重置为空皮状态（保留学院：${target.tags.school}）。`);
  runCheck();
}

function runCompressAvatars(args) {
  let maxSide = 240;
  const idx = args.indexOf("--max");
  if (idx !== -1 && /^\d+$/.test(args[idx + 1] || "")) {
    maxSide = Number(args[idx + 1]);
  }
  if (process.platform !== "win32") {
    console.error("批量缩略 PNG 头像目前依赖 Windows 内置 System.Drawing 组件。");
    process.exit(1);
  }
  const files = fs.readdirSync(AVATARS_DIR).filter((f) => /\.png$/i.test(f));
  let savedBytes = 0;
  let resizedCount = 0;
  for (const f of files) {
    const p = path.join(AVATARS_DIR, f);
    const before = fs.statSync(p).size;
    if (before < 80 * 1024) continue;
    if (resizePngOnWindows(p, p, maxSide)) {
      const after = fs.statSync(p).size;
      savedBytes += Math.max(0, before - after);
      resizedCount++;
    }
  }
  console.log(
    `✓ 头像瘦身完成：共压缩 ${resizedCount} 张超大 PNG 头像，累计节省 ${(savedBytes / 1024 / 1024).toFixed(2)} MB！`
  );
}

const [, , cmd = "check", ...rest] = process.argv;

try {
  if (cmd === "check") {
    runCheck({ ci: rest.includes("--ci") });
  } else if (cmd === "fix") {
    runFix();
  } else if (cmd === "add-kivo") {
    await runAddKivo(rest);
  } else if (cmd === "swap") {
    runSwap(rest[0], rest[1]);
  } else if (cmd === "vacate") {
    runVacate(rest[0]);
  } else if (cmd === "compress-avatars") {
    runCompressAvatars(rest);
  } else {
    console.log("支持的子命令：check | fix | add-kivo | swap | vacate | compress-avatars");
    process.exit(1);
  }
} catch (err) {
  console.error(`执行失败：${err.message}`);
  process.exit(1);
}
