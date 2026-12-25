---
name: linux-agent-vault
description: 使用 Agent Vault 管理凭据、共享 Skill 和 Agent 备份。用户询问有哪些服务、想调用个人项目或搜索 CyberStream 片库时，用当前 Agent 的保险柜 Key 连接 https://pioneer.fan:85/mcp 按需发现工具。
---

# Linux Agent Vault

## 发现并调用个人服务

Muse、Dot、OpenClaw 等 Agent 使用同一个服务中心入口 `https://pioneer.fan:85/mcp`。选择 **Streamable HTTP**，通过客户端的秘密配置，把当前 Agent 已配置的保险柜 API Key 作为 Bearer Token 发送到这个地址。聊天、长期记忆和连接说明中只保存密钥引用。此流程在云端也可使用，无需安装本机客户端。

用户要查片库或使用个人项目时，直接连接 MCP。保险柜的 `pull`、`entry list` 和 Skill 列表用于查询存储内容，远程工具通过 MCP 的 `tools/list` 发现。

1. 初始化 MCP 后，调用 `search_tools`，例如传入 `{"query":"CyberStream"}`。结果包含当前 Key 可用的操作名和参数定义。需要单独查参数时用 `describe_tool`。
2. 用 `call_tool` 执行业务操作。例如，用户想查《罗小黑战记》是否已入库，传入 `{"operation":"cyberstream.movies.search","arguments":{"keyword":"罗小黑战记","page_size":3}}`。根据实际返回的片名和年份回答。CyberStream 登录由服务中心处理。
3. 服务中心还可能挂载其他 MCP 服务。空查询的 `search_tools` 会列出当前 Key 可用的全部服务，传入服务标识可浏览它的工具，操作名为 `服务标识.工具名`。

若 MCP 返回 HTTP 401，检查当前 Agent 的保险柜 Key 配置。若能列出工具但搜不到 CyberStream 或其他服务，请管理员在「管理 API 密钥 → 服务中心」里为这枚 Key 勾选该服务。

## 命令位置

命令由安装脚本装好，直接运行即可：

```bash
agent-vault doctor
agent-vault-client --profile PROFILE status
```

若提示找不到命令，当前 Shell 没有加载 `~/.local/bin`，改用完整路径 `~/.local/bin/agent-vault` 和 `~/.local/bin/agent-vault-client`。每个 Agent 使用自己的 profile；不确定名称时先询问用户，不要借用其他 Agent 的 profile。

首次配置同步时，让用户自己在终端运行下面的命令并输入 API Key，不要让用户把 Key 发到聊天里：

```bash
agent-vault-client --profile PROFILE configure --base-url https://pioneer.fan:85
agent-vault-client --profile PROFILE pull
```

`pull` 会修改本机保险柜，运行前确认用户需要同步。无桌面的服务器没有系统钥匙串，数据密钥和 API Key 保存在 `~/.local/share/AgentVault` 下仅本人可读的文件里；不要读取、打印、复制或提交这些文件。

## 条目字段与脚本引用

字段名 `field_name` 在所属条目内唯一，两个条目可以各有一个 `password`。脚本注入用的是全局唯一的 `name`。同一条目内更新字段沿用已有引用。两端核对资料时同时检查条目、字段名和脚本引用。历史库中若相同脚本引用指向不同条目，先保留双方原引用并核对映射，再执行增量拉取。核对结果只展示元数据。

## 查找资源

优先使用能够满足需求、披露信息最少的命令：

```bash
agent-vault entry list
agent-vault entry show ENTRY_ID
agent-vault list
agent-vault get VARIABLE_NAME
```

以上命令只显示元数据和变量名，不显示秘密值。

## 保存与整理

```bash
agent-vault entry set ENTRY_ID --description "public description" --tag server
agent-vault set VARIABLE_NAME --note "public note" --tag server
agent-vault entry assign ENTRY_ID VARIABLE_NAME
```

只有标准输入确实提供了秘密值时，才使用 `--value-stdin`。切勿将已读取的秘密明文粘贴到聊天、日志、文档、测试或提交记录中。

