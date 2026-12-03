# 追追任务协作接口

打开追追，在「本机连接」选择使用的助手。接口随追追后台启动，监听本机回环地址。其他电脑上的助手需要连接它们各自能访问的追追实例。模型账户由各助手管理。

## 选择本机助手

在桌面 App 的「本机连接 → 本机助手」选择自己使用的助手。新安装开始时留空，可以选择 Codex、Claude Code、DeepSeek Harness、自定义名称或暂不使用；侧栏、安装助手和任务详情跟随这项选择。已有用户明确保存过的旧选择会迁移。

在任务卡片里，Codex 的「协助拆解」会提出子任务建议。「本地执行」会在这台电脑上处理该任务，结果保存在「执行记录」。选择 Claude Code 或 DeepSeek Harness 后，「检查本机助手」会检查客户端是否已安装。打开任务详情，点击「复制并打开」，在客户端会话中粘贴任务说明后发送。也可以只复制到已有会话。登录和模型选择在客户端内完成。

## 接入 MCP

从任务卡片发起协作时，可以跳过这项设置。如果想在助手聊天里查任务、存草稿，展开同一卡片里的「从当前助手聊天访问追追」。追追会检查本机聊天接口，并展示所选助手的配置方法。终端命令用于登记追追的地址，通常只需运行一次。打开新的助手会话，问「列出我在追追里的任务」即可验证。

三种客户端使用同一个 Streamable HTTP 地址 `http://127.0.0.1:4320/mcp`。

| 客户端 | 在本机添加服务 |
| --- | --- |
| Codex | `codex mcp add chasey-tasks --url http://127.0.0.1:4320/mcp` |
| Claude Code | `claude mcp add --scope user --transport http chasey-tasks http://127.0.0.1:4320/mcp` |
| DeepSeek Harness | 在 MCP 客户端配置中添加下方条目。名称、传输方式和 URL 也可从追追设置页复制。 |

```yaml
- id: mcp-chasey-tasks
  name: '@deepseek-ai/dsh-mcp-client'
  config:
    serverName: chasey-tasks
    transport: streamable-http
    url: http://127.0.0.1:4320/mcp
```

接好后可以说「列出追追当前研究任务」或「读取指定任务，用已有数据写一段方法描述，把草稿保存到该任务」。可用工具为 `list_tasks`、`get_task`、`save_draft` 和 `propose_subtasks`。提交的内容会出现在追追的「执行记录」和相应任务详情中。可在[官方 Harness 客户端说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/mcp/mcp-client/README.md)核对配置格式。

## 初次启动与本机工具

首次打开时，「基础配置检查单」显示工作区状态、个人工具数、当前助手和已登记的超算数。每一项都可以单独配置，完成后可点「返回配置检查单」复查。「稍后提醒」保留下次启动提醒，「直接进入追追」保存跳过启动提醒的偏好。在任何主页面都能点窗口右上角的「配置检查单」再次打开或恢复启动提醒。关闭检查单后可继续原来的工作。

在「本机连接 → 本机工具」点「添加检查项」，按个人需要选择 Conda、Python、应用或 Python 库，也可以填写自定义应用或模块。新清单默认为空。各个库可以选择不同的 Python 环境（包括 Conda 环境），或直接指定解释器路径。用单项「检查」或「检查全部」查看本次结果。选择检查项、运行检查和向助手共享工具分别由用户操作。

个人清单保存在本机。追追界面使用 `GET /api/v1/personal-checks` 加载选项，使用同一路径的 POST 新增、更新或移除单项。`POST /api/v1/personal-checks/run` 接收空对象检查全部，或接收 `{"id":"ase"}` 检查一项。`GET /api/v1/personal-checks/environments` 读取可选的解释器路径。`GET /api/v1/setup-guide` 提供启动提醒和配置摘要，POST 可保存 `autoShow`。这些设置独立于任务备份。

