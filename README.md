# dsh-connect-qodercli

把本机已安装并登录的 `qoderclicn`（Qoder CLI 国内版）中的 Qoder 模型接入 DeepSeek Harness，作为一个名为 **Qoder** 的模型提供方。

Qoder 在这里只充当 **模型目录 + 登录鉴权/请求签名来源**：模型发现与推理请求都由插件直接发往 Qoder 网关完成，**不会启动 `qoderclicn` 的 Agent 进程**。会话、系统提示词、工具调用、权限与会话历史全部由 DeepSeek Harness 掌控。

## 前置条件

- DeepSeek Harness `0.3.0-rc.4` 及以上的 `0.3.x` 或 `0.4.x`（已在 `0.4.0-rc.1` 验证）。
- 本机已安装 `qoderclicn 1.2.x`（已在 `1.2.4` 验证）并且已经登录：

  ```sh
  qoderclicn status
  qoderclicn --version
  ```

- 插件只使用 **CLI 自己的数据**：
  - `~/.qoder-cn/.auth/user`（加密的登录态）与 `~/.qoder-cn/.auth/machine_id`；
  - `qoderclicn` 可执行文件内嵌的鉴权/签名 WASM 模块。
  - 登录态目录由 `QODER_CONFIG_DIR` 环境变量或 `command` 的安装位置决定，默认 `~/.qoder-cn`。
  - 不会读取桌面版 `Qoder CN.app` 的 `app/`、`ipc/`、`host-actions/`、`settings.json` 等数据；`~/.qoder-cli` 只是 AI 统计目录，`~/.qodersec` 是安全扫描组件，均与模型/鉴权无关。

插件不会单独登录或保存明文令牌，只复用 CLI 已有的登录态。

## 安装与使用

1. 在 DeepSeek Harness 的 **插件** 页面添加本地插件目录，选择本目录（或使用插件管理器安装本地包）。启用的 bundle 行名为 `dsh-connect-qodercli`。
2. 新开一个会话，在输入框的模型选择器里选择提供方 **Qoder**，再选择一个模型。
3. 正常发送消息即可，可以附带图片（视觉模型支持）、切换 Effort 档位、使用 DSH 提供的工具。
4. 在 **插件** 页打开 **Qoder 模型**，在 **设置**（Settings）标签页的 **默认推理等级** 中设置 Qoder 模型的默认推理等级（默认 `high`），选择后自动保存并立即生效。

若 `qoderclicn` 不在 `PATH` 中，可在此插件行的配置里显式指定命令名或绝对路径：

```yaml
- id: dsh-connect-qodercli
  name: dsh-connect-qodercli
  config:
    command: /Users/you/.local/bin/qoderclicn
    contextWindow: 400000
    defaultEffort: high
    modelContextWindows:
      dfmodel: 400000          # 内部模型 key，如 dfmodel / qmodel_latest / auto
      DeepSeek-Flash: 400000   # 也接受模型显示名
```

未配置 `command` 时，插件依次查找 `PATH`、`~/.local/bin`、`~/.qoder-cn/bin/qoderclicn/` 和常见的 Homebrew 目录。

`contextWindow` 是提供给 DSH 的默认模型上下文窗口，默认 **200000**。`modelContextWindows` 可按模型覆盖（key 或显示名均可）；该值同时作为 `context_length` 发给 Qoder 网关，并体现在 `resolveModel` 返回的上下文容量里。

`defaultEffort` 是 Qoder 模型的默认推理等级，默认 **high**，可选 `none` / `low` / `medium` / `high` / `xhigh` / `max`。它也可以在 **插件 → Qoder 模型 → 设置** 中修改（选项变化即自动保存），无需重新加载插件。会话没有显式选择推理等级时，支持的模型会采用该等级；模型不支持所选等级时会回退到模型目录中的默认档位。

## 版本策略（CLI 兼容）

插件复用 `qoderclicn` 私有实现（加密登录态、内嵌 WASM 签名与网关协议），因此按 CLI 版本做隔离：

- 首次调用时运行 `qoderclicn --version` 选择对应 profile。
- 目前支持 **1.2.x**，已在 **1.2.4** 验证；profile 定义如何从可执行文件里按结构定位 WASM 与 wasm-bindgen glue、校验导出符号、以及网关端点。
- 不在支持范围内的版本（如未来 `1.3.0`）会在请求前报 `UNSUPPORTED_CLI_VERSION`，并提示当前支持范围；版本在范围内但内部布局变化导致找不到/校验不出内嵌模块时报 `QODER_CLI_PROFILE_MISMATCH`。
- 适配新 CLI 版本时，只需在 `lib/profiles/` 新增一个 profile 并注册到 `lib/profiles/index.js`，无需改动适配器、HTTP 客户端和流翻译层。

> 注意：这不是 Qoder 官方公开的模型 API，依赖的是 `qoderclicn` 客户端内部实现（逆向复用），可能随 CLI 更新而变化。官方文档目前只提供 Agent SDK / Cloud Agents / BYOK 自定义模型等方式，没有面向 CLI 登录态的原生模型直连接口。

## 实现方式

