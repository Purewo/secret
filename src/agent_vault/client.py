from __future__ import annotations

import argparse
import asyncio
import getpass
import hashlib
import json
import os
import re
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Sequence

import keyring

from .storage import Vault, VaultError, _is_windows, default_vault_home, validate_entry_id, validate_name

CLIENT_DIR_NAME = "Client"
CLIENT_CONFIG_NAME = "sync.json"
CLIENT_KEY_NAME = "api.key"
CLIENT_KEYRING_SERVICE = "agent-vault-sync-client"
CLIENT_KEYRING_USERNAME = "remote-api-key"
CLIENT_PROFILE_ENV = "AGENT_VAULT_CLIENT_PROFILE"
PROFILE_RE = re.compile(r"[A-Za-z0-9_-]{1,40}\Z")


class SyncClientError(Exception):
    pass


class ReferenceAliases:
    """Profile-local translations for historical script references. Never store values."""

    def __init__(self, config):
        self.incoming = {}
        self.outgoing = {}
        for remote, match in config.get("reference_aliases", {}).items():
            local = validate_name(match["local"])
            owner = validate_entry_id(match["entry"])
            remote = validate_name(remote)
            if local.casefold() in self.outgoing or remote.casefold() in self.incoming:
                raise SyncClientError("同步引用映射不唯一，请核对配置。")
            self.incoming[remote.casefold()] = (local, owner)
            self.outgoing[local.casefold()] = (remote, owner)

    def translate(self, name, owner, *, to_local):
        direct, reverse = (self.incoming, self.outgoing) if to_local else (self.outgoing, self.incoming)
        key = name.casefold()
        if key in direct:
            target, bound_owner = direct[key]
            if owner != bound_owner:
                raise SyncClientError(f"脚本引用 {name} 的条目归属已改变，请重新核对映射。")
            return target
        if key in reverse:
            raise SyncClientError(f"脚本引用 {name} 已被另一条映射使用，请先核对。")
        return name