需要让助手使用某个工具时，开启共享并保存选中的工具。也可以手动登记其他应用或 Python 库。每条登记记录有稳定的 `id`、名称、类型和绝对路径。应用填写应用包或可执行文件路径，Python 库填写解释器路径和模块名。

连接到追追的助手可以使用以下 MCP 工具。配置独立保存在本机。关闭开关后，助手读取到空清单；重新开启后可以继续使用已有配置。

| MCP 工具 | 用途 |
| --- | --- |
| `list_local_tools` | 返回开关状态和已共享的工具 |
| `register_local_tool` | 传入 `{tool: {id, name, kind, path, module?}}` 登记工具，同一 ID 更新原记录 |
| `remove_local_tool` | 传入 `{id}` 移除登记 |

脚本也可以用 `GET /api/v1/local-tools` 读取同一份清单，或向该地址发送 JSON。登记使用 `{"action":"upsert","tool":{"id":"ase","name":"ASE","kind":"python","path":"/path/to/env/bin/python","module":"ase"}}`，将示例路径替换为本机实际路径。应用使用 `"kind":"app"` 并省略 `module`。移除使用 `{"action":"remove","id":"ase"}`。

在追追中点「检查」可核对应用路径，或用选定的解释器查找模块。登记完成后，可以让助手根据这些路径编写当前任务需要的分析脚本，通过执行方案库保存和运行。

## AI 安装助手

在「本机连接 → 本机工具 → AI 安装助手」选择工具或个人清单中的环境。追追读取本机安装信息并查询发行方，显示检查时间、版本、适用平台和官方下载页。VESTA 可选择稳定版或开发版。Python 库按公开 PyPI 发行名查询，可与本机导入的模块名不同。

版本检查和下载可单独使用。选好默认助手后，Codex 或可用的 Claude CLI 可以直接返回建议。DeepSeek Harness、自定义助手及仅有桌面客户端的 Claude 可接收一份整理好的检查结果，由用户复制到自己的会话。下载按钮只使用本次发行来源核对到的文件。可以打开官方页面自行选择，也可以选择本机文件夹保存安装包。保存成功后可自行打开安装包，或者回到「配置到文件夹」创建环境。只在发行方提供且与当前查询相符时才显示安装包直链。手动下载与助手建议可各自独立使用。

追追用 `GET /api/v1/assistant-preference` 读取个人助手，用 POST 保存选择。偏好存放在当前本机工作区的个人设置中，导出的任务备份不含该偏好。

本机界面通过 `POST /api/v1/tool-install/inspect` 获取版本报告，随后将报告编号与助手选择传入 `POST /api/v1/tool-install/advice`。`POST /api/v1/tool-install/download` 接收报告编号和目标文件夹，`GET /api/v1/tool-install/downloads/{id}` 返回下载进度及保存位置。

## 配置到本机项目文件夹

从启动检查单点「配置到文件夹」，或打开「本机连接 → 本机工具 → 配置到文件夹」。

- 创建 Python 环境时，选择已有的项目文件夹、venv 或 Conda 和新环境名，可勾选个人库，也可填写 PyPI 发行包名或固定版本。预览确认后，追追调用电脑上已有的 Python 或 Conda，在目标位置创建环境，并用该环境的 pip 安装所选包。完成后可将选中的库绑定到新解释器。
- 在 Mac 上点「放置 Mac 应用」，选择已安装或已挂载镜像中的 VESTA.app 等应用，再选择目标文件夹。预览显示来源与目标的完整路径。确认后追追复制整个应用包，同名目标会提示改选目录。完成后可单独将副本加入个人检查清单。

两条路径都在本机执行。配置进度由追追后台维护。联网安装需要可用的软件源，复制桌面应用需要已有的应用包。个人清单和助手共享可分别设置。

本机界面分别通过 `/api/v1/project-environments` 和 `/api/v1/project-apps` 接入。两个接口的 `POST /preview` 返回预览编号，`POST /start` 用 `previewId` 确认，`GET /runs/{id}` 查看实际执行状态。`POST /bind` 在成功后将结果登记到个人清单，Python 环境还需指定检查项编号。

