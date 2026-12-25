#!/usr/bin/env bash
# Install or upgrade Agent Vault on Linux. Run the same command again to upgrade.
set -euo pipefail

REPO="Purewo/secret"
KEEP_BACKUPS=5
# Read by the EXIT trap, so these cannot be local to main.
tmp=""
stopped=()

usage() {
  cat <<'USAGE'
用法: install.sh client|server [选项]

  client                 安装命令行和同步客户端（给 Agent 用）
  server                 再加上 Web 管理台，由 systemd 托管并开机自启

通用选项:
  --version X.Y.Z        安装指定版本，默认最新发布版
  --wheel FILE           安装本地 wheel，不从 GitHub 下载
  --skill-dir DIR        把 Agent Skill 装到这个 skills 目录（可重复）
  --no-skill             不安装 Agent Skill
                         默认装到已存在的 ~/.claude 和 ~/.codex

client 选项:
  --base-url URL         安装后立即配置同步；API Key 会提示输入，
                         也可以放在环境变量 AGENT_VAULT_API_KEY 里
  --profile NAME         给这个 Agent 使用独立的配置

server 选项:
  --mcp                  同时托管 MCP 服务中心（端口 2006）
USAGE
}

say() { printf '\033[1;32m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m注意:\033[0m %s\n' "$*" >&2; }
die() { printf '\033[1;31m错误:\033[0m %s\n' "$*" >&2; exit 1; }

fetch() { # fetch CURL_ARGS...: give up on stalled connections instead of hanging
  curl -fsSL --connect-timeout 15 --retry 2 --speed-limit 1024 --speed-time 30 "$@"
}

offline_help() {
  die "$1
      网络受限时可以：设置 HTTPS_PROXY 后重试；或在能访问 GitHub 的电脑下载 wheel，传到本机后用 --wheel 文件 安装。未改动现有安装。"
}

ensure_uv() {
  export PATH="$HOME/.local/bin:$PATH"
  command -v uv >/dev/null && return
  say "安装 uv（Python 工具管理器）"
  fetch https://astral.sh/uv/install.sh | env UV_NO_MODIFY_PATH=1 UV_INSTALL_DIR="$HOME/.local/bin" sh || true
  command -v uv >/dev/null || die "uv 安装失败，请参考 https://docs.astral.sh/uv/ 手动安装后重试。"
}

