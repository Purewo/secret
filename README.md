# Agent Vault

一个给 Codex / Claude 使用的小型本地保险库。它把敏感值加密保存在当前用户的数据目录，默认只通过变量名注入子进程环境变量，避免把密码、token、账号信息反复暴露在聊天上下文里。

## 安装与初始化

客户端和服务端目前共用同一个 Python 发布包。安装后可以按需要使用 `agent-vault-web` 启动管理服务，或使用 `agent-vault-client` 进行离线同步；两者使用同一套存储与 API Key 权限模型。

```powershell
uv sync --dev --python 3.12
uv run agent-vault init
```

## Linux 安装

一条命令完成安装，再运行一次就是升级。脚本会校验 SHA-256，升级前把数据目录备份到旁边的 `AgentVault-backups`（保留最近 5 份）。备份里可能包含解密密钥，请像保险柜本身一样保管。

给 Agent 使用的客户端：

```bash
curl -fsSL https://github.com/Purewo/secret/releases/latest/download/install.sh | bash -s -- client
```

也可以同时配好同步，API Key 会提示输入，不会显示在屏幕上：

```bash
curl -fsSL https://github.com/Purewo/secret/releases/latest/download/install.sh | bash -s -- client --profile lobster --base-url https://your-vault.example
```

服务端，包含 systemd 托管和开机自启；加上 `--mcp` 会同时托管 MCP 服务中心：

```bash
curl -fsSL https://github.com/Purewo/secret/releases/latest/download/install.sh | bash -s -- server --mcp
```

- 普通用户安装到 `~/.local/bin`，使用用户级 systemd；root 安装到 `/usr/local/bin`，使用系统级 systemd。
- 端口、`--trust-proxy` 等设置写在 `~/.config/agent-vault/web.env`，升级不会覆盖。
- 发现 `~/.claude` 或 `~/.codex` 时会自动装好 `linux-agent-vault` Skill；其他 Agent 用 `--skill-dir 目录` 指定，不需要时用 `--no-skill`。
- 访问 GitHub 受限时，先在别的电脑下载 `install.sh` 和 wheel 传上去，再运行 `bash install.sh client --wheel ./agent_vault-版本-py3-none-any.whl`；依赖下载慢时，可以在命令前加 `UV_DEFAULT_INDEX=https://pypi.tuna.tsinghua.edu.cn/simple`。
- 端口已被占用，或已有手动创建的同名 systemd 服务时，脚本会直接停下，不改动现有部署。
- 没有系统钥匙串的服务器上，保险柜密钥和客户端 API Key 会保存为仅本人可读的文件（`0600`）。

发布新版本时，需要把 `release/linux/install.sh` 和 wheel、`SHA256SUMS` 一起上传到 Release。

## Web 管理台

### 服务中心与 CyberStream

在侧栏打开“服务中心”，选择“管理 API 密钥”，在对应 Key 的权限中勾选 **服务中心 → CyberStream**。一次勾选授权该服务当前和以后新增的全部操作。操作按找片与看片单、资源库、剧集与播放、收藏与续看、字幕、站外资源搜索、扫描与任务、资料整理八类展示。新 Key 默认没有服务权限。旧 Key 已获得的片库查询权限自动映射到 CyberStream 服务，其余旧 Key 仍需手动授权。运行 MCP 的进程与 Web 管理台应使用同一个保险库数据目录。

从源码启动 MCP，下面假定已把 CyberStream 的服务端访问令牌存入保险库变量 `CYBERSTREAM_API_TOKEN`。该令牌只由服务中心使用。给 Agent 配置的是上一步授权的 Servercenter API Key。

```powershell
uv run --extra services agent-vault run CYBERSTREAM_API_TOKEN -- python -m agent_vault.service_center
```

启用账号登录的 CyberStream 实例也可以使用 `uv run --extra services python -m agent_vault.service_center --vault-login`。服务中心使用保险柜中保存的 `CYBERSTREAM_BACKEND_USERNAME` 和 `CYBERSTREAM_BACKEND_PASSWORD` 建立并复用服务端会话。调用方只提交自己的保险柜 Key。

