# 佩洛洛菜单 | PERORO MENU

- **主站地址 (`main`)**：https://peroro-menu.pages.dev/
- **预览分支 (`dev`)**：https://polytropic-kirara.github.io/Peroro-menu/index/
- **可视化维护台 (`admin`)**：
  - 正式站：https://peroro-menu.pages.dev/admin.html
  - 预览站：https://polytropic-kirara.github.io/Peroro-menu/index/admin.html

---

## 日常维护指南（零代码改动）

角色立绘头像与检索别名现已完全解耦至 [`index/characters.json`](./index/characters.json)，日常入驻、下皮、换皮与新增角色**均无需再修改 `index.html` 代码**。

### 方式一：网页端可视化维护（推荐管理组日常换皮/入驻使用）
1. 打开维护台 `/admin.html`，自动加载当前最新皮表数据：
   - **📥 粘贴审核卡一键入驻**：粘贴新成员复制发来的 `【入群审核卡】` 全文，自动识别意向角色、倾向、XP、雷区与长度（自动将全角逗号规范为半角）。
   - **🔄 安全换皮迁移 (A → B)**：选择原角色与目标空皮角色一键搬家，原角色自动重置为空皮，**双方学院与头像锁死绝不串台**。
   - **✏️ 单角色编辑 / 一键下皮 / 💌 许愿墙增删改**。
2. 修改完成后点击右上角 **「复制 JSON 并打开 GitHub dev 编辑页」**（或 **「下载标准 data.json」**），提交至 `dev` 分支预览无误后发起 PR 合并到 `main`。

### 方式二：本地命令行一键自动化（适合新活动批量抓图加角色）
环境要求：Node.js 20+（零第三方依赖，无需 `npm install`）。

```powershell
# 1. 全量体检（检查 JSON 语法、重复键、全角标点、学院串台、头像文件是否存在）
node scripts/maintain.mjs check

# 2. 自动清洗修复（自动去除首尾多余空格、规范标点与空皮标签并格式化）
node scripts/maintain.mjs fix

# 3. 从 KivoWiki 一键抓取新角色信息 + 自动缩略保存立绘头像 + 写入对应学院分区
node scripts/maintain.mjs add-kivo 555 649 --school "狂猎(艺术评议会)"

# 4. 命令行安全换皮 / 一键下皮
node scripts/maintain.mjs swap "原角色名" "目标空皮角色名"
node scripts/maintain.mjs vacate "角色名"

# 5. (可选，Windows) 批量压缩 avatars 目录下超尺寸高清 PNG 头像，节省手机端流量
node scripts/maintain.mjs compress-avatars --max 240
```

### GitHub Actions 自动防错守卫
每次向 `dev` 推送或向 `main` 发起 Pull Request 时，[`.github/workflows/validate-data.yml`](./.github/workflows/validate-data.yml) 会自动运行 `node scripts/maintain.mjs check --ci` 并在 PR 页面生成中文体检摘要表；若发现 JSON 语法损坏、学院误覆盖或缺失头像文件会自动拦截提醒，杜绝线上白屏报错。
