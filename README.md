# 🎬 自动剧情导演 (Auto Plot Director) v0.3.0

一款适用于 **SillyTavern（酒馆）** 与 **TauriTavern（桌面/移动端原生客户端）** 的自动剧情推进扩展插件。

## 🆕 v0.3.0 关键更新

1. **最大输出 Token 默认提升至 `6000`（支持最高 `65536`）**
   - 彻底解决思考模型（如 Gemini 2.5 / DeepSeek-R1）在思考阶段耗尽 Token 导致截断或空回复的问题；常规剧情推进写完即停，不会额外浪费费用。
   - 从旧版更新后，原默认 `500` 会自动平滑升级为 `6000`。
2. **新增「四重发送前防污防火墙」，彻底杜绝报错与拒答被写进聊天楼层**
   - **第一重（元数据校验）**：检测 HTTP 200 响应里的 `error` 对象、`promptFeedback.blockReason` 及 `finish_reason`（如 `content_filter` / `PROHIBITED_CONTENT` / `SAFETY`）。
   - **第二重（`<player_reply>` 标签契约强校验）**：未完整闭合 `<player_reply>...</player_reply>` 的输出一律拒绝写入聊天框（不再把裸文本塞进楼里）。
   - **第三重（报错与中英文 AI 拒答特征库 + 自定义黑名单正则）**：精准拦截 `blockReason: PROHIBITED_CONTENT`、`Generative AI Prohibited Use policy`、代理报错页以及中英文安全拒答话术，且**同步保护酒馆正文主回复体检**。
   - **第四重（智能停机 + 诊断直达）**：命中审核拦截或 AI 拒答时默认**立即暂停并触发五重强提醒**（不浪费无意义重试），在红色警示横幅与任务面板直接展示**拦截原因 + 调整建议 + 拦截到的原文摘录**，并附带一键跳转 **`🎨 调预设`** / **`🔌 调API`** 按钮。

## ✨ 核心架构特性

- **双层预设严格分离**：`🎨 预设`（第一层基础/文风预设，最高优先级，支持实时读酒馆主预设或独立导入酒馆预设 JSON 并逐条开关） + `🧭 推进`（第二层剧情推进提示词模板）。
- **双引擎 API**：独立便宜副 API（OpenAI 兼容）或复用酒馆主连接（`generateRaw`）。
- **MVU 变量三层防乱守护 + 双向重试 + 滚雪球式导演进度笔记**。
- **双入口 + 极简贴边悬浮胶囊 + 浏览器/TauriTavern 五重强提醒**。

## 📦 安装方法（SillyTavern & TauriTavern 通用）

1. 打开酒馆右上角 **扩展（Extensions）** 面板。
2. 点击 **安装扩展（Install extension）**。
3. 粘贴仓库链接 `https://github.com/paimengbei/st-auto-plot-director` 并确认安装。
4. 已装过旧版：在扩展面板点 **更新** 即可（`auto_update` 已开启），刷新页面后标题应显示 v0.3.0。