个人服务中心连接使用 `/mcp` 总入口，影视专用连接使用 `/mcp/cyberstream`。两者共用保险柜 Key；专用入口只允许调用该服务，缺少服务授权返回 HTTP 403。管理台显示两个完整地址。本机默认入口为 `http://127.0.0.1:2006/mcp`。传输方式为 Streamable HTTP，认证头为 `Authorization: Bearer <Servercenter API Key>`。部署时将 `/mcp` 及 `/mcp/` 下的子路径原样反向代理到本机监听地址，并将上游 Host 设为本机地址。可以用 `--port` 更改监听端口。默认 CyberStream 上游来自其项目配置 `https://pioneer.fan:884/api/v1`，也可以在启动前用 `CYBERSTREAM_API_BASE` 指定其他实例的 API 根地址。

Agent 先用 `search_tools` 搜索“最近入库”或“片名”，单一命中可直接读取参数，多项命中只返回摘要。搜索 CyberStream 可列出八个分类，搜索分类名可浏览该分类的所有操作。用 `describe_tool` 查看详情。调用 `call_tool` 的示例参数如下。省略 `keyword` 会按入库时间倒序返回最近影片。

```json
{"operation":"cyberstream.movies.search","arguments":{"keyword":"星际","page":1,"page_size":5}}
```

上传本地字幕时，先查影片，再用 `cyberstream.movies.resources` 选中对应版本或集数的 **resource_id**。使用自己的保险柜 profile 运行以下命令，文件内容由客户端读取传输。要设为默认字幕，可加 `--set-default`。

```powershell
uv run --extra services agent-vault-client --profile muse upload-subtitle RESOURCE_ID "D:\Subtitles\影片.zh.srt"
```

其他 MCP 客户端可调用 `cyberstream.subtitles.upload`，传入 `resource_id`、`filename`、原始文件字节的 `content_base64` 和可选的 `set_default`。支持 SRT、ASS、SSA、VTT、SUB、SUP，单文件上限 20 MiB。传输时由程序编码，避免把文件内容写进对话。

### 挂载远程 MCP 服务

任何支持 Streamable HTTP 的 MCP 服务都可以挂载，无需修改代码：

1. 在“服务中心”点击“挂载 MCP 服务”，填写名称、服务标识、MCP 地址和 Bearer Token。保存后会立即连接并列出发现的工具。
2. 在 API 密钥的“权限 → 服务中心”中勾选该服务。新挂载的服务默认不对任何 Key 开放，勾选后可调用其全部工具，包括上游以后新增的工具。

Agent 有两种使用方式，认证都用自己的保险柜 Key：

- 总入口 `/mcp`：与 CyberStream 一起用 `search_tools`、`describe_tool`、`call_tool` 查找和调用，操作名为 `服务标识.工具名`。
- 专用入口 `/mcp/服务标识`：`tools/list` 直接返回上游的原生工具。

Token 用保险柜数据密钥加密，存放在数据目录的 `Services/services.db`，不进入保险柜条目，也不参与客户端同步；管理接口只返回是否已设置。公网地址须使用 HTTPS，本机和内网 IP 可用 HTTP。工具列表缓存 60 秒。删除服务会同时移除各 Key 对它的授权。

当前只转发工具，不转发 MCP 的 resources、prompts 和进度通知。每次调用使用独立的上游会话，超时为 80 秒（须短于反向代理的读取超时），失败不自动重试；依赖跨调用会话状态的服务不适用。

### 启动管理台

启动只监听本机的 Web 管理台：

```powershell
uv run --no-sync python -m agent_vault.web --open
```

重新执行过 `uv sync` 或安装发布版后，也可以使用更短的 `agent-vault-web --open`。

默认地址为 `http://127.0.0.1:2005`，与自建服务器上的应用监听端口一致；公网入口仍是 Nginx 的 `https://pioneer.fan:85`。初始账号为 `admin`，初始密码为 `123456`。

登录失败按客户端 IP 限流（每分钟 8 次）。部署在本机反向代理之后时，应用默认只能看到代理的地址，所有访客会共用同一个额度，他人连续输错会让管理员也无法登录。请先在 Nginx 对应的 `location` 中覆盖真实 IP 头，再用 `--trust-proxy` 或环境变量 `AGENT_VAULT_WEB_TRUST_PROXY=1` 启动管理台：