class SyncClient:
    def __init__(self, home: Path | None = None, profile: str | None = None) -> None:
        selected_profile = profile if profile is not None else os.environ.get(CLIENT_PROFILE_ENV, "default")
        if not PROFILE_RE.fullmatch(selected_profile):
            raise SyncClientError("Client profile must use 1–40 letters, digits, underscores or hyphens.")
        self.profile = selected_profile
        self.keyring_username = CLIENT_KEYRING_USERNAME if selected_profile == "default" else f"{CLIENT_KEYRING_USERNAME}:{selected_profile}"
        self.vault = Vault(home)
        base = Path(home) if home is not None else default_vault_home()
        self.home = base / CLIENT_DIR_NAME if selected_profile == "default" else base / CLIENT_DIR_NAME / "profiles" / selected_profile
        self.config_path = self.home / CLIENT_CONFIG_NAME
        self.key_path = self.home / CLIENT_KEY_NAME

    def configure(self, base_url: str, api_key: str) -> None:
        base_url = base_url.strip().rstrip("/")
        if not base_url.startswith(("http://", "https://")):
            raise SyncClientError("Base URL must start with http:// or https://.")
        if not api_key.strip():
            raise SyncClientError("API key cannot be empty.")
        previous = self._config()
        config = {"base_url": base_url, "cursor": 0, "entry_revisions": {}}
        if previous.get("base_url") == base_url and previous.get("reference_aliases"):
            config["reference_aliases"] = previous["reference_aliases"]
        self._save_api_key(api_key.strip())
        self._save_config(config)

    def status(self) -> dict[str, Any]:
        config = self._config()
        return {
            "profile": self.profile,
            "configured": bool(config.get("base_url") and self._api_key()),
            "base_url": config.get("base_url", ""),
            "cursor": config.get("cursor", ""),
            "local_vault": str(self.vault.home),
        }

    def pull(self) -> dict[str, Any]:
        config = self._config_required()
        cursor = config.get("cursor", "")
        query = f"?cursor={urllib.parse.quote(str(cursor))}" if cursor else ""
        payload = self._request("GET", f"/api/v1/sync/pull{query}")
        aliases = ReferenceAliases(config)
        self.vault.init()
        for category in payload.get("categories", []):
            if category.get("id") == "__other__":
                continue
            self.vault.set_category(category["id"], category["name"], color=category.get("color", "mint"))
        pulled_entries = 0
        pulled_records = 0
        for entry in payload.get("entries", []):
            category = entry.get("category") or None
            self.vault.set_entry(entry["id"], entry.get("description", ""), tags=entry.get("tags", []), category=category)
            pulled_entries += 1
            for variable in entry.get("variables", []):
                name = aliases.translate(variable["name"], entry["id"], to_local=True)
                label = variable.get("field_name") or (variable["name"] if name != variable["name"] else None)
                self.vault.set_secret(name, variable["value"], note=variable.get("note", ""), tags=variable.get("tags", []),
                                      entry=entry["id"], field_name=label, sync_owner=name == variable["name"])
                pulled_records += 1
        for variable in payload.get("unassigned", []):
            name = aliases.translate(variable["name"], None, to_local=True)
            self.vault.set_secret(name, variable["value"], note=variable.get("note", ""), tags=variable.get("tags", []), entry=None)
            pulled_records += 1
        present = {v["name"] for e in payload.get("entries", []) for v in e.get("variables", [])}
        present.update(v["name"] for v in payload.get("unassigned", []))
        for tombstone in payload.get("deleted_records", []):
            if tombstone["name"] in present:
                continue
            name = aliases.translate(tombstone["name"], tombstone.get("entry"), to_local=True)
            try:
                if name != tombstone["name"] and self.vault.get_secret(name).get("entry") != tombstone.get("entry"):
                    raise SyncClientError(f"本机引用 {name} 的归属已改变，已保留。")
                self.vault.delete_secret(name)
            except VaultError:
                pass
        revisions = config.setdefault("entry_revisions", {})
        for tombstone in payload.get("deleted_entries", []):
            entry_id = tombstone["id"]
            try:
                self.vault.delete_entry(entry_id)
            except VaultError:
                pass
            revisions.pop(entry_id, None)
        for entry in payload.get("entries", []):
            if entry.get("revision") is not None:
                revisions[entry["id"]] = entry["revision"]
        config["cursor"] = payload.get("cursor", cursor)
        self._save_config(config)
        return {"entries": pulled_entries, "records": pulled_records, "cursor": config["cursor"]}

    def push_entry(self, entry_id: str) -> dict[str, Any]:
        config = self._config_required()
        aliases = ReferenceAliases(config)
        local_entry = self.vault.get_entry(entry_id)
        variables = []
        for public_record in local_entry.get("records", []):
            full_record = self.vault.get_secret(public_record["name"])
            name = aliases.translate(full_record["name"], entry_id, to_local=False)
            label = full_record.get("field_name") or (full_record["name"] if name != full_record["name"] else None)
            variables.append(
                {
                    "name": name,
                    **({"field_name": label} if label else {}),
                    "value": full_record["value"],
                    "note": full_record.get("note", ""),
                    "tags": full_record.get("tags", []),
                }
            )
        category = local_entry.get("category") or "__other__"
        response = self._request(
            "POST",
            f"/api/v1/entries/{urllib.parse.quote(entry_id, safe='')}/push",
            {
                "description": local_entry["description"],
                "tags": local_entry.get("tags", []),
                "category": category,
                "expected_revision": config.get("entry_revisions", {}).get(entry_id),
                "variables": variables,
            },
        )
        for result in response.get("results", []):
            if result.get("ok") and result.get("revision") is not None:
                config.setdefault("entry_revisions", {})[entry_id] = result["revision"]
        self._save_config(config)
        return response

    def skill_categories(self) -> dict[str, Any]:
        return self._request("GET", "/api/v1/skills/categories")

    def list_skills(self, category: str | None = None) -> dict[str, Any]:
        query = "?category=" + urllib.parse.quote(category, safe="") if category else ""
        return self._request("GET", f"/api/v1/skills{query}")

    def skill_info(self, skill_id: str) -> dict[str, Any]:
        return self._request("GET", f"/api/v1/skills/{urllib.parse.quote(skill_id, safe='')}")

    def update_skill(self, skill_id: str, *, name: str | None = None,
                     description: str | None = None) -> dict[str, Any]:
        payload = {key: value for key, value in {"name": name, "description": description}.items() if value is not None}
        if not payload:
            raise SyncClientError("Provide a Skill name or description to update.")
        return self._request("POST", f"/api/v1/skills/{urllib.parse.quote(skill_id, safe='')}/metadata", payload)

    def download_skill(self, skill_id: str, version: str | None = None, output: Path | None = None) -> dict[str, Any]:
        detail = self.skill_info(skill_id)["skill"]
        selected = next((item for item in detail["versions"] if item["version"] == version), None) if version else next(iter(detail["versions"]), None)
        if selected is None:
            raise SyncClientError("Requested Skill version was not found.")
        destination = Path(output) if output is not None else Path.cwd() / f"{skill_id}-{selected['version']}.zip"
        if destination.exists():
            raise SyncClientError(f"File already exists: {destination}")
        url = self._config_required()["base_url"] + selected["download_url"]
        request = urllib.request.Request(url, method="GET")
        request.add_header("Authorization", f"Bearer {self._api_key()}")
        digest = hashlib.sha256()
        created = False
        try:
            destination.parent.mkdir(parents=True, exist_ok=True)
            with urllib.request.urlopen(request, timeout=120) as response, destination.open("xb") as target:
                created = True
                while block := response.read(1024 * 1024):
                    target.write(block)
                    digest.update(block)
            if digest.hexdigest() != selected["sha256"]:
                destination.unlink(missing_ok=True)
                raise SyncClientError("Skill package checksum mismatch.")
        except urllib.error.HTTPError as exc:
            try:
                message = json.loads(exc.read().decode("utf-8")).get("error", f"HTTP {exc.code}")
            except (OSError, json.JSONDecodeError):
                message = f"HTTP {exc.code}"
            raise SyncClientError(message) from exc
        except OSError as exc:
            if created:
                destination.unlink(missing_ok=True)
            raise SyncClientError(f"Skill download failed: {exc}") from exc
        return {"skill_id": skill_id, "version": selected["version"], "path": str(destination), "sha256": digest.hexdigest()}

    def upload_skill(self, package: Path, *, name: str = "", description: str = "", version: str,
                     category: str = "__other__", environment: str = "auto", environment_note: str = "",
                     skill_id: str | None = None) -> dict[str, Any]:
        package = Path(package)
        if not package.is_file() or package.suffix.lower() != ".zip":
            raise SyncClientError("Select a ZIP package to upload.")
        if package.stat().st_size <= 0 or package.stat().st_size > 25 * 1024 * 1024:
            raise SyncClientError("Skill ZIP must be 1 byte to 25 MB.")
        config = self._config_required()
        query = urllib.parse.urlencode({
            "name": name, "description": description, "version": version, "category": category,
            "environment": environment, "environment_note": environment_note, "skill_id": skill_id or "",
        })
        request = urllib.request.Request(
            f"{config['base_url']}/api/v1/skills/upload?{query}", data=package.read_bytes(), method="POST",
        )
        request.add_header("Authorization", f"Bearer {self._api_key()}")
        request.add_header("Content-Type", "application/zip")
        try:
            with urllib.request.urlopen(request, timeout=120) as response:
                return json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            try:
                message = json.loads(exc.read().decode("utf-8")).get("error", f"HTTP {exc.code}")
            except (OSError, json.JSONDecodeError):
                message = f"HTTP {exc.code}"
            raise SyncClientError(message) from exc
        except (OSError, json.JSONDecodeError) as exc:
            raise SyncClientError(f"Skill upload failed: {exc}") from exc

    def list_agent_backups(self, partition: str | None = None) -> dict[str, Any]:
        query = "?" + urllib.parse.urlencode({"partition": partition}) if partition else ""
        return self._request("GET", "/api/v1/agent-backups" + query)

    def agent_backup_space(self) -> dict[str, Any]:
        return self._request("GET", "/api/v1/agent-backups/space")

    def agent_backup_info(self, backup_id: str) -> dict[str, Any]:
        return self._request("GET", f"/api/v1/agent-backups/{urllib.parse.quote(backup_id, safe='')}")

    def upload_agent_backup(
        self,
        package: Path,
        *,
        version: str,
        name: str = "",
        description: str = "",
        backup_id: str | None = None,
        partition: str | None = None,
    ) -> dict[str, Any]:
        package = Path(package)
        if not package.is_file():
            raise SyncClientError("Select an Agent backup archive to upload.")
        if package.stat().st_size <= 0 or package.stat().st_size > 100 * 1024 * 1024:
            raise SyncClientError("Agent backup archive must be 1 byte to 100 MB.")
        config = self._config_required()
        query = urllib.parse.urlencode({
            "name": name,
            "description": description,
            "version": version,
            "backup_id": backup_id or "",
            "filename": package.name,
            "partition": partition or "",
        })
        request = urllib.request.Request(
            f"{config['base_url']}/api/v1/agent-backups/upload?{query}",
            data=package.read_bytes(),
            method="POST",
        )
        request.add_header("Authorization", f"Bearer {self._api_key()}")
        request.add_header("Content-Type", "application/octet-stream")
        try:
            with urllib.request.urlopen(request, timeout=120) as response:
                return json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            try:
                message = json.loads(exc.read().decode("utf-8")).get("error", f"HTTP {exc.code}")
            except (OSError, json.JSONDecodeError):
                message = f"HTTP {exc.code}"
            raise SyncClientError(message) from exc
        except (OSError, json.JSONDecodeError) as exc:
            raise SyncClientError(f"Agent backup upload failed: {exc}") from exc

    def download_agent_backup(self, backup_id: str, version: str | None = None, output: Path | None = None) -> dict[str, Any]:
        detail = self.agent_backup_info(backup_id)["backup"]
        selected = next((item for item in detail["versions"] if item["version"] == version), None) if version else next(iter(detail["versions"]), None)
        if selected is None:
            raise SyncClientError("Requested Agent backup version was not found.")
        destination = Path(output) if output is not None else Path.cwd() / selected["original_filename"]
        if destination.exists():
            raise SyncClientError(f"File already exists: {destination}")
        url = self._config_required()["base_url"] + selected["download_url"]
        request = urllib.request.Request(url, method="GET")
        request.add_header("Authorization", f"Bearer {self._api_key()}")
        digest = hashlib.sha256()
        created = False
        try:
            destination.parent.mkdir(parents=True, exist_ok=True)
            with urllib.request.urlopen(request, timeout=120) as response, destination.open("xb") as target:
                created = True
                while block := response.read(1024 * 1024):
                    target.write(block)
                    digest.update(block)
            if digest.hexdigest() != selected["sha256"]:
                destination.unlink(missing_ok=True)
                raise SyncClientError("Agent backup checksum mismatch.")
        except urllib.error.HTTPError as exc:
            try:
                message = json.loads(exc.read().decode("utf-8")).get("error", f"HTTP {exc.code}")
            except (OSError, json.JSONDecodeError):
                message = f"HTTP {exc.code}"
            raise SyncClientError(message) from exc
        except OSError as exc:
            if created:
                destination.unlink(missing_ok=True)
            raise SyncClientError(f"Agent backup download failed: {exc}") from exc
        return {"backup_id": backup_id, "version": selected["version"], "path": str(destination), "sha256": digest.hexdigest()}

    def delete_agent_backup(self, backup_id: str) -> dict[str, Any]:
        return self._request("DELETE", f"/api/v1/agent-backups/{urllib.parse.quote(backup_id, safe='')}")

    # Compatibility for existing callers. These use exactly the same ownership checks.
    list_memory_backups = list_agent_backups
    memory_backup_info = agent_backup_info
    upload_memory_backup = upload_agent_backup
    download_memory_backup = download_agent_backup
    delete_memory_backup = delete_agent_backup

    def _config(self) -> dict[str, Any]:
        if not self.config_path.exists():
            return {}
        try:
            value = json.loads(self.config_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            raise SyncClientError(f"Client config is unreadable: {exc}") from exc
        return value if isinstance(value, dict) else {}

    def _config_required(self) -> dict[str, Any]:
        config = self._config()
        if not config.get("base_url") or not self._api_key():
            raise SyncClientError("Client is not configured. Run agent-vault-client configure first.")
        return config

    def _api_key(self) -> str | None:
        try:
            stored = keyring.get_password(CLIENT_KEYRING_SERVICE, self.keyring_username)
        except Exception:
            stored = None
        if stored or _is_windows():
            return stored
        try:
            return self.key_path.read_text(encoding="utf-8").strip() or None
        except FileNotFoundError:
            return None
        except OSError as exc:
            raise SyncClientError(f"API key file is unreadable: {exc}") from exc

    def _save_api_key(self, api_key: str) -> None:
        try:
            keyring.set_password(CLIENT_KEYRING_SERVICE, self.keyring_username, api_key)
        except Exception as exc:
            if _is_windows():
                raise SyncClientError(f"Unable to write Windows Credential Manager: {exc}") from exc
            # Headless Linux has no keyring; use an owner-only file, as the vault key does.
            self._write_private(self.key_path, api_key + "\n")
        else:
            self.key_path.unlink(missing_ok=True)

    def _save_config(self, config: dict[str, Any]) -> None:
        self._write_private(self.config_path, json.dumps(config, ensure_ascii=False, indent=2))

    def _write_private(self, target: Path, text: str) -> None:
        self.home.mkdir(parents=True, exist_ok=True)
        if not _is_windows():
            self.home.chmod(0o700)
        fd, path = tempfile.mkstemp(prefix=".sync-", dir=self.home)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as stream:
                stream.write(text)
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(path, target)
        finally:
            Path(path).unlink(missing_ok=True)

    def _request(self, method: str, path: str, payload: dict[str, Any] | None = None) -> dict[str, Any]:
        config = self._config_required()
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
        request = urllib.request.Request(f"{config['base_url']}{path}", data=body, method=method)
        request.add_header("Authorization", f"Bearer {self._api_key()}")
        if body is not None:
            request.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                return json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            try:
                payload = json.loads(exc.read().decode("utf-8"))
            except (OSError, json.JSONDecodeError):
                payload = {}
            message = payload.get("error") or f"HTTP {exc.code}"
            raise SyncClientError(message) from exc
        except (OSError, json.JSONDecodeError) as exc:
            raise SyncClientError(f"Remote sync failed: {exc}") from exc


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="agent-vault-client", description="Offline-first Agent Vault sync client.")
    parser.add_argument("--profile", help="Isolated client configuration and keyring slot (for example: codex).")
    sub = parser.add_subparsers(dest="command", required=True)
    configure = sub.add_parser("configure", help="Save remote URL and API key for this client.")
    configure.add_argument("--base-url", required=True)
    configure.add_argument("--api-key-stdin", action="store_true", help="Read the API key from stdin.")
    sub.add_parser("status", help="Show sync client status without printing the API key.")
    subtitle = sub.add_parser("upload-subtitle", help="Upload a local subtitle to a CyberStream resource through MCP.")
    subtitle.add_argument("resource_id")
    subtitle.add_argument("file", type=Path)
    subtitle.add_argument("--set-default", action="store_true")
    sub.add_parser("pull", help="Pull permitted remote data into the local vault.")
    push = sub.add_parser("push-entry", help="Push one local entry to the remote vault.")
    push.add_argument("entry_id")
    skills = sub.add_parser("skills", help="Manage permitted Skills without synchronizing vault data.")
    skill_sub = skills.add_subparsers(dest="skill_command", required=True)
    skill_sub.add_parser("categories", help="List permitted Skill categories.")
    skill_list = skill_sub.add_parser("list", help="List permitted Skills.")
    skill_list.add_argument("--category")
    skill_info = skill_sub.add_parser("info", help="Show one Skill's versions and dependency notes.")
    skill_info.add_argument("skill_id")
    skill_update = skill_sub.add_parser("update", help="Update a Skill name or description without uploading a package.")
    skill_update.add_argument("skill_id")
    skill_update.add_argument("--name")
    skill_update.add_argument("--description")
    skill_download = skill_sub.add_parser("download", help="Download one Skill ZIP and verify SHA-256.")
    skill_download.add_argument("skill_id")
    skill_download.add_argument("--version")
    skill_download.add_argument("--out", type=Path)
    skill_upload = skill_sub.add_parser("upload", help="Upload a Skill ZIP to an authorized category.")
    skill_upload.add_argument("package", type=Path)
    skill_upload.add_argument("--name", default="", help="Required for a new Skill; updates an existing Skill when supplied.")
    skill_upload.add_argument("--description", default="", help="Required for a new Skill; updates an existing Skill when supplied.")
    skill_upload.add_argument("--version", required=True)
    skill_upload.add_argument("--category", default="__other__")
    skill_upload.add_argument("--environment", choices=("auto", "yes", "no"), default="auto")
    skill_upload.add_argument("--environment-note", default="")
    skill_upload.add_argument("--skill-id", help="Existing Skill ID when adding a version.")
    memory = sub.add_parser("backups", aliases=["memory"], help="Manage archives in this API key's private Agent space.")
    memory_sub = memory.add_subparsers(dest="memory_command", required=True)
    memory_list = memory_sub.add_parser("list", help="List this Agent's backup archives.")
    memory_list.add_argument("--partition", choices=("memory", "skills", "other"))
    memory_sub.add_parser("space", help="Show this API key's space and its three partitions.")
    memory_info = memory_sub.add_parser("info", help="Show one Agent backup and its versions.")
    memory_info.add_argument("backup_id")
    memory_upload = memory_sub.add_parser("upload", help="Upload a new Agent backup or append a version.")
    memory_upload.add_argument("package", type=Path)
    memory_upload.add_argument("--version", required=True)
    memory_upload.add_argument("--name", default="")
    memory_upload.add_argument("--description", default="")
    memory_upload.add_argument("--backup-id")
    memory_upload.add_argument("--partition", choices=("memory", "skills", "other"))
    memory_download = memory_sub.add_parser("download", help="Download an Agent backup and verify SHA-256.")
    memory_download.add_argument("backup_id")
    memory_download.add_argument("--version")
    memory_download.add_argument("--out", type=Path)
    memory_delete = memory_sub.add_parser("delete", help="Delete an Agent backup and all its versions.")
    memory_delete.add_argument("backup_id")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        client = SyncClient(profile=args.profile)
        if args.command == "configure":
            api_key = sys.stdin.read() if args.api_key_stdin else getpass.getpass("API key: ")
            client.configure(args.base_url, api_key)
            print("Sync client configured.")
            if client.key_path.exists():
                print(f"No system keyring is available; the API key is stored in {client.key_path} (owner-only).")
        elif args.command == "status":
            print(json.dumps(client.status(), ensure_ascii=False, indent=2))
        elif args.command == "upload-subtitle":
            try:
                from .subtitle_client import upload
            except ImportError as exc:
                raise SyncClientError("Install the services extra to use MCP.") from exc
            url = client._config_required()["base_url"].rstrip("/") + "/mcp"
            result = asyncio.run(upload(url, client._api_key(), args.resource_id, args.file, args.set_default))
            print(json.dumps(result, ensure_ascii=False))
        elif args.command == "pull":
            print(json.dumps(client.pull(), ensure_ascii=False, indent=2))
        elif args.command == "push-entry":
            print(json.dumps(client.push_entry(args.entry_id), ensure_ascii=False, indent=2))
        elif args.command == "skills":
            if args.skill_command == "categories":
                result = client.skill_categories()
            elif args.skill_command == "list":
                result = client.list_skills(args.category)
            elif args.skill_command == "info":
                result = client.skill_info(args.skill_id)
            elif args.skill_command == "update":
                result = client.update_skill(args.skill_id, name=args.name, description=args.description)
            elif args.skill_command == "download":
                result = client.download_skill(args.skill_id, args.version, args.out)
            else:
                result = client.upload_skill(
                    args.package, name=args.name, description=args.description, version=args.version,
                    category=args.category, environment=args.environment,
                    environment_note=args.environment_note, skill_id=args.skill_id,
                )
        elif args.command in ("backups", "memory"):
            if args.memory_command == "list":
                result = client.list_agent_backups(args.partition)
            elif args.memory_command == "space":
                result = client.agent_backup_space()
            elif args.memory_command == "info":
                result = client.agent_backup_info(args.backup_id)
            elif args.memory_command == "upload":
                result = client.upload_agent_backup(
                    args.package, version=args.version, name=args.name,
                    description=args.description, backup_id=args.backup_id,
                    partition=args.partition,
                )
            elif args.memory_command == "download":
                result = client.download_agent_backup(args.backup_id, args.version, args.out)
            else:
                result = client.delete_agent_backup(args.backup_id)
        if args.command in ("skills", "memory", "backups"):
            print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0
    except (SyncClientError, VaultError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
