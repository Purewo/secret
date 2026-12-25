from __future__ import annotations

import hashlib
import hmac
import json
import secrets
import sqlite3
from pathlib import Path
from typing import Any

import keyring
from cryptography.fernet import Fernet, InvalidToken
from filelock import FileLock

from .mcp_services import SERVICE_ID_RE, McpServiceStore
from .storage import VaultError, default_vault_home, _is_windows, utc_now

API_KEY_PREFIX = "avk_"
API_KEY_ID_PREFIX = "key_"
API_KEY_DB_NAME = "api_keys.db"
API_KEYRING_SERVICE = "agent-vault-api-keys"
API_KEYRING_USERNAME = "api-key-data-key"


def _service_list(value: Any) -> list[str]:
    if not isinstance(value, list) or any(not isinstance(item, str) or not SERVICE_ID_RE.match(item) for item in value):
        raise VaultError("服务标识必须是字符串数组。")
    return sorted(set(value))


def _stored_grants(permissions: dict) -> tuple[dict[str, str], set[str]]:
    """Return grants tied to a connection, and services whose grant is not tied to one.

    Earlier releases stored bare service ids. They do not say which upstream was
    approved, so they are only reported and never grant access.
    """
    grants = permissions.get("service_grants")
    grants = {key: value for key, value in grants.items() if isinstance(value, str)} if isinstance(grants, dict) else {}
    unbound: set[str] = set()
    for name in ("service_ids", "inactive_service_ids"):
        values = permissions.get(name)
        unbound.update(value for value in (values if isinstance(values, list) else [])
                       if isinstance(value, str) and SERVICE_ID_RE.match(value))
    return grants, unbound - grants.keys()


