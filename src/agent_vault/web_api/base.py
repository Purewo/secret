"""Request parsing, permission checks, responses and route registration."""
from __future__ import annotations

import hmac
import json
import re
from dataclasses import dataclass
from http import HTTPStatus
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler
from importlib.resources import files
from typing import TYPE_CHECKING, Any, Callable

if TYPE_CHECKING:
    from ..web import VaultWebServer

SESSION_COOKIE = "agent_vault_session"
MAX_BODY_BYTES = 256 * 1024
STATIC_ASSET = re.compile(r"/((?:css|js)/[a-z0-9-]+\.(css|js))")


class ApiError(Exception):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.message = message


@dataclass(frozen=True)
class WebSession:
    username: str
    csrf_token: str
    expires_at: float


@dataclass(frozen=True)
class RequestPrincipal:
    kind: str
    subject: str
    session: WebSession | None = None
    api_key: dict[str, Any] | None = None


def route(method: str, pattern: str) -> Callable:
    """Register a handler for paths that fully match pattern; the first match wins."""
    def register(handler: Callable) -> Callable:
        handler.route = (method, re.compile(pattern))
        return handler
    return register


def find_route(handler_class: type, method: str, path: str) -> Callable | None:
    for owner in handler_class.__mro__:
        for handler in vars(owner).values():
            verb, pattern = getattr(handler, "route", (None, None))
            if verb == method and pattern.fullmatch(path):
                return handler
    return None