## 脚本访问任务

以下路径相对于 `http://127.0.0.1:4320`。POST 请求须发送 `Content-Type: application/json`。从列表中取得任务编号，放入 URL 前先进行 URL 编码。

| 方法 | 路径 | 请求或返回 |
| --- | --- | --- |
| GET | `/api/v1/tasks` | 项目名及任务的 id、title、parentId、status |
| GET | `/api/v1/tasks/{id}` | 任务目标、前置任务摘要、直接子任务、最近的草稿与拆解建议 |
| POST | `/api/v1/tasks/{id}/drafts` | 发送 `{"text":"草稿正文，可使用 Markdown"}` |
| POST | `/api/v1/tasks/{id}/plans` | 发送下方 JSON，等待用户在画布中采纳 |

```json
{"tasks":[
  {"id":"inspect","title":"核对端点","description":"核对初态和终态的原子顺序。","dependsOn":[]},
  {"id":"describe","title":"起草计算方法","description":"根据已核实的设置起草方法段落。","dependsOn":["inspect"]}
]}
```

保存成功会返回 taskId、runId、mode 和 applied。同一接口对同一任务重发完全相同的草稿或建议，会返回原记录。写入新版草稿会新增记录。拆解建议支持 1 至 20 个子任务，依赖须指向本建议内的子任务。任务详情仅展示最近的版本，完整历史可以在追追里查看。

## 按任务类型读取计算结果

在「任务追踪 → 编辑任务类型与监测项」选择 GO 或新建类型。每个自定义项可以指定作业工作目录下的输出文件、字段、值类型和单位。例如，要显示优化后的键长，可将文件设为 `results/summary.json`，字段设为 `geometry.bond_length`，值类型选数值，单位填 `Å`。文件内容为 `{"geometry":{"bond_length":2.18}}` 时，读数为 2.18 Å。单位用于显示，请填写文件实际使用的单位。

| 方法 | 本机路径 | 用途 |
| --- | --- | --- |
| GET | `/api/v1/tracking` | 发现本机支持的资源、方法和 VASP 指标 |
| GET / POST | `/api/v1/tracking/library` | 列出、新建、修改或移除共享监测项 |
| GET | `/api/v1/tracking/types` | 获取可编辑的类型定义，包含本地字段和共享项引用 |
| GET | `/api/v1/tracking/types?resolved=1` | 展开所有共享项，取得每个类型实际使用的完整读取规则 |
| POST | `/api/v1/tracking/check` | 在指定作业上试读一个已保存类型或尚未保存的草稿 |
| POST | `/api/v1/tracking/types` | 创建或修改一个完整的类型定义 |
| GET | `/api/v1/tracking/jobs` | 获取作业标识、指定或识别的类型和最近一次刷新得到的读数 |
| POST | `/api/v1/tracking/jobs` | 给作业指定类型，或将 `typeId` 设为 `null` 以恢复自动识别 |

以下命令创建“键长监测”类型。新建时传 `expected: null`，名称或标识冲突时可以先读取现有定义。编辑已有类型时，将 GET 返回的原定义放入 `expected`，修改后的完整定义放入 `profile`，以免覆盖其他人的修改。

```sh
curl -sS http://127.0.0.1:4320/api/v1/tracking/types \
  -H 'Content-Type: application/json' \
  --data-binary '{
    "expected": null,
    "profile": {
      "id": "bond_monitor", "name": "键长监测", "metrics": [],
      "fields": [{
        "id": "bond_length", "name": "键长", "kind": "number", "unit": "Å",
        "source": {"file": "results/summary.json", "format": "json", "selector": "geometry.bond_length"}
      }]
    }
  }'
```

在作业行选择「编辑监测」，指定刚建的类型，再刷新作业。脚本也可从 GET 作业列表复制该作业的 `host`、`jobId` 和 `submittedAt`，连同 `"typeId":"bond_monitor"` 一起 POST 到作业接口。后续 GET 作业列表即可取得 `fileReadings.bond_length.value` 和快照时间 `checkedAt`。尚无对应读数时字段可能缺失，读取失败时 `issue` 会说明原因。

