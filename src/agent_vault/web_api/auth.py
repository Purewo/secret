"""Administrator login, sessions and the persisted web password."""
from __future__ import annotations

import hashlib
import hmac
import ipaddress
import json
import os
import secrets
import threading
from http import HTTPStatus
from pathlib import Path

from ..storage import VaultError
from .base import SESSION_COOKIE, ApiError, RequestPrincipal, RouteBase, route

SESSION_TTL_SECONDS = 12 * 60 * 60
WEB_AUTH_FILE_NAME = "web_auth.json"
PASSWORD_HASH_ITERATIONS = 310_000
MIN_PASSWORD_LENGTH = 8


class WebAuthStore:
    """Persist the web administrator password as a salted password hash."""

    def __init__(self, home: Path, username: str, initial_password: str) -> None:
        self.path = Path(home) / WEB_AUTH_FILE_NAME
        self.username = username
        self._lock = threading.Lock()
        self._salt = b""
        self._password_hash = b""
        self._load_or_initialize(initial_password)

    @staticmethod
    def _derive(password: str, salt: bytes) -> bytes:
        return hashlib.pbkdf2_hmac(
            "sha256",
            password.encode("utf-8"),
            salt,
            PASSWORD_HASH_ITERATIONS,
        )

    def _load_or_initialize(self, initial_password: str) -> None:
        if self.path.exists():
            try:
                payload = json.loads(self.path.read_text(encoding="utf-8"))
                if not isinstance(payload, dict) or payload.get("version") != 1:
                    raise ValueError("invalid version")
                if payload.get("username") != self.username:
                    raise ValueError("username mismatch")
                if payload.get("iterations") != PASSWORD_HASH_ITERATIONS:
                    raise ValueError("invalid hash parameters")
                salt = bytes.fromhex(payload["salt"])
                password_hash = bytes.fromhex(payload["password_hash"])
                if len(salt) < 16 or len(password_hash) != 32:
                    raise ValueError("invalid password hash")
            except (OSError, ValueError, KeyError, TypeError, json.JSONDecodeError) as exc:
                raise VaultError("Web 登录凭据文件无效，请检查 web_auth.json。") from exc
            self._salt = salt
            self._password_hash = password_hash
            return

        if not initial_password:
            raise VaultError("Web password cannot be empty.")
        self._set_hash(initial_password)
        self._save()

    def _set_hash(self, password: str) -> None:
        self._salt = secrets.token_bytes(16)
        self._password_hash = self._derive(password, self._salt)

    def _save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "version": 1,
            "username": self.username,
            "salt": self._salt.hex(),
            "password_hash": self._password_hash.hex(),
            "iterations": PASSWORD_HASH_ITERATIONS,
        }
        temporary = self.path.with_name(f".{self.path.name}.{secrets.token_hex(8)}.tmp")
        try:
            fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as stream:
                stream.write(json.dumps(payload, ensure_ascii=True, indent=2) + "\n")
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(temporary, self.path)
        finally:
            temporary.unlink(missing_ok=True)

    def verify(self, password: str) -> bool:
        if not isinstance(password, str):
            return False
        with self._lock:
            candidate = self._derive(password, self._salt)
            return hmac.compare_digest(candidate, self._password_hash)

    def change_password(self, current_password: str, new_password: str) -> None:
        with self._lock:
            candidate = self._derive(current_password, self._salt)
            if not hmac.compare_digest(candidate, self._password_hash):
                raise ApiError(HTTPStatus.BAD_REQUEST, "当前密码不正确。")
            previous = self._salt, self._password_hash
            try:
                self._set_hash(new_password)
                self._save()
            except OSError:
                self._salt, self._password_hash = previous
                raise


