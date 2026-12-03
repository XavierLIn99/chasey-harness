# 追追科研任务工作台 v0.11.0 · 纯中文版本

[查看本版发布说明](docs/发布说明-v0.11.0.md)

打开「课题管理 → 工作状态」查看研究进展、任务依赖、关联作业与存储位置。可逐层打开子任务，并按需连接自己的超算和本机助手。

## 本地启动

在本目录使用 Node.js 22.23.4 和 npm，执行以下命令。

```sh
npm ci
npm run build:tasks
npm run start:tasks
```

在浏览器打开 <http://127.0.0.1:4320/>。首次启动会在本目录的 `.task-data/` 中生成示例工作区。使用超算、Python 工具或 AI 助手时，可在界面中配置自己的环境。运行测试可执行 `npm run test:tasks`。

## macOS 独立窗口

安装 Xcode 命令行工具并完成 `npm ci` 后，在本目录执行以下命令。

```sh
npm run build:task-app
node scripts/build-task-app.mjs --install
```

之后可从用户的「应用程序」目录打开「追追任务管理」。启动器使用构建时的工作台目录和 Node.js，请保留两者。安装会更新同名的追追工作台应用。