class RouteBase(BaseHTTPRequestHandler):
    server: VaultWebServer


    def _bearer_token(self) -> str | None:
        value = self.headers.get("Authorization", "")
        if not value.lower().startswith("bearer "):
            return None
        token = value[7:].strip()
        return token or None

    def _require_principal(self) -> RequestPrincipal:
        bearer = self._bearer_token()
        if bearer is not None:
            api_key = self.server.api_keys.authenticate(bearer)
            if api_key is None:
                raise ApiError(HTTPStatus.UNAUTHORIZED, "API key 无效或已撤销。")
            return RequestPrincipal(kind="api_key", subject=api_key["id"], api_key=api_key)

        session_id = self._session_id_from_cookie()
        session = self.server.get_session(session_id)
        if session is None or session_id is None:
            raise ApiError(HTTPStatus.UNAUTHORIZED, "登录状态已失效，请重新登录。")
        return RequestPrincipal(kind="session", subject=session.username, session=session)

    def _require_admin_session(self) -> WebSession:
        principal = self._require_principal()
        return self._require_session_from_principal(principal)

    @staticmethod
    def _require_session_from_principal(principal: RequestPrincipal) -> WebSession:
        if principal.kind != "session" or principal.session is None:
            raise ApiError(HTTPStatus.FORBIDDEN, "API key 管理只能在管理员浏览器会话中执行。")
        return principal.session

    @staticmethod
    def _require_api_key_principal(principal: RequestPrincipal) -> None:
        if principal.kind != "api_key":
            raise ApiError(HTTPStatus.FORBIDDEN, "同步接口只接受 API Key。")

    @staticmethod
    def _api_key_categories(principal: RequestPrincipal) -> set[str]:
        permissions = (principal.api_key or {}).get("permissions", {})
        if not isinstance(permissions, dict):
            return set()
        return set(permissions.get("categories", []))

    def _require_api_permission(self, principal: RequestPrincipal, operation: str, category: str | None = None) -> None:
        if principal.kind != "api_key":
            return
        permissions = (principal.api_key or {}).get("permissions", {})
        if not isinstance(permissions, dict) or not permissions.get(operation, False):
            raise ApiError(HTTPStatus.FORBIDDEN, f"API key 没有{operation}权限。")
        allowed = self._api_key_categories(principal)
        if category is None:
            if not allowed:
                raise ApiError(HTTPStatus.FORBIDDEN, "API key 未授权任何分类。")
            return
        if "__all__" not in allowed and (category or "__other__") not in allowed:
            raise ApiError(HTTPStatus.FORBIDDEN, "API key 未授权访问该分类。")

    def _record_category(self, record: dict[str, Any]) -> str:
        return self._entry_category(record.get("entry"))

    def _entry_category(self, entry_id: str | None) -> str:
        if not entry_id:
            return "__other__"
        return self._entry_category_value(self.server.vault.get_entry(entry_id))

    @staticmethod
    def _entry_category_value(entry: dict[str, Any]) -> str:
        return entry.get("category") or "__other__"

    def _require_csrf(self, session: WebSession) -> None:
        supplied = self.headers.get("X-CSRF-Token", "")
        if not supplied or not hmac.compare_digest(supplied, session.csrf_token):
            raise ApiError(HTTPStatus.FORBIDDEN, "请求校验失败，请刷新页面后重试。")

    def _session_id_from_cookie(self) -> str | None:
        raw_cookie = self.headers.get("Cookie")
        if not raw_cookie:
            return None
        cookie = SimpleCookie()
        try:
            cookie.load(raw_cookie)
        except Exception:
            return None
        morsel = cookie.get(SESSION_COOKIE)
        return morsel.value if morsel else None

    def _read_json(self) -> dict[str, Any]:
        content_type = self.headers.get("Content-Type", "")
        if not content_type.lower().startswith("application/json"):
            raise ApiError(HTTPStatus.UNSUPPORTED_MEDIA_TYPE, "请求必须使用 JSON。")
        try:
            content_length = int(self.headers.get("Content-Length", "0"))
        except ValueError as exc:
            raise ApiError(HTTPStatus.BAD_REQUEST, "请求长度无效。") from exc
        if content_length <= 0:
            raise ApiError(HTTPStatus.BAD_REQUEST, "请求内容不能为空。")
        if content_length > MAX_BODY_BYTES:
            raise ApiError(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, "请求内容过大。")
        try:
            payload = json.loads(self.rfile.read(content_length).decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise ApiError(HTTPStatus.BAD_REQUEST, "JSON 格式无效。") from exc
        if not isinstance(payload, dict):
            raise ApiError(HTTPStatus.BAD_REQUEST, "JSON 顶层必须是对象。")
        return payload

    @staticmethod
    def _required_string(payload: dict[str, Any], name: str, max_length: int) -> str:
        value = payload.get(name)
        if not isinstance(value, str) or not value.strip():
            raise ApiError(HTTPStatus.BAD_REQUEST, f"{name} 不能为空。")
        value = value.strip()
        if len(value) > max_length:
            raise ApiError(HTTPStatus.BAD_REQUEST, f"{name} 过长。")
        return value

    @staticmethod
    def _optional_string(payload: dict[str, Any], name: str, max_length: int) -> str:
        value = payload.get(name, "")
        if value is None:
            return ""
        if not isinstance(value, str):
            raise ApiError(HTTPStatus.BAD_REQUEST, f"{name} 必须是字符串。")
        value = value.strip()
        if len(value) > max_length:
            raise ApiError(HTTPStatus.BAD_REQUEST, f"{name} 过长。")
        return value

    @staticmethod
    def _tags(value: Any) -> list[str]:
        if value in (None, ""):
            return []
        raw_tags = value.split(",") if isinstance(value, str) else value
        if not isinstance(raw_tags, list):
            raise ApiError(HTTPStatus.BAD_REQUEST, "tags 必须是数组或逗号分隔文本。")
        tags: list[str] = []
        for item in raw_tags:
            if not isinstance(item, str):
                raise ApiError(HTTPStatus.BAD_REQUEST, "每个标签都必须是文本。")
            tag = " ".join(item.split())
            if tag and tag not in tags:
                if len(tag) > 32:
                    raise ApiError(HTTPStatus.BAD_REQUEST, "单个标签不能超过 32 个字符。")
                tags.append(tag)
        if len(tags) > 12:
            raise ApiError(HTTPStatus.BAD_REQUEST, "标签不能超过 12 个。")
        return tags

    def _serve_static(self, path: str) -> None:
        if path in ("/", "/index.html"):
            name, content_type = "index.html", "text/html; charset=utf-8"
        elif match := STATIC_ASSET.fullmatch(path):
            name = match[1]
            content_type = "text/css; charset=utf-8" if match[2] == "css" else "text/javascript; charset=utf-8"
        else:
            name = content_type = ""
        asset = files("agent_vault.web_static").joinpath(name)
        if not name or not asset.is_file():
            self._send_bytes(HTTPStatus.NOT_FOUND, b"Not found", "text/plain; charset=utf-8")
            return
        self._send_bytes(HTTPStatus.OK, asset.read_bytes(), content_type)

    def _send_json(self, status: int, payload: dict[str, Any], cookie: str | None = None) -> None:
        encoded = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self._send_bytes(status, encoded, "application/json; charset=utf-8", cookie=cookie)

    def _send_bytes(
        self,
        status: int,
        body: bytes,
        content_type: str,
        cookie: str | None = None,
    ) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        if cookie is not None:
            self.send_header("Set-Cookie", cookie)
        self.end_headers()
        self.wfile.write(body)