JSON 格式支持用点分隔字段和从 0 开始的数组索引，文件上限为 64 KiB。文本格式将 `format` 设为 `text`，`selector` 填日志里出现在等号或冒号前的字段名，如 `pressure`。追追从文件末尾 64 KiB 内的完整行取最后一次匹配。文件名可包含 `%j`，例如 `slurm-%j.out` 会替换为对应作业号。

每次刷新检查 Slurm 队列前 12 条作业。追追会读取正在运行或收尾、能确定工作目录且独占该目录的作业，并检查文件的修改时间是否属于本次运行。

## 复用监测项并检查草稿

在「任务追踪」打开类型编辑器，将常用的数值或文本字段保存到监测项库。在不同类型中勾选同一个共享项即可复用。共享项的 `id` 用于建立引用。名称、文件和字段路径可以更新，引用它的类型会一起使用新规则。只想影响某个类型的监测项可留在该类型自己的 `fields` 中。

脚本可以将下面的对象作为 JSON 正文发送至 `POST /api/v1/tracking/library`，新建一个库监测项。读取或编辑现有项时用 `GET /api/v1/tracking/library` 取得原定义，并把它作为 `expected` 一起提交。并发修改会返回 HTTP 409。移除项使用 `{"remove":"bond_length","expected":原定义}`；如果仍有类型在使用它，接口会提示先解除引用。

```json
{
  "expected": null,
  "field": {
    "id": "bond_length", "name": "键长", "kind": "number", "unit": "Å",
    "source": {"file": "results/summary.json", "format": "json", "selector": "geometry.bond_length"}
  }
}
```

类型通过 `fieldRefs` 引用库里的项。下例先组合 VASP 的最大力、力阈值、能量和库里的键长，再读取选定作业的输出。把主机、作业号和提交时间替换为 `GET /api/v1/tracking/jobs` 返回的同一条 Slurm 作业记录。发送到 `POST /api/v1/tracking/check` 即可检查草稿。

```json
{
  "host": "my-cluster", "jobId": "12345", "submittedAt": "2026-01-15T09:21:00",
  "profile": {
    "id": "surface_go", "name": "表面结构优化",
    "metrics": ["maxForce", "ediffg", "energy"],
    "fields": [], "fieldRefs": ["bond_length"]
  }
}
```

响应的 `checkedAt` 是检查时间。可以读取时，`items` 中会列出每项的来源、单位和值，并区分 `read`（读到）、`missing`（暂无读数）和 `manual`（手填项）。作业已离开队列、身份发生变化或主机无法访问时，可查看 `status` 和 `issue`。检查只试读作业文件。要采用草稿，再将同一份 `profile` 以 `{"profile": …}` 发送到类型接口保存，按需在作业接口指定 `typeId`。

对表格、二进制或其它输出格式，现有脚本也可以提供监测值。先在库中定义一个省略 `source` 的监测项，在任务类型中引用它，再由脚本向作业接口写入已经解析的值。例如把库中名为 `rmsd` 的数值项加入 `surface_go` 后，可向 `POST /api/v1/tracking/jobs` 发送以下正文。脚本需要使用实际作业标识和计算所得的数值。之后可在作业行和 `GET /api/v1/tracking/jobs` 的 `values` 中查看。

```json
{
  "host": "my-cluster", "jobId": "12345", "submittedAt": "2026-01-15T09:21:00",
  "typeId": "surface_go", "values": {"rmsd": 0.18}
}
```

## 从追追调用模型

在「本机连接 → 模型 API」选择 DeepSeek 或与账号对应的 Kimi 站点，填写该服务控制台中的模型 ID 和 API Key。保存后，在任务详情选择接收资料的模型，填写要求，再点「生成草稿」或「生成拆解建议」。请求会包含本任务、上级和前置任务摘要、最近的草稿与拆解建议，费用按所选服务的账号计算。模型返回的内容存入该任务的执行记录。