```nginx
proxy_set_header X-Real-IP $remote_addr;
```

两步缺一不可：未配置该头就开启信任，外部请求可以伪造 IP 绕过限流。应用只接受来自本机代理的 `X-Real-IP`，缺失或无效时回退到按代理地址限流。

登录后进入侧栏「个人中心」的「登录安全」，输入当前密码、新密码和确认密码即可修改密码（8–256 个字符）。修改后所有 Web 会话失效，需使用新密码重新登录；API Key 不受影响。

Web 密码以加盐 PBKDF2-SHA256 哈希单独保存在数据目录的 `web_auth.json`，不进入内容库或同步数据，服务重启后继续生效。下面的环境变量用于指定用户名和首次启动的初始密码；已有密码文件时，密码环境变量不会覆盖已保存的密码。不要把正式密码写进仓库：

```powershell
$env:AGENT_VAULT_WEB_USERNAME = "your-admin-name"
$env:AGENT_VAULT_WEB_PASSWORD = "your-strong-password"
uv run --no-sync python -m agent_vault.web --open
```

Web 页面默认只读取秘密变量的名称、标签和公开备注。登录后可以打开资源详情，并对单个变量执行明确的“显示”或“复制”操作；页面不会批量加载明文，详情关闭后会清空已显示内容。新秘密通过本机 HTTP 请求提交后直接交给现有加密存储层。默认服务仅绑定 `127.0.0.1`；不要在使用初始密码时改为公网监听地址。

资源还支持一级分类：新建分类（如“服务器”“游戏”）后，可以在资源页按分类筛选，也可以在“整理分类”中勾选多个资源批量移动。内置“其他”是默认分类，历史资源和未指定分类的新资源都会显示在这里；标签仍然用于更细粒度的搜索。

## API Key 与远程 Agent

管理台「个人中心」的「API 密钥」页签可以为受信任的 Agent 创建 API Key。新 Key 默认没有任何权限，管理员需要在“权限管理”中分别开放秘密内容分类、Skill 分类和 Agent 记忆权限。秘密内容可只读、可新增，删除权限独立配置；Skill 读取和上传也按分类分别配置；Agent 记忆的读取、上传和删除权限独立配置。管理员可以随时通过小眼睛查看、复制或撤销。

API Key 使用标准 Bearer 认证：

```text
Authorization: Bearer avk_...
```

浏览器管理接口（例如 `/api/snapshot` 和 `/api/api-keys`）只接受管理员会话；Agent 通过 `/api/v1/sync/*` 和 `/api/v1/skills/*` 使用 Bearer Key。Key 只能访问被授权分类，不能枚举或创建其他 Key。

API Key 不能新建保险柜或 Skill 分类，即使拥有“全部分类”权限也不行；分类只能由管理员在 Web 管理台创建。管理员为 Key 指定分类时，除明确选择“全部分类”外，只能选已存在的分类。Key 可以在获准的现有分类中新增条目；移动已有条目需要对原分类有读取权限、对目标分类有新增权限，未知分类不会被自动创建。

拥有某个内容分类删除权限的 API Key 可以调用 `DELETE /api/v1/entries/{entry_id}`，永久删除该条目及其全部秘密变量；未授权分类不能删除。后续 `pull` 会返回条目和变量的删除记录，更新后的客户端会从本地副本移除它们。已离线且尚未更新或同步的其他客户端不会被远程强制清除。

本地同步客户端目前先以 CLI 形式提供：

```powershell
uv run --no-sync python -m agent_vault.client configure --base-url https://your-vault.example --api-key-stdin
uv run --no-sync python -m agent_vault.client pull
uv run --no-sync python -m agent_vault.client push-entry japan_server
```

客户端把 Base URL 写入本地 Client 配置，把 API Key 写入独立系统 keyring（没有 keyring 的 Linux 服务器上写入仅本人可读的 `api.key`）；本地拉取后的数据由本地保险柜负责读取和环境变量注入。同步失败时会返回服务端的具体原因，例如分类无权限、写入权限不足或版本冲突。

