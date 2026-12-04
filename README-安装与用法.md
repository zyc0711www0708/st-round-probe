# Round Probe · 本轮事实采集

酒馆（SillyTavern）前端扩展。生成完一轮后点右下角 🔍，把**这一轮的事实**抄下来：几个请求、几条消息、几段思维链、括号外的块、每段长度和哈希。不判断、不拦截、不改预设、不联网。

## 安装（Git URL，推荐）

酒馆 → 顶栏「扩展」→ **Install Extension** → 粘贴：

```
https://github.com/18063209265/st-round-probe
```

装好后刷新页面，右下角出现 🔍。

## 安装（本地文件）

把本仓库所有文件放进：

```
SillyTavern/public/scripts/extensions/third-party/st-round-probe/
```

（目录名无所谓，只要里面有 `manifest.json` 和 `index.js`。）刷新页面。

## 用法

1. 正常生成一轮回复。
2. 点右下角 🔍。
3. 三个按钮：
   - **复制事实**：纯数字与字段，无结论，直接发给人看。
   - **复制原文**：末条 AI 消息的完整原文（含标签），压缩到底再 debug 用。
   - **复制JSON**：机器可读版本，方便逐字段比对。

## 字段说明

| 字段 | 含义 | 来源 |
|---|---|---|
| `本轮请求次数` | 本轮向 API 发了几次请求 | `CHAT_COMPLETION_PROMPT_READY` |
| `本轮 MESSAGE_RECEIVED` | 本轮收到几条 AI 消息 | `MESSAGE_RECEIVED` |
| `末条AI消息 index/chars` | 最后一条 AI 消息在 chat 里的下标与字符数 | `chat[]` |
| `块数 think/game/details/options` | 文本里完整标签块的数量 | 正则提取 |
| `messages extra 键` | `message.extra` 的键名 | `chat[]` |
| `extra.tool_calls` | 若宿主记录了工具调用，列出名字与参数长度 | `message.extra` |
| `分段 … chars/fnv/head/tail` | 每段的长度、FNV-1a 哈希、首尾 40 字 | 计算 |
| `第1/2段哈希相同` | 两段是否逐字一样 | 哈希比对 |

## 怎么读

- **请求次数 ≥ 2 且两段哈希相同** → 工具结果回传后又请求了一次，模型把同一份 payload 重写了一遍。
- **请求次数 = 1 但有两个块** → 一次响应里发了两个调用（或本地预填充/渲染重复），方向完全不同。

## 已知限制

- 不读服务器日志，也读不到。上游只把「开了几个请求」暴露成事件，没开放 payload。
- 若酒馆版本不触发 `CHAT_COMPLETION_PROMPT_READY`，请求次数会恒为 0，此时只能看块数与哈希（仍能证明「有没有双份」）。
- FNV-1a 仅用于相等性比较，不是安全哈希。
- 未在真实酒馆实例中验收，只做过语法与模拟事件测试。