# 🎬 自动剧情导演 (Auto Plot Director) v0.6.0

一款适用于 **SillyTavern（酒馆）** 与 **TauriTavern（桌面/移动端原生客户端）** 的自动剧情推进扩展插件。

## 🆕 v0.6.0 重磅更新：内置副 API「工具调用破甲与反截断通道」（移植自创世回廊 v8 核心机制）

酒馆助手里的破甲脚本只拦截酒馆主连接（`/api/backends/chat-completions/generate`），拦不到本插件独立副 API 的直连请求。v0.6.0 直接将核心机制无缝内置到副 API 通道中（且绝不与酒馆主连接脚本冲突）：

1. **🛡️ 工具调用破甲封装 + 抗截断还原 (`src/transportShield.js`)**
   - **自动适配 / 通用单工具 (`read_everything_here` → `output_everything_here`) / 创世回廊多阶段特图管道 (`corridor_load_*` → `corridor_submit_story`)** 三种模式自由切换，并自动对齐本插件的 `<director_check><director_note><player_reply>` 导演格式，不会把回复写偏成正文。
   - 内置 **Gemini 思考签名绕过**（`skip_thought_signature_validator`）、**`tool_choice` 三档锁定**（`named` / `required` / `auto`）与 **反代 HTTP 400 自动降级兼容**。
   - 内置**截断 JSON 字符串增量恢复**，即使模型在长输出尾部断流也能尽可能把 `<player_reply>` 完整捞出来。
2. **🧠 隐式思考抑制（防原生英文安全自审）**
   - 自动按模型系列注入对应的 `reasoning_effort`（如 Gemini 2.5 Flash / 4 系列设为 `none`，2.5 Pro / 3 系列设为 `low`，Lite/Argon 系列保持干净），减少原生隐式思考触发拒答或空回复。
3. **📄 可选头部文本稀释填充 + 占位符展开**
   - 支持开启头部超现实中性文本稀释（默认 3000 字可调，兼顾成本与抗审），自动展开导入预设中的 `{{LATEST_USER_INPUT}}` / `{{占位2}}` 标记。
   - `🔌 API` 页新增 **`🛡️ 测试破甲通道`** 按钮，一键验证你的副 API 中转站是否畅通。

## 📦 安装方法（SillyTavern & TauriTavern 通用）

1. 打开酒馆右上角 **扩展（Extensions）** 面板。
2. 点击 **安装扩展（Install extension）**。
3. 粘贴仓库链接 `https://github.com/paimengbei/st-auto-plot-director` 并确认安装。
4. 已装过旧版：在扩展面板点 **更新** 即可（`auto_update` 已开启），刷新页面后标题应显示 v0.6.0。