多 Agent 在同一台电脑上使用时，为每个 Agent 配置独立客户端 profile，避免覆盖彼此的 API Key。例如：

```powershell
agent-vault-client --profile codex configure --base-url https://pioneer.fan:85 --api-key-stdin
agent-vault-client --profile codex pull
```

默认 profile 与旧版客户端完全兼容；命名 profile 的配置在 `Client/profiles/PROFILE/sync.json`，密钥使用单独的系统 keyring 槽位。普通 `pull` 仍是主动操作，不会在后台自动覆盖本地数据。

不同条目可以各有一个同名字段。少数历史保险柜在不同机器上已经把同一个全局脚本引用分给不同条目。核对双方的条目归属后，可以在本机相应 profile 的 `sync.json` 中保存引用对应关系，例如 `"reference_aliases": {"cloud_ref": {"entry": "account_a", "local": "existing_local_ref"}}`。这份配置仅含名称。该 profile 的拉取、推送和删除会使用这份对应关系，已有脚本继续用各自的引用。更换同一服务的 API Key 会保留映射。

## Skill 仓库

Web 管理台的「Skill 仓库」页面可以新建分类并上传 Skill ZIP。每个 Skill 需要名称、简介和版本号；ZIP 的根目录或单一顶层目录必须包含非空 `SKILL.md`。同一个 Skill 可追加版本，旧版本保持可下载。服务端保存上传时间、下载次数、包大小、SHA-256 和运行环境提示；ZIP 上传上限为 25 MB，解压后上限为 100 MB。脚本文件会触发环境依赖提示，也可以在上传时手动指定。

Skill 的元数据保存在独立的 `Skills/skills.db`，原包保存在 `Skills/packages/`。它们不写入保险柜内容数据库，也不随 `agent-vault-client pull` 同步。管理员可在 API Key 权限管理中按分类分别授权读取和上传；默认两者都不开放。分类上传权限也允许修改该分类内 Skill 的名称和简介，只读 Key 不能修改。已有 Skill 的新版本只能追加到原分类，Agent 不能借上传移动 Skill 分类；上传时提供名称或简介会更新对应字段，省略则保留原值。

仅修改文案时使用 `skills update`，无需重新上传 ZIP 或新增版本。该接口只接受 `name`、`description`，不能修改分类、版本或包内容。Skill 简介默认使用中文，产品名可以保留原名。

Agent 使用 Bearer API Key 分步查询和下载：

```text
GET /api/v1/skills/categories
GET /api/v1/skills?category=documents
GET /api/v1/skills/{skill_id}
POST /api/v1/skills/{skill_id}/metadata
GET /api/v1/skills/{skill_id}/versions/{version}/download
POST /api/v1/skills/upload?name=...&description=...&version=...&category=...
```

详情返回 `download_url` 相对路径。下载时仍需发送 `Authorization: Bearer ...`，不要把 API Key 拼进下载 URL。浏览器管理员会话可直接从 Skill 详情下载 ZIP。

已配置的本地客户端也可以按需浏览或下载，下载时会验证 SHA-256；Skill 包不会在普通 `pull` 中自动同步：

```powershell
agent-vault-client skills categories
agent-vault-client skills list --category documents
agent-vault-client skills info SKILL_ID
agent-vault-client skills download SKILL_ID --version 1.0.0 --out .\my-skill.zip
agent-vault-client --profile codex skills upload .\my-skill.zip --name "My Skill" --description "简介" --version 1.0.0 --category __other__
agent-vault-client --profile codex skills update SKILL_ID --description "通过保险柜安全管理远程服务。"
```

## Agent 备份空间

每个 API Key 对应一个独立的 Agent 备份空间，内置 `memory`（记忆）、`skills`（此 Agent 私有的 Skill）和 `other`（工作空间、配置等）三个分区。每个分区可保存多个压缩包，每个备份可追加历史版本。例如，“龙虾”的记忆、技能目录和工作目录可分别打包上传到三个分区；服务端保存原包，不会采集、执行或自动恢复 Agent 文件。