class ApiKeyStore:
    """Dedicated SQLite database for API keys, never stored in vault.db."""

    def __init__(self, vault_home: Path | None = None) -> None:
        base = Path(vault_home) if vault_home is not None else default_vault_home()
        self.home = base / "ApiKeys"
        self.path = self.home / API_KEY_DB_NAME
        self.lock_path = self.home / "api_keys.db.lock"
        self.key_path = self.home / "api_keys.key"
        self.services = McpServiceStore(base)

    def init(self) -> bool:
        self.home.mkdir(parents=True, exist_ok=True)
        created = not self.path.exists()
        self.services.init()
        with self._lock(), self._connect() as connection:
            if created:
                self._read_data_key(create=True)
            connection.execute(
                """
                CREATE TABLE IF NOT EXISTS api_keys (
                    id TEXT PRIMARY KEY, name TEXT NOT NULL, note TEXT NOT NULL,
                    prefix TEXT NOT NULL, encrypted_value BLOB NOT NULL, key_hash TEXT NOT NULL,
                    permissions TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
                    last_used_at TEXT, revoked_at TEXT
                )
                """
            )
        return created

    def create(self, name: str, note: str = "") -> dict[str, Any]:
        name = " ".join(name.split())
        if not name:
            raise VaultError("API key name cannot be empty.")
        if len(name) > 80:
            raise VaultError("API key name cannot exceed 80 characters.")
        note = " ".join(note.split())
        if len(note) > 240:
            raise VaultError("API key note cannot exceed 240 characters.")
        raw_key = API_KEY_PREFIX + secrets.token_urlsafe(32)
        key_id = API_KEY_ID_PREFIX + secrets.token_hex(10)
        now = utc_now()
        with self._lock(), self._connect() as connection:
            connection.execute(
                "INSERT INTO api_keys(id,name,note,prefix,encrypted_value,key_hash,permissions,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
                (key_id, name, note, raw_key[:12], self._encrypt(raw_key), hashlib.sha256(raw_key.encode("utf-8")).hexdigest(), '{"categories":[],"read":false,"add":false,"delete":false,"skill_categories":[],"skill_upload_categories":[]}', now, now),
            )
            public = self._public(connection.execute("SELECT * FROM api_keys WHERE id = ?", (key_id,)).fetchone())
        public["api_key"] = raw_key
        return public

    def list(self) -> list[dict[str, Any]]:
        with self._lock(), self._connect() as connection:
            bindings = self.services.bindings()
            return [self._public(row, bindings) for row in connection.execute("SELECT * FROM api_keys ORDER BY created_at DESC").fetchall()]

    def reveal(self, key_id: str) -> str:
        with self._lock(), self._connect() as connection:
            row = connection.execute("SELECT * FROM api_keys WHERE id = ?", (key_id,)).fetchone()
            if row is None:
                raise VaultError(f"API key '{key_id}' not found.")
            if row["revoked_at"] is not None:
                raise VaultError("API key has been revoked.")
            try:
                return Fernet(self._read_data_key(create=False)).decrypt(row["encrypted_value"]).decode("utf-8")
            except (InvalidToken, UnicodeDecodeError) as exc:
                raise VaultError("API key cannot be decrypted with the current key.") from exc

    def revoke(self, key_id: str) -> dict[str, Any]:
        with self._lock(), self._connect() as connection:
            row = connection.execute("SELECT * FROM api_keys WHERE id = ?", (key_id,)).fetchone()
            if row is None:
                raise VaultError(f"API key '{key_id}' not found.")
            now = utc_now()
            if row["revoked_at"] is None:
                connection.execute("UPDATE api_keys SET revoked_at = ?, updated_at = ? WHERE id = ?", (now, now, key_id))
            return self._public(connection.execute("SELECT * FROM api_keys WHERE id = ?", (key_id,)).fetchone())

    def restore(self, key_id: str) -> dict[str, Any]:
        with self._lock(), self._connect() as connection:
            row = connection.execute("SELECT * FROM api_keys WHERE id = ?", (key_id,)).fetchone()
            if row is None:
                raise VaultError(f"API key '{key_id}' not found.")
            now = utc_now()
            connection.execute("UPDATE api_keys SET revoked_at = NULL, updated_at = ? WHERE id = ?", (now, key_id))
            return self._public(connection.execute("SELECT * FROM api_keys WHERE id = ?", (key_id,)).fetchone())

    def delete(self, key_id: str) -> None:
        with self._lock(), self._connect() as connection:
            row = connection.execute("SELECT 1 FROM api_keys WHERE id = ?", (key_id,)).fetchone()
            if row is None:
                raise VaultError(f"API key '{key_id}' not found.")
            connection.execute("DELETE FROM api_keys WHERE id = ?", (key_id,))

    def update_permissions(self, key_id: str, permissions: dict[str, Any]) -> dict[str, Any]:
        categories = permissions.get("categories", [])
        if not isinstance(categories, list) or not all(isinstance(category, str) for category in categories):
            raise VaultError("Permission categories must be a string array.")
        skill_categories = permissions.get("skill_categories", [])
        if not isinstance(skill_categories, list) or not all(isinstance(category, str) for category in skill_categories):
            raise VaultError("Skill permission categories must be a string array.")
        skill_upload_categories = permissions.get("skill_upload_categories", [])
        if not isinstance(skill_upload_categories, list) or not all(isinstance(category, str) for category in skill_upload_categories):
            raise VaultError("Skill upload categories must be a string array.")
        normalized = {
            "categories": sorted(set(categories)),
            "read": bool(permissions.get("read", False)),
            "add": bool(permissions.get("add", False)),
            "delete": bool(permissions.get("delete", False)),
            "skill_categories": sorted(set(skill_categories) | set(skill_upload_categories)),
            "skill_upload_categories": sorted(set(skill_upload_categories)),
        }
        with self._lock(), self._connect() as connection:
            row = connection.execute("SELECT * FROM api_keys WHERE id = ?", (key_id,)).fetchone()
            if row is None:
                raise VaultError(f"API key '{key_id}' not found.")
            if row["revoked_at"] is not None:
                raise VaultError("API key has been revoked.")
            previous = self._permissions(row)
            grants, inactive = _stored_grants(previous)
            bindings = self.services.bindings()
            # Grants for a replaced address stay on record as inactive ones.
            inactive |= {key for key, binding in grants.items() if bindings.get(key) != binding}
            grants = {key: binding for key, binding in grants.items() if key not in inactive}
            if "service_ids" in permissions:
                selected = _service_list(permissions["service_ids"])
                if unknown := [service for service in selected if service not in bindings]:
                    raise VaultError(f"服务不存在或需要重新连接：{'、'.join(unknown)}")
                grants = {service: bindings[service] for service in selected}
            inactive -= grants.keys() | set(_service_list(permissions.get("discard_inactive_service_ids", [])))
            normalized["service_grants"] = grants
            normalized["inactive_service_ids"] = sorted(inactive)
            for operation in ("read", "upload", "delete"):
                field, legacy = f"backup_{operation}", f"memory_{operation}"
                if field in permissions and legacy in permissions and bool(permissions[field]) != bool(permissions[legacy]):
                    raise VaultError("Agent 备份权限的新旧字段不能相互冲突。")
                if field in permissions or legacy in permissions:
                    normalized[field] = normalized[legacy] = bool(permissions.get(field, permissions.get(legacy)))
                elif field in previous or legacy in previous:
                    normalized[field] = normalized[legacy] = bool(previous.get(field, previous.get(legacy)))
            connection.execute("UPDATE api_keys SET permissions = ?, updated_at = ? WHERE id = ?", (json.dumps(normalized, separators=(",", ":")), utc_now(), key_id))
            return self._public(connection.execute("SELECT * FROM api_keys WHERE id = ?", (key_id,)).fetchone())

    def remove_service(self, service_id: str) -> None:
        """Clear a deleted service from every key. Its grants stopped working on deletion."""
        with self._lock(), self._connect() as connection:
            for row in connection.execute("SELECT * FROM api_keys").fetchall():
                permissions = self._permissions(row)
                grants, inactive = _stored_grants(permissions)
                if service_id not in grants and service_id not in inactive:
                    continue
                grants.pop(service_id, None)
                permissions.pop("service_ids", None)
                permissions.update(service_grants=grants, inactive_service_ids=sorted(inactive - {service_id}))
                connection.execute("UPDATE api_keys SET permissions = ?, updated_at = ? WHERE id = ?",
                                   (json.dumps(permissions, separators=(",", ":")), utc_now(), row["id"]))

    def authenticate(self, raw_key: str) -> dict[str, Any] | None:
        """Return the key; service_grants lets callers check the exact connection they use."""
        if not isinstance(raw_key, str) or not raw_key.startswith(API_KEY_PREFIX):
            return None
        digest = hashlib.sha256(raw_key.encode("utf-8")).hexdigest()
        with self._lock(), self._connect() as connection:
            for row in connection.execute("SELECT * FROM api_keys").fetchall():
                if not hmac.compare_digest(digest, row["key_hash"]):
                    continue
                if row["revoked_at"] is not None:
                    return None
                public = self._public(row)
                grants, _ = _stored_grants(self._permissions(row))
                return {**public, "service_grants": {key: grants[key] for key in public["permissions"]["service_ids"]}}
        return None

    def _connect(self) -> sqlite3.Connection:
        connection = sqlite3.connect(self.path, timeout=10)
        connection.row_factory = sqlite3.Row
        return connection

    def _lock(self) -> FileLock:
        self.home.mkdir(parents=True, exist_ok=True)
        if not _is_windows():
            self.home.chmod(0o700)
        return FileLock(str(self.lock_path), timeout=10)

    def _encrypt(self, value: str) -> bytes:
        return Fernet(self._read_data_key(create=False)).encrypt(value.encode("utf-8"))

    def _read_data_key(self, create: bool) -> bytes:
        try:
            stored = keyring.get_password(API_KEYRING_SERVICE, API_KEYRING_USERNAME)
        except Exception as exc:
            stored = None
            keyring_error = exc
        else:
            keyring_error = None
        if stored is not None:
            return self._validate_key(stored)
        if not _is_windows() and self.key_path.exists():
            return self._validate_key(self.key_path.read_text(encoding="ascii").strip())
        if not create:
            if keyring_error is not None and _is_windows():
                raise VaultError(f"Unable to read API key Credential Manager entry: {keyring_error}") from keyring_error
            raise VaultError("API key encryption key not found.")
        generated = Fernet.generate_key().decode("ascii")
        try:
            keyring.set_password(API_KEYRING_SERVICE, API_KEYRING_USERNAME, generated)
        except Exception as exc:
            if _is_windows():
                raise VaultError(f"Unable to save API key encryption key: {exc}") from exc
            self.home.mkdir(parents=True, exist_ok=True)
            self.home.chmod(0o700)
            self.key_path.write_text(generated, encoding="ascii")
            self.key_path.chmod(0o600)
        return self._validate_key(generated)

    @staticmethod
    def _validate_key(stored: str) -> bytes:
        try:
            key = stored.encode("ascii")
            Fernet(key)
            return key
        except Exception as exc:
            raise VaultError("API key encryption key is invalid.") from exc

    @staticmethod
    def _permissions(row: sqlite3.Row) -> dict[str, Any]:
        try:
            permissions = json.loads(row["permissions"])
        except (TypeError, ValueError):
            permissions = {"categories": [], "read": False, "add": False, "delete": False}
        if permissions == ["admin"]:
            permissions = {"categories": ["__all__"], "read": True, "add": True, "delete": True}
        if not isinstance(permissions, dict):
            permissions = {}
        permissions.setdefault("skill_categories", [])
        permissions.setdefault("skill_upload_categories", [])
        return permissions

    def _public(self, row: sqlite3.Row, bindings: dict[str, str] | None = None) -> dict[str, Any]:
        permissions = self._permissions(row)
        grants, inactive = _stored_grants(permissions)
        if bindings is None:
            bindings = self.services.bindings()
        active = sorted(key for key, binding in grants.items() if bindings.get(key) == binding)
        permissions.pop("service_grants", None)
        permissions["service_ids"] = active
        permissions["inactive_service_ids"] = sorted(inactive | (grants.keys() - set(active)))
        return {
            "id": row["id"], "name": row["name"], "note": row["note"], "prefix": row["prefix"],
            "permissions": permissions, "created_at": row["created_at"], "updated_at": row["updated_at"],
            "last_used_at": row["last_used_at"], "revoked_at": row["revoked_at"],
            "status": "revoked" if row["revoked_at"] else "active",
        }