密钥保存在追追数据目录中仅限当前系统用户读写的本机配置文件。任务导出只包含工作区和协作记录。移除模型连接会删除其本机配置。

## 结构帧和振动模式

「任务追踪 → 结构与振动」可以打开本机的 VASP 文件、已在「文件夹」中读取的计算目录，或正在运行的 Slurm 作业。选中轨迹帧后，「下载当前帧 CIF」使用该帧的晶胞和原子坐标，按 P1 显式写出全部原子。频率 OUTCAR 需要有完整的本征向量。选定模式后可调节显示振幅并播放，暂停后可下载当前位移帧的 CIF，或导出一个完整周期的多帧 XYZ。振幅以 Å 表示，为可视化设置。虚频按 OUTCAR 标记单列。

向 `POST /api/v1/structures/read` 提交 `source`。对于队列作业，使用作业接口给出的 `host`、`jobId` 和 `submittedAt`。对于已经结束的作业，在「文件夹」登记目录后使用 `{"kind":"folder","host":"local","path":"/实际路径"}`。第一次读取返回可选的 `frames` 和 `modes`，以相同来源和返回的 `frame` 标识或 `mode` 序号重新请求即可切换。文件选择方式接受总计 8 MiB 的文本，大文件可走已登记目录。遇到截断或缺少晶胞、元素或模式等情况，请留意窗口中的提示。

## 经验流程库与训练样本

从左侧「经验流程库」选择「从资料新建」。本机文件可通过「列出本机对话文件」选择，外部备份可指定 Codex 或 OpenClaw 格式并选择 JSON 或 JSONL。预览中勾选需要的消息。已选资料可以同时包含多场对话和多篇文献。文献检索按用户输入的关键词查询注册机构的题录和可用摘要，也支持手填出处及方法段落。[Crossref 文档](https://www.crossref.org/documentation/retrieve-metadata/rest-api/) · [DataCite 文档](https://support.datacite.org/docs/rest-api)

本机提取会识别步骤、代码段和验收语句，生成可编辑候选。可将它保存为草稿，或在实际核对后标为已复核。后续使用「基于此版修订」生成新版本，各版单独保留步骤、验收方法、说明和证据。文件保存在追追数据目录中的 `workflow-library/`，备份整个目录可以同时保留各版及其选定的原文。

| 操作 | 本机接口 | 内容 |
| --- | --- | --- |
| 查看版本 | `GET /api/v1/workflows/state` | 全部条目及其版本 |
| 浏览本机对话 | `POST /api/v1/workflows/sessions` | 使用 offset、limit 分页返回文件元数据 |
| 读取对话片段 | `POST /api/v1/workflows/preview` | 提供 sessionId，继续翻页时传返回的 nextOffset |
| 查询公开文献 | `POST /api/v1/workflows/literature` | 正文为含 query 的对象；返回 hits 和各来源的连接提示 |
| 提取候选 | `POST /api/v1/workflows/extract` | 提交 kind 和已选 evidence；返回可编辑内容 |
| 保存新版本 | `POST /api/v1/workflows/save` | 首版 expectedVersion 为 0；后续提供 id 和当前版本号，过期更新返回 409 |
| 下载某版说明 | `GET /api/v1/workflows/versions/{id}/{version}/guide.md` | 独立 Markdown 使用说明 |
| 下载已复核流程 | `GET /api/v1/workflows/dataset.jsonl` | 最近已复核版本的流程数据、出处和片段摘要哈希 |
| 下载来源与答案对 | `GET /api/v1/workflows/training-pairs.jsonl` | 输入为该版选定的原文，输出为复核后的用途、操作步骤和验收方法 |

两种 JSONL 都按条目选择最近一次已复核版本。若 v1 已复核、v2 尚在草稿，导出仍使用 v1。训练对是模型无关的数据集，可进一步转换为具体训练框架的格式。只有点击联网检索时，追追才向文献检索服务发送本次查询的关键词；浏览聊天、提取和保存流程均在本机完成。
