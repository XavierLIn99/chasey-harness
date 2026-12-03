# 追追科研任务工作台 v0.11.0 · 纯中文版本

本分支提供简体中文首页、发布说明和安装指南。科研任务工作台位于 `workbench/` 目录，首次启动会生成示例课题，方便体验从课题总览逐层查看计算任务的过程。

- [阅读 v0.11.0 中文发布说明](workbench/docs/发布说明-v0.11.0.md)
- [在本机安装科研任务工作台](workbench/README.md)

## 仓库根目录的对话画布插件

根目录提供适用于 DeepSeek Harness 的追追插件。打开以前的回复，选中句子或公式后追问，新回复会出现在原对话中，并在画布上形成分支。

1. 从[插件发布页](https://github.com/XavierLIn99/chasey-harness/releases/latest)下载并解压插件。
2. 在 DeepSeek Harness 的插件设置中选择添加插件，选中包含 `package.json` 的解压目录。
3. 打开对话中的追追画布，选取一张卡片，再选中要追问的文字。

粗线表示对话顺序，细线表示追问关系。卡片可以拖动，也可以手动连线或输入轮次编号跳转。打开画布只读取对话，发起追问时才调用当前对话配置的模型。卡片位置和手动连线保存在本机，图片和文件以占位符显示。插件界面跟随设备语言，支持简体中文、繁体中文和英文。

插件开发对应 [DeepSeek Harness 桌面版和网页版 0.2.2-rc.5](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.2.2-rc.5)。使用 Node.js 22.12 或更高版本，在仓库根目录依次运行 `npm ci`、`npm test`、`npm run build`。

感谢 MaoKaiTou 和 Zhen-Ze Zhao 对追追的贡献，以及 OpenAI 模型在插件编写、调试和测试中提供的帮助。
