"""Agent backup space routes for the console and API keys."""
from __future__ import annotations

from http import HTTPStatus
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, unquote, urlsplit

from ..memory_store import MAX_PACKAGE_BYTES as MAX_MEMORY_BACKUP_BYTES, PARTITIONS
from .base import ApiError, RequestPrincipal, RouteBase, route


class BackupRoutes(RouteBase):

    @route("GET", r"/api(?:/v1)?/(?:agent|memory)-backups(?:/.*)?")
    def read_backup(self, path: str) -> None:
        backup_route = self._backup_route(path)
        principal, owner = self._backup_access(path, "read")
        query = parse_qs(urlsplit(self.path).query)
        if principal.kind == "api_key" and "owner_key_id" in query:
            raise ApiError(HTTPStatus.BAD_REQUEST, "Agent 空间归属由认证 Key 决定。")
        if principal.kind == "session":
            owner = query.get("owner_key_id", [None])[0]
        tail = backup_route[1]
        if tail in ("", "space", "spaces"):
            payload = {"backups": self.server.agent_backups.list_backups(
                owner_key_id=owner if owner != "__unbound__" else None,
                partition=query.get("partition", [None])[0], unbound_only=owner == "__unbound__",
            ), "partitions": PARTITIONS}
            if principal.kind == "session":
                payload["spaces"] = self._backup_spaces()
            else:
                payload["space"] = {"owner_key_id": owner, "name": principal.api_key["name"]}
            self._send_json(HTTPStatus.OK, payload)
            return
        parts = [unquote(part) for part in tail.split("/")]
        if len(parts) == 4 and parts[1] == "versions" and parts[3] == "download":
            archive, digest, filename = self.server.agent_backups.download(parts[0], parts[2], owner_key_id=owner)
            self._send_memory_file(archive, digest, filename)
            return
        if len(parts) == 1 and parts[0]:
            backup = self.server.agent_backups.detail(parts[0], owner_key_id=owner)
            if principal.kind == "session":
                for version in backup["versions"]:
                    version["download_url"] = version["download_url"].replace("/api/v1/", "/api/", 1)
            self._send_json(HTTPStatus.OK, {"backup": backup})
            return
        raise ApiError(HTTPStatus.NOT_FOUND, "接口不存在。")

    @route("POST", r"/api(?:/v1)?/(?:agent|memory)-backups(?:/.*)?")
    def write_backup(self, path: str, principal: RequestPrincipal) -> None:
        backup_route = self._backup_route(path)
        if backup_route is not None and backup_route[1].endswith("/bind"):
            self._require_session_from_principal(principal)
            backup_id = unquote(backup_route[1][:-len("/bind")])
            payload = self._read_json()
            owner = self._required_string(payload, "owner_key_id", 90)
            with self.server.backup_owner_lock:
                self._active_backup_key(owner)
                backup = self.server.agent_backups.bind_owner(backup_id, owner)
            self._send_json(HTTPStatus.OK, {"backup": backup})
            return
        if backup_route is not None and backup_route[1] == "upload":
            principal, owner = self._backup_access(path, "upload")
            if self.headers.get("Content-Type", "").split(";", 1)[0].lower() not in (
                "application/octet-stream", "application/x-7z-compressed", "application/x-rar-compressed",
                "application/vnd.rar", "application/zip", "application/x-tar", "application/x-compressed-tar",
                "application/gzip", "application/x-gzip", "application/x-bzip", "application/x-bzip2", "application/x-xz",
            ):
                raise ApiError(HTTPStatus.UNSUPPORTED_MEDIA_TYPE, "请上传支持的压缩包文件。")
            try:
                length = int(self.headers.get("Content-Length", "0"))
            except ValueError as exc:
                raise ApiError(HTTPStatus.BAD_REQUEST, "上传长度无效。") from exc
            if length <= 0 or length > MAX_MEMORY_BACKUP_BYTES:
                raise ApiError(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, "Agent 备份压缩包最大 100 MB。")
            query = parse_qs(urlsplit(self.path).query)
            value = lambda key, default="": query.get(key, [default])[0]
            if principal.kind == "api_key" and "owner_key_id" in query:
                raise ApiError(HTTPStatus.BAD_REQUEST, "Agent 空间归属由认证 Key 决定。")
            if principal.kind == "session":
                owner = value("owner_key_id")
                if not owner and value("backup_id"):
                    owner = self.server.agent_backups.detail(value("backup_id"))["owner_key_id"]
                if not owner:
                    raise ApiError(HTTPStatus.BAD_REQUEST, "请先为备份选择所属 Key；旧备份须先绑定。")
            filename = value("filename") or self.headers.get("X-File-Name", "")
            if not filename:
                content_disposition = self.headers.get("Content-Disposition", "")
                if "filename=" in content_disposition:
                    filename = content_disposition.split("filename=", 1)[1].strip().strip('"')
            with self.server.backup_owner_lock:
                self._active_backup_key(owner)
                created = self.server.agent_backups.upload(
                    self.rfile, length, original_filename=filename,
                    name=value("name"), description=value("description"), version=value("version"),
                    backup_id=value("backup_id") or None, owner_key_id=owner,
                    partition=value("partition") or None,
                )
            self._send_json(HTTPStatus.CREATED, {"backup": created})
            return
        if backup_route is not None:
            parts = [unquote(part) for part in backup_route[1].split("/")]
            if len(parts) == 2 and parts[0] and parts[1] == "metadata":
                principal, owner = self._backup_access(path, "upload")
                payload = self._read_json()
                if not payload or set(payload) - {"name", "description"}:
                    raise ApiError(HTTPStatus.BAD_REQUEST, "仅支持更新备份名称和备注，请至少提供一项。")
                name = self._required_string(payload, "name", 120) if "name" in payload else None
                description = self._optional_string(payload, "description", 500) if "description" in payload else None
                updated = self.server.agent_backups.update_metadata(parts[0], name=name, description=description, owner_key_id=owner)
                self._send_json(HTTPStatus.OK, {"backup": updated})
                return
        raise ApiError(HTTPStatus.NOT_FOUND, "接口不存在。")

    @route("DELETE", r"/api(?:/v1)?/(?:agent|memory)-backups(?:/.*)?")
    def delete_backup(self, path: str, principal: RequestPrincipal) -> None:
        backup_route = self._backup_route(path)
        principal, owner = self._backup_access(path, "delete")
        if principal.session is not None:
            self._require_csrf(principal.session)
        backup_id = backup_route[1]
        if not backup_id or "/" in backup_id:
            raise ApiError(HTTPStatus.BAD_REQUEST, "Agent 备份 ID 无效。")
        self.server.agent_backups.delete(unquote(backup_id), owner_key_id=owner)
        self._send_json(HTTPStatus.OK, {"deleted": unquote(backup_id)})

    @staticmethod
    def _backup_route(path: str) -> tuple[str, str] | None:
        for prefix in ("/api/agent-backups", "/api/v1/agent-backups", "/api/memory-backups", "/api/v1/memory-backups"):
            if path == prefix or path.startswith(prefix + "/"):
                return prefix, path[len(prefix):].lstrip("/")
        return None

    def _backup_access(self, path: str, operation: str) -> tuple[RequestPrincipal, str | None]:
        principal = self._require_principal()
        if path.startswith("/api/v1/"):
            self._require_api_key_principal(principal)
        else:
            self._require_session_from_principal(principal)
        self._require_backup_permission(principal, operation)
        return principal, principal.subject if principal.kind == "api_key" else None

    def _active_backup_key(self, owner: str) -> None:
        if not any(key["id"] == owner and key["status"] == "active" for key in self.server.api_keys.list()):
            raise ApiError(HTTPStatus.BAD_REQUEST, "请选择一个有效且启用的 API Key。")

    def _backup_spaces(self) -> list[dict[str, Any]]:
        backups = self.server.agent_backups.list_backups()
        spaces = [{"owner_key_id": key["id"], "name": key["name"], "status": key["status"]}
                  for key in self.server.api_keys.list()]
        if any(backup["owner_key_id"] is None for backup in backups):
            spaces.append({"owner_key_id": "__unbound__", "name": "待绑定的旧备份", "status": "unbound"})
        for space in spaces:
            owned = [backup for backup in backups if (backup["owner_key_id"] or "__unbound__") == space["owner_key_id"]]
            space["archive_count"] = len(owned)
            space["partitions"] = {partition: sum(backup["partition"] == partition for backup in owned)
                                   for partition in PARTITIONS}
        return spaces

    @staticmethod
    def _require_backup_permission(principal: RequestPrincipal, operation: str) -> None:
        if principal.kind == "session":
            return
        if principal.kind != "api_key":
            raise ApiError(HTTPStatus.FORBIDDEN, "Agent 备份接口需要管理员会话或 API Key。")
        permissions = (principal.api_key or {}).get("permissions", {})
        if not isinstance(permissions, dict):
            raise ApiError(HTTPStatus.FORBIDDEN, "API key 未授权 Agent 备份权限。")
        if not permissions.get(f"backup_{operation}", permissions.get(f"memory_{operation}", False)):
            raise ApiError(HTTPStatus.FORBIDDEN, f"API key 没有 Agent 备份{operation}权限。")

    def _send_memory_file(self, path: Path, digest: str, filename: str) -> None:
        safe_filename = filename.replace('"', "_").replace("\r", "_").replace("\n", "_")
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Content-Length", str(path.stat().st_size))
        self.send_header("Content-Disposition", f'attachment; filename="{safe_filename}"')
        self.send_header("X-Content-SHA256", digest)
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        with path.open("rb") as archive:
            while block := archive.read(1024 * 1024):
                self.wfile.write(block)