管理台上传弹窗同时显示三个拖放区域：选择所属 Key、填写一次备份名称和版本号后，将压缩包分别拖入对应区域即可一并上传，也可只上传部分分区。每个区域显示独立结果，部分失败时仅重试未成功的分区；追加已有备份的版本时，只更新原分区。

管理台首页按 Agent 展示卡片，同一 Key 的三个分区归到一张卡片。点击卡片即可编辑已有压缩包的名称和备注、查看历史版本或追加文件；从卡片上传时自动固定所属 Key。名称和备注可独立保存，不需要重新上传，也不会改变原分区、归属和历史版本。

**所有新备份必须绑定一个有效且启用的 API Key。** Agent API 只从 Bearer 认证确定归属，不接受 `owner_key_id` 参数；拥有全部分类或备份权限的其他 Key 也不能列出、读取、下载、追加或删除该空间的数据，猜中备份 ID 同样返回 404。归属与分区在追加版本时不能更改。管理员浏览器会话可以统一维护空间，上传时必须选择所属 Key。

管理员在 API Key 权限管理中分别开放 `backup_read`、`backup_upload`、`backup_delete`，默认关闭。这些权限仅作用于该 Key 自己的空间。旧 `memory_read`、`memory_upload`、`memory_delete` 字段作为兼容别名保留。停用 Key 后不能再通过它访问空间，备份仍保留原归属；仍绑定备份的 Key 不能永久删除，须先由管理员清理备份。

备份继续独立保存在 `MemoryBackups/memory_backups.db` 与 `MemoryBackups/packages/`，不进入秘密内容库或共享 Skill 仓库，也不随普通 `pull` 同步。升级会原地增加归属和分区字段，保留旧版本、文件及下载次数。无法推断所属 Key 的旧备份标为“待绑定”，仅管理员可见；管理员在版本详情中绑定一次后才对所属 Agent 开放，不能更换归属。

单个压缩包最大 100 MB，所有分区均支持 ZIP、TAR、TAR.GZ/TGZ、TAR.BZ2/TBZ2、TAR.XZ/TXZ、7z 和 RAR，不要求包含 `SKILL.md`。ZIP/TAR 校验路径、链接、条目数量及展开大小；7z/RAR 校验文件签名后原样保存，不解析包内文件。每个版本记录文件名、压缩格式、上传时间、大小、SHA-256 和下载次数；客户端下载会校验 SHA-256，并拒绝覆盖已有文件。

```text
GET    /api/v1/agent-backups/space
GET    /api/v1/agent-backups?partition=other
POST   /api/v1/agent-backups/upload?name=Lobster&partition=other&version=2026.11.6&filename=workspace.zip
GET    /api/v1/agent-backups/{backup_id}
POST   /api/v1/agent-backups/{backup_id}/metadata
GET    /api/v1/agent-backups/{backup_id}/versions/{version}/download
DELETE /api/v1/agent-backups/{backup_id}
```

追加版本时提供 `backup_id` 与新 `version`，省略 `partition` 则沿用原分区。浏览器管理台使用 `/api/agent-backups/*` 会话接口，并可通过 `POST /api/agent-backups/{backup_id}/bind` 为旧备份绑定 Key。旧 `/api/v1/memory-backups/*` 接口保留相同的 Key 隔离规则。

```powershell
agent-vault-client --profile lobster backups space
agent-vault-client --profile lobster backups list --partition other
agent-vault-client --profile lobster backups upload .\memory.zip --name "龙虾记忆" --partition memory --version 2026.11.6
agent-vault-client --profile lobster backups upload .\skills.zip --name "龙虾技能" --partition skills --version 2026.11.6
agent-vault-client --profile lobster backups upload .\workspace.zip --name "龙虾工作空间" --partition other --version 2026.11.6
agent-vault-client --profile lobster backups upload .\workspace-new.zip --backup-id BACKUP_ID --version 2026.11.7
agent-vault-client --profile lobster backups download BACKUP_ID --version 2026.11.6 --out .\restore.zip
```

客户端 `memory` 命令保留为 `backups` 的兼容别名。每个 profile 需先配置对应 Agent 的 Key，配置与密钥均遵循已有独立 profile／系统 keyring 规则。