- **模型目录**：插件用 `QoderContext.prepareRequest` 生成带签名的请求，直接 `GET https://gateway.qoder.com.cn/algo/api/v2/model/list`，解析 `chat` 分组的模型能力（显示名、`is_vl` 视觉、`is_reasoning`、`thinking_config` 档位、`context_config` 默认上下文、`price_factor` 信用点费率、`original_price_factor` 原价、`is_new` 与 `promotion` 等），缓存 60 秒。DSH 中模型 id 使用稳定的内部 key（如 `dfmodel`、`qmodel_latest`、`auto`），显示名为 `DeepSeek-Flash · 0.10x`、`Qwen4-Max · 0.40x`、`Auto · 0.30x` 等：名称后直接标出费率，`is_new` 的模型带 `New` badge，`description` 还汇总了默认上下文、默认与可选 Effort、视觉能力供选择器搜索。
- **登录态与刷新**：兼容 CLI 的两种本地登录——浏览器 OAuth（`login_method: "browser"`，有效期 access token + `refresh_token`）与 Personal token（`login_method: "token"`，保存 `personal_access_token` 并由服务端按手动指定的过期时间校验）。插件用 CLI 内嵌 auth WASM 解密 `~/.qoder-cn/.auth/user`，再用 `generate_runtime_auth_fields` 重新生成运行时鉴权字段并构造 `QoderContext`。插件不自行实现或写回两种续期协议：每次请求前重新读取凭据并比较摘要，CLI 已更新保存的登录态时自动重建签名上下文；令牌临近过期时调用 `qoderclicn status --output json`，由 CLI 的本地登录恢复流程用 refresh token 续期浏览器会话，或用 `personal_access_token` 重新交换令牌并持久化，然后插件重新解密读取。网关返回 401，或返回 403 且错误体为 `code: 105` / `Login Expired` 时，也会触发同一 CLI 刷新流程并重试一次；不会启动 Agent 会话。若 Personal token 本身已过手动设置的过期时间或被撤销，CLI 无法续期，插件会提示重新登录/更新个人令牌。
- **直连推理**：组装 Qoder remote-chat 请求体（`chat_context`、`messages`、`tools`、`parameters`、`model_config` 等），由 `QoderContext.prepareInferRequest` 完成加密/签名后，直接 `POST https://gateway.qoder.com.cn/algo/api/v2/service/pro/sse/agent_chat_generation`。不加载 Qoder 自己的 system prompt、工具或 agent 循环。
- **流式翻译**：解析网关 SSE 信封（`statusCodeValue` + `body` JSON 字符串），把 OpenAI 风格的 `delta.reasoning_content` / `delta.content` / `delta.tool_calls` 翻译成 DSH 的推理块、文本块与工具调用块；处理 `[NOTIFICATIONS]#` 帧与业务错误，并上报真实 usage（输入、输出、缓存读取、推理 token 与总计）。
- **图片输入**：模型 `is_vl` 为真时把 DSH 附件字节读入并内联为 `data:<mediaType>;base64,...` 的 `image_url` 内容（同时填写 `content` / `contents`）；已卸载（offloaded）的旧图片保留占位文字，不会重新读取；模型不支持视觉时降级为文字说明。
- **工具调用**：DSH 工具声明转为 OpenAI function 工具；流式工具调用按 `index` 聚合成一个 DSH `tool-call` 块并经 `tool-call-delta` 增量输出；下一轮把 DSH 的 `role: "tool"` 结果按 `tool_call_id` 回传。
- **推理强度**：按每个模型的 `thinking_config` 声明可选档位（例如 `DeepSeek-Flash` 为 `none/low/high/max`，`Qwen4-Max` 为 `none/low/high/xhigh`；部分模型没有 `none`），并把生效的默认档位写进模型 `description` 的 `default effort`。插件详情设置中的 `defaultEffort`（默认 `high`）通过 DSH 的 `reasoning.defaultEffort` 成为支持该档位模型的默认值，DSH 在会话未显式选择档位时自动采用并发送 `reasoning_effort` 与 `enable_thinking`；模型不支持所选等级时回退到 `thinking_config` 的 `is_default` 档位。

## 当前范围与已知限制

- 支持文本对话、图片输入、推理内容展示、推理强度档位、DSH 工具调用与多轮工具结果回传。
- 模型列表来自 Qoder 账号的实时目录，当前账号下为 16 个模型；可见模型随账号与服务端目录变化。
- 上下文窗口由插件配置决定，不自动读取 CLI 本地个人设置里的 400K / 1M 档位；需要时用 `contextWindow` / `modelContextWindows` 覆盖。
- 支持 `maxTokens`、`reasoningEffort`；不提供温度、`stop` 序列、`top_p`、`thinking_budget` 与 CLI 的 `ultracode` 特殊模式。
- 工具仅支持 function 类型；并行工具调用按流式 index 聚合。
- 主要面向 macOS 上的 `qoderclicn 1.2.4` 验证；其他平台、国际版 `qodercli` 或其他版本尚未验证。
- 使用 Qoder 模型会消耗你的 Qoder 账号额度；插件不附带或共享任何账号、令牌。

## 开发与测试

需要 Node.js 22 或更新版本，无第三方运行时依赖。

```sh
npm test
```

离线测试使用注入的 fake runtime 与固定模型目录/SSE 样本，覆盖目录/effort 元数据映射、remote-chat 请求构造（文本、工具历史、图片内联、offloaded 占位）、SSE 信封解析与流式块翻译、适配器错误与取消，以及版本 profile 选择；不会请求真实网关，也不依赖本机安装 CLI。

可选的实机烟测会读取本机登录态并发送一个很短的真实模型请求（消耗少量额度）：

```sh
node test/live.mjs
```

## 许可

MIT。Qoder 与 Qoder CLI 是其各自权利人的产品，本插件与 Qoder 官方无关。