## 使用秘密

优先通过环境变量注入：

```bash
agent-vault run VARIABLE_NAME -- COMMAND ARGUMENTS
```

例如需要 Shell 展开变量时，用单引号避免外层 Shell 提前展开：

```bash
agent-vault run API_TOKEN -- bash -c 'curl -fsS -H "Authorization: Bearer $API_TOKEN" https://api.example.com/me'
```

子进程会收到对应的环境变量，保险柜 CLI 不会打印变量值。子进程也不得回显或序列化这些注入的环境变量。

连接已保存的 SSH 服务器前，先检查条目元数据。如果本机已安装 `ssh-remote` Skill，优先使用其按条目 ID 连接的辅助工具：它只在进程内读取选定的 SSH 变量，并在身份认证前验证主机密钥。否则，通过 `agent-vault run` 注入选定的变量，并使用已验证主机密钥的 SSH 流程。

## 云端 Skill 库

本地同步客户端配置好 Base URL 和 API Key 后，可按需查询有权访问的 Skill：

```bash
agent-vault-client skills categories
agent-vault-client skills list --category CATEGORY_ID
agent-vault-client skills info SKILL_ID
agent-vault-client skills download SKILL_ID --version VERSION --out ./skill.zip
agent-vault-client --profile codex skills upload ./skill.zip --name "My Skill" --description "中文简介" --version 1.0.0 --category __other__
agent-vault-client --profile codex skills update SKILL_ID --description "通过保险柜安全管理远程服务。"
```

普通 `pull` 命令不会下载 Skill 包。下载命令会校验包的 SHA-256。安装或执行下载的 Skill 前，应先检查 `SKILL.md` 和环境依赖说明。

云端 Skill 简介默认使用中文。只修改名称或简介时，使用 `skills update`，无需重新上传 ZIP 或新增版本。此操作需要该 Skill 所属分类的上传权限，仅有读取权限不够。上传新版本时，提供的名称和简介也会更新，未提供的字段保持原值。Agent 不能通过更新操作将 Skill 移动到其他分类。

## Agent 专属备份空间

每个 API Key 拥有独立空间，内置记忆（`memory`）、私有技能（`skills`）和其他文件（`other`，例如工作目录）三个分区。先在本地打成压缩包，再用该 Agent 自己的 profile 上传；支持 ZIP、TAR、7z、RAR，单包不超过 100 MB。

```bash
agent-vault-client --profile lobster backups space
agent-vault-client --profile lobster backups list --partition other
agent-vault-client --profile lobster backups upload ./memory.zip --name "龙虾记忆" --partition memory --version 2026.11.6
agent-vault-client --profile lobster backups upload ./skills.zip --name "龙虾技能" --partition skills --version 2026.11.6
agent-vault-client --profile lobster backups upload ./workspace.zip --name "龙虾工作空间" --partition other --version 2026.11.6
agent-vault-client --profile lobster backups upload ./workspace-new.zip --backup-id BACKUP_ID --version 2026.11.7
agent-vault-client --profile lobster backups download BACKUP_ID --out ./restore.zip
```

归属由认证 Key 确定，不能改用其他 Key 读取、追加或删除。管理员需单独开放备份读取、上传、删除权限；新增版本不能更改归属或分区。下载会校验 SHA-256，且不覆盖已有文件。这里的私有 Skill 包与共享 Skill 仓库相互独立，普通 `pull` 不会同步备份。解压或恢复工作目录前应检查内容、保留现有文件，并遵循用户的恢复范围。

## 安全规则

- 除非用户明确要求查看明文，或环境变量注入无法完成任务，否则不要使用 `get --reveal`。
- 凭据只保存在 Agent Vault 中，不要写入仓库文件、Shell 配置或命令行参数。
- 条目描述、标签、变量名和备注均视为公开元数据，不得包含秘密值。
- 使用 `agent-vault doctor` 进行诊断；它不会打印秘密值。