class AuthRoutes(RouteBase):

    @route("GET", r"/api/session")
    def session(self, path: str) -> None:
        bearer = self._bearer_token()
        if bearer is not None:
            api_key = self.server.api_keys.authenticate(bearer)
            if api_key is None:
                raise ApiError(HTTPStatus.UNAUTHORIZED, "API key 无效或已撤销。")
            self._send_json(
                HTTPStatus.OK,
                {
                    "authenticated": True,
                    "auth_type": "api_key",
                    "permissions": api_key.get("permissions", ["admin"]),
                },
            )
            return
        session = self.server.get_session(self._session_id_from_cookie())
        if session is None:
            self._send_json(HTTPStatus.OK, {"authenticated": False})
            return
        self._send_json(
            HTTPStatus.OK,
            {"authenticated": True, "username": session.username, "csrf_token": session.csrf_token},
        )

    @route("POST", r"/api/logout")
    def logout(self, path: str, principal: RequestPrincipal) -> None:
        if principal.session is None:
            raise ApiError(HTTPStatus.FORBIDDEN, "API key 不能退出浏览器会话。")
        self.server.drop_session(self._session_id_from_cookie())
        self._send_json(
            HTTPStatus.OK,
            {"ok": True},
            cookie=self._expired_session_cookie(),
        )

    @route("POST", r"/api/settings/password")
    def change_password(self, path: str, principal: RequestPrincipal) -> None:
        self._require_session_from_principal(principal)
        payload = self._read_json()
        passwords = [payload.get(name) for name in ("current_password", "new_password", "confirm_password")]
        if any(not isinstance(value, str) or not value or len(value) > 256 for value in passwords):
            raise ApiError(HTTPStatus.BAD_REQUEST, "请填写当前密码、新密码和确认密码，每项最多 256 个字符。")
        current_password, new_password, confirm_password = passwords
        if len(new_password) < MIN_PASSWORD_LENGTH:
            raise ApiError(HTTPStatus.BAD_REQUEST, f"新密码至少需要 {MIN_PASSWORD_LENGTH} 个字符。")
        if new_password != confirm_password:
            raise ApiError(HTTPStatus.BAD_REQUEST, "两次输入的新密码不一致。")
        client_ip = self._client_ip()
        if not self.server.login_allowed(client_ip):
            raise ApiError(HTTPStatus.TOO_MANY_REQUESTS, "尝试次数过多，请稍后再试。")
        try:
            self.server.change_password(self._session_id_from_cookie(), current_password, new_password)
        except ApiError as exc:
            if exc.status == HTTPStatus.BAD_REQUEST:
                self.server.record_failed_login(client_ip)
            raise
        self._send_json(
            HTTPStatus.OK,
            {"ok": True, "requires_relogin": True},
            cookie=self._expired_session_cookie(),
        )

    def _client_ip(self) -> str:
        """Identify the client for rate limiting; X-Real-IP counts only from a trusted local proxy."""
        address = ipaddress.ip_address(self.client_address[0])
        if self.server.trust_proxy and address.is_loopback:
            try:
                address = ipaddress.ip_address(self.headers.get("X-Real-IP", "").strip())
            except ValueError:
                pass  # Fall back to the shared proxy address, which stays rate limited.
        if address.version == 6:
            if address.ipv4_mapped:
                return str(address.ipv4_mapped)
            # One IPv6 client usually controls a whole /64.
            return str(ipaddress.ip_network((int(address), 64), strict=False))
        return str(address)

    def _handle_login(self) -> None:
        client_ip = self._client_ip()
        if not self.server.login_allowed(client_ip):
            raise ApiError(HTTPStatus.TOO_MANY_REQUESTS, "尝试次数过多，请稍后再试。")

        payload = self._read_json()
        username = payload.get("username")
        password = payload.get("password")
        valid_username = isinstance(username, str) and hmac.compare_digest(
            username.encode("utf-8"), self.server.username.encode("utf-8")
        )
        with self.server.state_lock:
            valid_password = isinstance(password, str) and len(password) <= 256 and self.server.auth_store.verify(password)
            if not (valid_username and valid_password):
                self.server.record_failed_login(client_ip)
                raise ApiError(HTTPStatus.UNAUTHORIZED, "账号或密码不正确。")
            self.server.clear_failed_logins(client_ip)
            session_id, session = self.server.issue_session()
        self._send_json(
            HTTPStatus.OK,
            {"authenticated": True, "username": session.username, "csrf_token": session.csrf_token},
            cookie=self._session_cookie(session_id),
        )

    @staticmethod
    def _session_cookie(session_id: str) -> str:
        return (
            f"{SESSION_COOKIE}={session_id}; Path=/; HttpOnly; SameSite=Strict; "
            f"Max-Age={SESSION_TTL_SECONDS}"
        )

    @staticmethod
    def _expired_session_cookie() -> str:
        return f"{SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0"
