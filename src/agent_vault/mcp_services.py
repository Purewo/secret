"""Admin-managed registry of remote MCP services. Needs no MCP dependency."""
from __future__ import annotations

import ipaddress
import re
import sqlite3
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from filelock import FileLock

from .storage import Vault, VaultError, _is_windows, default_vault_home, utc_now

BUILTIN_SERVICE_IDS = frozenset({"cyberstream"})
SERVICE_ID_RE = re.compile(r"[a-z][a-z0-9_-]{0,39}\Z")


class ServiceNotFound(VaultError):
    pass


def validate_url(url: str) -> str:
    url = url.strip()
    try:
        parts = urlsplit(url)
        host, _ = parts.hostname, parts.port
    except ValueError:
        raise VaultError("MCP 地址无效。") from None
    if (parts.scheme not in {"http", "https"} or not host or parts.username is not None
            or parts.password is not None or parts.fragment or len(url) > 2048
            or not url.isascii() or not url.isprintable() or " " in url):
        raise VaultError("MCP 地址须为完整的 http(s) 地址，且不能包含账号、密码或 # 片段。")
    if parts.scheme == "http":
        try:
            local = ipaddress.ip_address(host).is_private
        except ValueError:
            local = host == "localhost"
        if not local:
            raise VaultError("公网 MCP 地址须使用 HTTPS，避免 Token 明文传输；HTTP 仅用于本机或内网 IP。")
    return url


def validate_token(token: str) -> str:
    token = token.strip()
    if token.lower().startswith("bearer "):
        token = token[7:].strip()
    if len(token) > 8192 or not token.isascii() or not token.isprintable() or " " in token:
        raise VaultError("Bearer Token 格式无效。")
    return token


def validate_service_name(name: str) -> str:
    name = " ".join(name.split())
    if not 0 < len(name) <= 80:
        raise VaultError("服务名称须为 1 到 80 个字符。")
    return name


class McpServiceStore:
    """Tokens use the vault data key but never enter vault records or client sync."""

    def __init__(self, vault_home: Path | None = None) -> None:
        base = Path(vault_home) if vault_home is not None else default_vault_home()
        self.home = base / "Services"
        self.path = self.home / "services.db"
        self.vault = Vault(base)

    def init(self) -> None:
        with self._lock(), self._connect() as connection:
            connection.execute(
                """
                CREATE TABLE IF NOT EXISTS services (
                    id TEXT PRIMARY KEY, name TEXT NOT NULL, url TEXT NOT NULL,
                    encrypted_token BLOB, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
                )
                """
            )

    def create(self, service_id: str, name: str, url: str, token: str = "") -> dict[str, Any]:
        if not SERVICE_ID_RE.match(service_id):
            raise VaultError("服务标识须以小写字母开头，只含小写字母、数字、- 或 _，最多 40 个字符。")
        if service_id in BUILTIN_SERVICE_IDS:
            raise VaultError("该服务标识由内置服务使用。")
        name, url, token = validate_service_name(name), validate_url(url), validate_token(token)
        encrypted, now = self._encrypt(token), utc_now()
        with self._lock(), self._connect() as connection:
            try:
                connection.execute("INSERT INTO services VALUES (?,?,?,?,?,?)",
                                   (service_id, name, url, encrypted, now, now))
            except sqlite3.IntegrityError:
                raise VaultError("该服务标识已存在。") from None
        return self.public(self.get(service_id))

    def update(self, service_id: str, name: str, url: str, token: str | None = None) -> dict[str, Any]:
        """Keep the saved token when token is None; an empty token clears it."""
        name, url = validate_service_name(name), validate_url(url)
        encrypted = None if token is None else self._encrypt(validate_token(token))
        with self._lock(), self._connect() as connection:
            changed = connection.execute("UPDATE services SET name=?, url=?, updated_at=? WHERE id=?",
                                         (name, url, utc_now(), service_id)).rowcount
            if not changed:
                raise ServiceNotFound("MCP 服务不存在。")
            if token is not None:
                connection.execute("UPDATE services SET encrypted_token=? WHERE id=?", (encrypted, service_id))
        return self.public(self.get(service_id))

    def delete(self, service_id: str) -> None:
        with self._lock(), self._connect() as connection:
            if not connection.execute("DELETE FROM services WHERE id=?", (service_id,)).rowcount:
                raise ServiceNotFound("MCP 服务不存在。")

    def get(self, service_id: str) -> dict[str, Any]:
        """Internal record; the token stays encrypted until token() is called."""
        for record in self.records():
            if record["id"] == service_id:
                return record
        raise ServiceNotFound("MCP 服务不存在。")

    def records(self) -> list[dict[str, Any]]:
        with self._lock(), self._connect() as connection:
            return [dict(row) for row in connection.execute("SELECT * FROM services ORDER BY name, id")]

    def list(self) -> list[dict[str, Any]]:
        return [self.public(record) for record in self.records()]

    def token(self, record: dict[str, Any]) -> str:
        return self.vault._decrypt(record["encrypted_token"]) if record["encrypted_token"] else ""

    @staticmethod
    def public(record: dict[str, Any]) -> dict[str, Any]:
        fields = {key: record[key] for key in ("id", "name", "url", "created_at", "updated_at")}
        return {**fields, "has_token": bool(record["encrypted_token"])}

    def _encrypt(self, token: str) -> bytes | None:
        return self.vault._encrypt(token) if token else None

    def _connect(self) -> sqlite3.Connection:
        connection = sqlite3.connect(self.path, timeout=10)
        connection.row_factory = sqlite3.Row
        return connection

    def _lock(self) -> FileLock:
        self.home.mkdir(parents=True, exist_ok=True)
        if not _is_windows():
            self.home.chmod(0o700)
        return FileLock(str(self.home / "services.db.lock"), timeout=10)