存储上，内容数据使用 SQLite `vault.db`，秘密值仍由 Fernet 加密；API Key 使用独立的 `ApiKeys/api_keys.db` 和独立系统 keyring 密钥，绝不写入内容数据库。首次启动 SQLite 后会从旧 `vault.enc` 自动迁移，旧文件会保留作为迁移来源。

Linux 的安装和升级见[「Linux 安装」](#linux-安装)。

面向 Codex / Claude 的 Windows Agent Vault Skill 也随 Release 提供，下载 `agent-vault-windows-skill-0.5.0.zip` 后，将其中的 `windows-agent-vault` 目录放入对应的 skills 目录即可。Skill 只包含调用规则和无凭据脚本，不包含任何本机保险柜数据。

最低支持 Python 3.10。

默认 vault 文件位置：

```text
Windows: %LOCALAPPDATA%\AgentVault\vault.enc
Linux:   ~/.local/share/AgentVault/vault.enc
```

Windows 上加密用的数据密钥保存在 Windows Credential Manager 中，不写入项目目录。

在 Linux/macOS 上会优先使用系统 keyring；如果无桌面/无 keyring 后端不可用，会退回到本地 `vault.key` 文件。该文件默认位于同一个用户数据目录，Linux 权限会设置为 `0600`，目录为 `0700`。这比系统 keyring 弱一些，但能在服务器环境直接使用。

## 基本用法

保存秘密值：

```powershell
"your-secret-value" | uv run agent-vault set server_password --value-stdin --tag server --note "SSH password"
```

查看变量名和元信息，不显示明文：

```powershell
uv run agent-vault list
uv run agent-vault get server_password
```

创建一个带公开简介的条目。条目可以是服务器、账号、API、网站或任意资源：

```powershell
uv run agent-vault entry set japan_server --description "日本三网优化服务器" --tag server --tag japan
```

把已有变量归到条目，不读取或重写秘密值：

```powershell
uv run agent-vault entry assign japan_server server_ip server_user server_password
```

列出所有条目，或查看条目关联的变量名：

```powershell
uv run agent-vault entry list
uv run agent-vault entry show japan_server
```

条目简介、标签和变量名默认可见，方便 Codex / Claude 查询；变量值仍不会显示。

给命令注入环境变量，不由 `agent-vault` 输出明文：

```powershell
uv run agent-vault run server_password -- powershell -NoProfile -Command "$env:server_password.Length"
```

注意：`run` 只能保证 `agent-vault` 自己不打印明文。如果后面的子命令主动输出环境变量，明文仍会出现在终端和聊天上下文里。

特殊情况下显式输出明文：

```powershell
uv run agent-vault get server_password --reveal
```

删除秘密：

```powershell
uv run agent-vault delete server_password --yes
```

诊断本机状态，不输出任何秘密值：

```powershell
uv run agent-vault doctor
```

## 给代理的规则

- 优先使用 `agent-vault run NAME -- COMMAND ...`。
- 需要查找可用资源时，先使用 `agent-vault entry list` 和 `agent-vault entry show ENTRY_ID`。
- 不要使用 `get --reveal`，除非用户明确要求或当前任务无法通过环境变量注入完成。
- 不要把 `get --reveal` 的输出粘贴进聊天、日志、README、测试快照或提交信息。
- 使用 `run` 时，子命令也不应打印敏感环境变量本身。
- 条目名称支持中文、英文、数字、空格和 `_ - . · ( )`，需以文字或数字开头；在命令行里使用含空格的名称时要加引号。服务器和所有同步客户端都要更新到支持中文条目的版本，旧版客户端拉取到中文条目会报错。
- 条目可以在网页详情里改名，或用 `agent-vault entry rename 旧名称 新名称`；变量名和脚本引用不变。使用同步时请在服务器的网页上改名，再到各客户端执行 `pull`；如果 `sync.json` 的 `reference_aliases` 引用了旧名称，需要先手动改成新名称。
- 变量名必须匹配 `[A-Za-z_][A-Za-z0-9_]*`，例如 `server_password`、`github_token`。
- Windows 环境变量大小写不敏感，因此不允许同时保存 `server_password` 和 `SERVER_PASSWORD`。

## 测试

```powershell
uv run pytest
```
