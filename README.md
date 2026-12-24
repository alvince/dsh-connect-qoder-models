# dsh-connect-qodercli

把本机已安装并登录的 `qoderclicn`（Qoder CLI 国内版）接入 DeepSeek Harness，作为一个名为 **Qoder** 的模型提供方。在输入框的模型选择器里选择 Qoder 模型后，对话由 Qoder 的模型生成，同时仍由 DeepSeek Harness 负责会话、工具和权限。

## 前置条件

- DeepSeek Harness `0.3.0-rc.4` 或兼容的 `0.3.x`。
- 本机已安装 `qoderclicn`，并且已经登录：

  ```sh
  qoderclicn status
  qoderclicn --list-models
  ```

插件不会读取、保存或刷新 Qoder 的登录凭据，只调用本机 CLI 已有的登录态。已用 `qoderclicn 1.2.4` 验证。

## 安装与使用

1. 在 DeepSeek Harness 的 **插件** 页面添加本地插件目录，选择本目录（或使用插件管理器安装本地包）。启用的 bundle 行名为 `dsh-connect-qodercli`。
2. 新开一个会话，在输入框的模型选择器里选择提供方 **Qoder**，再选择一个模型（模型列表实时来自 `qoderclicn --list-models`）。
3. 正常发送消息即可。如果希望在每次会话里默认使用 Qoder，可在模型选择器或默认模型设置里把它设为默认。

若 `qoderclicn` 不在 `PATH` 中，可在此插件行的配置里显式指定命令名或绝对路径：

```yaml
- id: dsh-connect-qodercli
  name: dsh-connect-qodercli
  config:
    command: /Users/you/.local/bin/qoderclicn
```

未配置 `command` 时，插件依次查找 `PATH`、`~/.local/bin`、`~/.qoder-cn/bin/qoderclicn/` 和常见的 Homebrew 目录。

## 实现方式

每次 DSH 模型调用启动一个隔离的 `qoderclicn -p --output-format stream-json --include-partial-messages` 子进程：

- 工作目录是每次调用新建的临时目录；使用 `--setting-sources local`、`--strict-mcp-config`、`--no-session-persistence` 和 `--tools ""`，不加载用户的 Qoder 项目配置、MCP 服务器或内置文件/Shell 工具，也不写入 Qoder 会话记录。
- 请求里的 system prompt 写入临时文件，通过 `--append-system-prompt-file` 传入；多轮对话、之前的工具调用和工具结果序列化为 JSON 发给 Qoder。
- 需要工具时，插件启动只监听 `127.0.0.1` 的随机端口 broker，并向 Qoder 注册一个名为 `dsh` 的 MCP stdio 服务器。Qoder 的模型通过 MCP 看到 DSH 当前提供的工具；当它调用某个工具时，broker 截住调用，把它转换成 DSH 的 `tool-call`。DSH 在自己的权限体系下执行工具，再把结果放进下一次模型请求。
- 为让 Qoder 的 MCP 元工具（`mcp_call`）不被无审批界面拦截，带工具调用时向该子进程传入 `--dangerously-skip-permissions`。因为内置工具已禁用，且 `--strict-mcp-config` 只加载本插件自己的 broker，这个参数只放行到 DSH 工具的桥接调用；真正的工具执行仍由 DSH 决定。
- 文本和思考内容通过 `stream-json` 的增量事件实时转发为 DSH 的文本/推理块。Qoder CLI 返回的 token 计数通常为 0，此时不伪造用量；若 `modelUsage` 有非零计数则照实上报。

## 当前范围与已知限制

- 最小功能集：文本对话、思考内容展示、DSH 工具调用与多轮工具结果回传。输入模态仅声明为文本，图片/附件不会发送给模型。
- 不提供推理强度（reasoning effort）、温度、`stop` 序列开关；模型按 Qoder CLI 的默认策略推理。
- 模型列表来自 `qoderclicn --list-models`，缓存 60 秒；不提供模型上下文窗口等元数据。
- 每次模型调用、以及每次工具执行后的续写都会新起一个 CLI 进程并重发完整对话摘要；长会话和连续工具调用会比原生 API 慢，且上下文 token 消耗更高。
- Qoder CLI 自身的 system prompt 仍会存在，插件以追加方式加入 DSH 指令。个别模型可能输出额外的过渡文本（例如先去查询 MCP 工具说明），这不影响工具调用结果。
- 兼容 `qoderclicn 1.2.x` 的 `stream-json`、`--append-system-prompt-file` 和 MCP 行为；其他版本或国际版 `qodercli` 未验证。
- 使用 Qoder 模型会消耗你的 Qoder 账号额度。插件不附带或共享任何账号、令牌。

## 开发与测试

需要 Node.js 22 或更新版本，无第三方运行时依赖。

```sh
npm test
```

测试使用内置的假 CLI 覆盖模型发现、流式文本/推理、MCP 工具调用、结果错误和取消；也可以直接对真实 `qoderclicn` 运行一次最小烟测：

```sh
node test/live.mjs
```

该烟测会向已登录的 Qoder 账号发送一条很短的提示和一次假工具调用，会消耗少量额度。

## 许可

MIT。Qoder 与 Qoder CLI 是其各自权利人的产品，本插件与 Qoder 官方无关。