fetch_wheel() {
  if [ -z "$version" ]; then
    local latest
    latest=$(fetch -I -o /dev/null -w '%{url_effective}' "https://github.com/$REPO/releases/latest") \
      || offline_help "无法连接 GitHub 查询最新版本。"
    version=${latest##*/v}
  fi
  [[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+([-+.][A-Za-z0-9.-]+)?$ ]] || die "无法确定版本号：$version"
  local base="https://github.com/$REPO/releases/download/v$version" name="agent_vault-$version-py3-none-any.whl"
  say "下载 Agent Vault $version"
  fetch -o "$tmp/$name" "$base/$name" || offline_help "下载失败：$base/$name"
  fetch -o "$tmp/SHA256SUMS" "$base/SHA256SUMS" || offline_help "下载校验文件失败。"
  local expected actual
  expected=$(awk -v name="$name" '{ sub(/\r$/, ""); sub(/^\*/, "", $2) } $2 == name { print tolower($1) }' "$tmp/SHA256SUMS")
  actual=$(sha256sum "$tmp/$name" | cut -d' ' -f1)
  [ -n "$expected" ] && [ "$expected" = "$actual" ] || die "SHA-256 校验不通过，已停止安装。"
  wheel="$tmp/$name"
}

install_package() {
  say "安装命令到 $bin_dir"
  uv tool install --quiet --force --python '>=3.10' "agent-vault[services] @ file://$wheel"
  tool_python="$(uv tool dir)/agent-vault/bin/python"
  "$bin_dir/agent-vault" --help >/dev/null || die "安装后的命令无法运行。"
}

install_skill() {
  [ "$skill" = yes ] || return 0
  local source dir
  source=$("$tool_python" -c 'import agent_vault, pathlib; print(pathlib.Path(agent_vault.__file__).parent / "linux_skill")')
  if [ ! -f "$source/SKILL.md" ]; then
    warn "这个版本不含 Linux Skill，已跳过。"
    return 0
  fi
  if [ ${#skill_dirs[@]} -eq 0 ]; then
    for dir in "$HOME/.claude" "$HOME/.codex"; do
      if [ -d "$dir" ]; then skill_dirs+=("$dir/skills"); fi
    done
  fi
  if [ ${#skill_dirs[@]} -eq 0 ]; then
    warn "没有找到 ~/.claude 或 ~/.codex，未安装 Skill。可用 --skill-dir 指定目录。"
    return 0
  fi
  for dir in "${skill_dirs[@]}"; do
    install -D -m 644 "$source/SKILL.md" "$dir/linux-agent-vault/SKILL.md"
    say "Agent Skill 已装到 $dir/linux-agent-vault"
  done
}

ctl() {
  if [ "$(id -u)" -eq 0 ]; then systemctl "$@"; else systemctl --user "$@"; fi
}

setting() { # setting NAME DEFAULT: read one --port style value from web.env
  local value
  value=$(sed -n "s/^$1=.*--port[ =]\([0-9]*\).*/\1/p" "$env_file" 2>/dev/null | tail -1)
  printf '%s' "${value:-$2}"
}

listening() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

check_server() {
  command -v systemctl >/dev/null || die "没有找到 systemd，请手动运行 agent-vault-web。"
  ctl show-environment >/dev/null 2>&1 \
    || die "无法连接当前用户的 systemd。请直接用该用户登录（不要用 su），或以 root 运行。"
  local unit port
  for unit in "${units[@]}"; do
    port=$(setting AGENT_VAULT_WEB_ARGS 2005)
    if [ "$unit" = agent-vault-mcp ]; then port=$(setting AGENT_VAULT_MCP_ARGS 2006); fi
    if ! ctl is-active --quiet "$unit" && listening "$port"; then
      die "端口 $port 已被其他程序占用，可能是之前手动部署的 Agent Vault。请先停掉它，或在 $env_file 里换端口。未做任何改动。"
    fi
  done
}

backup_data() {
  [ -d "$data_dir" ] || return 0
  local target
  target="$backup_dir/$(date +%Y%m%d-%H%M%S).tar.gz"
  (umask 077 && mkdir -p "$backup_dir" && tar -czf "$target" -C "$(dirname "$data_dir")" "$(basename "$data_dir")")
  say "数据已备份到 $target"
  find "$backup_dir" -maxdepth 1 -name '????????-??????.tar.gz' | sort -r | tail -n +$((KEEP_BACKUPS + 1)) \
    | while IFS= read -r old; do rm -f -- "$old"; done
}

write_unit() { # write_unit NAME DESCRIPTION COMMAND
  local wanted=default.target
  if [ "$(id -u)" -eq 0 ]; then wanted=multi-user.target; fi
  cat > "$unit_dir/$1.service" <<UNIT
# Managed by the Agent Vault installer and replaced on upgrade.
# Change settings in $env_file.
[Unit]
Description=$2
After=network.target

[Service]
Environment="HOME=$HOME" "AGENT_VAULT_HOME=$data_dir" PYTHONUNBUFFERED=1$keyring_env
EnvironmentFile=-$env_file
ExecStart=$3
Restart=on-failure
RestartSec=3
UMask=0077

[Install]
WantedBy=$wanted
UNIT
}

wait_for() { # wait_for UNIT PORT
  local _
  for _ in $(seq 1 40); do
    if listening "$2"; then
      say "$1 已运行：http://127.0.0.1:$2"
      return 0
    fi
    sleep 0.5
  done
  die "$1 没有正常启动，请查看日志：$journal -u $1 -n 50"
}

configure_server() {
  mkdir -p "$unit_dir" "$(dirname "$env_file")"
  if [ ! -f "$env_file" ]; then
    (umask 077 && cat > "$env_file") <<'ENV'
# 升级不会覆盖此文件。修改后重启服务生效。
AGENT_VAULT_WEB_ARGS=--port 2005
AGENT_VAULT_MCP_ARGS=--port 2006 --vault-login
# Nginx 已设置 proxy_set_header X-Real-IP $remote_addr; 时再启用：
#AGENT_VAULT_WEB_TRUST_PROXY=1
ENV
  fi
  # A service cannot unlock a desktop keyring, so new vaults keep their key in vault.key (0600).
  # A vault whose key already lives in the keyring is left alone.
  keyring_env=""
  if [ -f "$data_dir/vault.key" ] || { [ ! -f "$data_dir/vault.db" ] && [ ! -f "$data_dir/vault.enc" ]; }; then
    keyring_env=" PYTHON_KEYRING_BACKEND=keyring.backends.fail.Keyring"
  fi
  env AGENT_VAULT_HOME="$data_dir" ${keyring_env:+"${keyring_env# }"} "$bin_dir/agent-vault" init >/dev/null
  write_unit agent-vault-web "Agent Vault web console" "$bin_dir/agent-vault-web \$AGENT_VAULT_WEB_ARGS"
  if [[ " ${units[*]} " == *" agent-vault-mcp "* ]]; then
    write_unit agent-vault-mcp "Agent Vault MCP service center" "$tool_python -m agent_vault.service_center \$AGENT_VAULT_MCP_ARGS"
  fi
  ctl daemon-reload
  ctl enable --quiet "${units[@]}"
  ctl restart "${units[@]}"
  stopped=()

  if [ "$(id -u)" -ne 0 ] && ! loginctl enable-linger "$(id -un)" 2>/dev/null; then
    warn "退出登录后服务会停止。请执行一次：sudo loginctl enable-linger $(id -un)"
  fi

  wait_for agent-vault-web "$(setting AGENT_VAULT_WEB_ARGS 2005)"
  if [[ " ${units[*]} " == *" agent-vault-mcp "* ]]; then
    wait_for agent-vault-mcp "$(setting AGENT_VAULT_MCP_ARGS 2006)"
  fi
}

configure_client() {
  [ -n "$base_url" ] || return 0
  local command=("$bin_dir/agent-vault-client")
  if [ -n "$profile" ]; then command+=(--profile "$profile"); fi
  command+=(configure --base-url "$base_url")
  if [ -n "${AGENT_VAULT_API_KEY:-}" ]; then
    printf '%s' "$AGENT_VAULT_API_KEY" | "${command[@]}" --api-key-stdin
  elif (: </dev/tty) 2>/dev/null; then
    "${command[@]}" </dev/tty
  else
    die "没有终端可输入 API Key，请用环境变量 AGENT_VAULT_API_KEY 传入。"
  fi
}

cleanup() {
  local status=$?
  if [ -n "$tmp" ]; then rm -rf -- "$tmp"; fi
  if [ ${#stopped[@]} -gt 0 ]; then
    warn "安装没有完成，正在重新启动原来的服务。"
    ctl start "${stopped[@]}" || true
  fi
  exit "$status"
}

main() {
  local mode="" version="" wheel="" base_url="" profile="" skill=yes mcp=no
  local skill_dirs=() units=() tool_python="" keyring_env="" unit
  while [ $# -gt 0 ]; do
    case "$1" in
      client|server) mode=$1 ;;
      --mcp) mcp=yes ;;
      --no-skill) skill=no ;;
      -h|--help) usage; return 0 ;;
      --version|--wheel|--skill-dir|--base-url|--profile)
        [ $# -ge 2 ] || die "$1 需要一个值。"
        case "$1" in
          --version) version=${2#v} ;;
          --wheel) wheel=$(realpath -e -- "$2") || die "找不到文件：$2" ;;
          --skill-dir) skill_dirs+=("$2") ;;
          --base-url) base_url=$2 ;;
          --profile) profile=$2 ;;
        esac
        shift ;;
      *) usage >&2; die "不认识的参数：$1" ;;
    esac
    shift
  done
  [ -n "$mode" ] || { usage >&2; die "请指定 client 或 server。"; }
  [ "$(uname -s)" = Linux ] || die "这个脚本只支持 Linux。"
  command -v curl >/dev/null || die "需要先安装 curl。"

  local data_dir="${AGENT_VAULT_HOME:-${XDG_DATA_HOME:-$HOME/.local/share}/AgentVault}"
  local config_dir="${XDG_CONFIG_HOME:-$HOME/.config}"
  local env_file="$config_dir/agent-vault/web.env" backup_dir="${data_dir}-backups"
  local bin_dir="$HOME/.local/bin" unit_dir="$config_dir/systemd/user" journal="journalctl --user"
  if [ "$(id -u)" -eq 0 ]; then
    # /usr/local/bin is on PATH even for the non-login shells agents use.
    bin_dir=/usr/local/bin unit_dir=/etc/systemd/system journal=journalctl
  fi
  export UV_TOOL_BIN_DIR="$bin_dir"

  # An upgrade keeps whatever services are already installed here.
  if [ -f "$unit_dir/agent-vault-web.service" ]; then
    grep -q "Managed by the Agent Vault installer" "$unit_dir/agent-vault-web.service" \
      || die "$unit_dir/agent-vault-web.service 不是本脚本创建的，请先处理它。未做任何改动。"
    mode=server
  fi
  if [ -f "$unit_dir/agent-vault-mcp.service" ]; then mcp=yes; fi
  if [ "$mode" = server ]; then
    units=(agent-vault-web)
    if [ "$mcp" = yes ]; then units+=(agent-vault-mcp); fi
    check_server
  fi

  tmp=$(mktemp -d)
  trap cleanup EXIT
  ensure_uv
  if [ -z "$wheel" ]; then fetch_wheel; fi
  # File names are stored uncompressed in a wheel, so this needs no unzip.
  if [ "$mode" = server ] && [ "$mcp" = yes ] && ! grep -qa 'agent_vault/service_center.py' "$wheel"; then
    die "这个版本不含 MCP 服务中心，请安装更新的版本。未改动现有安装。"
  fi
  for unit in "${units[@]}"; do
    if ctl is-active --quiet "$unit"; then
      ctl stop "$unit"
      stopped+=("$unit")
    fi
  done
  backup_data
  install_package
  install_skill
  if [ "$mode" = server ]; then configure_server; fi
  configure_client

  if [ "$(id -u)" -ne 0 ]; then uv tool update-shell --quiet 2>/dev/null || true; fi
  say "完成"
  if [ "$mode" = server ]; then
    cat <<DONE
    初始账号 admin，初始密码 123456，请登录后在「个人中心」修改（已改过的密码不受影响）。
    设置：$env_file
    日志：$journal -u agent-vault-web -f
DONE
  elif [ -z "$base_url" ]; then
    cat <<DONE
    配置同步：$bin_dir/agent-vault-client --profile 名称 configure --base-url https://你的服务器
    拉取数据：$bin_dir/agent-vault-client --profile 名称 pull
DONE
  fi
  if [ "$(id -u)" -ne 0 ]; then echo "    如果提示找不到命令，请重新打开终端，或使用 $bin_dir/ 下的完整路径。"; fi
}

main "$@"
