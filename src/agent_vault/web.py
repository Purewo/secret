from __future__ import annotations

import argparse
import os
import secrets
import threading
import time
import webbrowser
from http import HTTPStatus
from http.server import ThreadingHTTPServer
from typing import Callable, Sequence
from urllib.parse import urlsplit

from .api_keys import ApiKeyStore
from .mcp_services import McpServiceStore
from .memory_store import AgentBackupStore, BackupNotFound
from .skill_store import SkillAccessError, SkillStore
from .storage import Vault, VaultError
from .web_api.api_keys import ApiKeyRoutes
from .web_api.auth import SESSION_TTL_SECONDS, AuthRoutes, WebAuthStore
from .web_api.backups import BackupRoutes
from .web_api.base import ApiError, RequestPrincipal, WebSession, find_route
from .web_api.services import ServiceRoutes
from .web_api.skills import SkillRoutes
from .web_api.sync import SyncRoutes
from .web_api.vault import VaultRoutes

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 2005
DEFAULT_USERNAME = "admin"
DEFAULT_PASSWORD = "123456"
LOGIN_WINDOW_SECONDS = 60
LOGIN_ATTEMPTS_PER_WINDOW = 8


class VaultWebServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(
        self,
        server_address: tuple[str, int],
        vault: Vault,
        api_keys: ApiKeyStore,
        username: str,
        password: str,
        *,
        trust_proxy: bool = False,
    ) -> None:
        self.vault = vault
        self.trust_proxy = trust_proxy
        self.api_keys = api_keys
        self.skills = SkillStore(vault.home)
        self.skills.init()
        self.agent_backups = AgentBackupStore(vault.home)
        self.agent_backups.init()
        self.services = McpServiceStore(vault.home)
        self.services.init()
        self.auth_store = WebAuthStore(vault.home, username, password)
        self.username = self.auth_store.username
        self.sessions: dict[str, WebSession] = {}
        self.failed_logins: dict[str, list[float]] = {}
        self.state_lock = threading.RLock()
        self.backup_owner_lock = threading.RLock()
        super().__init__(server_address, VaultWebHandler)

    def login_allowed(self, client_ip: str) -> bool:
        now = time.monotonic()
        with self.state_lock:
            # Drop every expired address, so rotating clients cannot grow the table forever.
            self.failed_logins = {
                address: recent
                for address, attempts in self.failed_logins.items()
                if (recent := [attempt for attempt in attempts if now - attempt < LOGIN_WINDOW_SECONDS])
            }
            return len(self.failed_logins.get(client_ip, [])) < LOGIN_ATTEMPTS_PER_WINDOW

    def record_failed_login(self, client_ip: str) -> None:
        with self.state_lock:
            self.failed_logins.setdefault(client_ip, []).append(time.monotonic())

    def clear_failed_logins(self, client_ip: str) -> None:
        with self.state_lock:
            self.failed_logins.pop(client_ip, None)

    def issue_session(self) -> tuple[str, WebSession]:
        session_id = secrets.token_urlsafe(32)
        session = WebSession(
            username=self.username,
            csrf_token=secrets.token_urlsafe(24),
            expires_at=time.monotonic() + SESSION_TTL_SECONDS,
        )
        with self.state_lock:
            self._purge_expired_sessions()
            self.sessions[session_id] = session
        return session_id, session

    def get_session(self, session_id: str | None) -> WebSession | None:
        if not session_id:
            return None
        with self.state_lock:
            self._purge_expired_sessions()
            return self.sessions.get(session_id)

    def drop_session(self, session_id: str | None) -> None:
        if not session_id:
            return
        with self.state_lock:
            self.sessions.pop(session_id, None)

    def change_password(self, session_id: str | None, current_password: str, new_password: str) -> None:
        with self.state_lock:
            if self.get_session(session_id) is None:
                raise ApiError(HTTPStatus.UNAUTHORIZED, "登录状态已失效，请重新登录。")
            self.auth_store.change_password(current_password, new_password)
            self.sessions.clear()
            self.failed_logins.clear()

    def _purge_expired_sessions(self) -> None:
        now = time.monotonic()
        expired = [session_id for session_id, session in self.sessions.items() if session.expires_at <= now]
        for session_id in expired:
            self.sessions.pop(session_id, None)


class VaultWebHandler(
    AuthRoutes, VaultRoutes, SyncRoutes, ApiKeyRoutes, ServiceRoutes, SkillRoutes, BackupRoutes
):
    def do_GET(self) -> None:
        self._respond(self._get)

    def do_POST(self) -> None:
        self._respond(self._post)

    def do_DELETE(self) -> None:
        self._respond(self._delete)

    def _get(self, path: str) -> None:
        # Each GET route authenticates itself, since the session check and static files are public.
        if handler := find_route(type(self), "GET", path):
            handler(self, path)
        elif path.startswith("/api/"):
            raise ApiError(HTTPStatus.NOT_FOUND, "接口不存在。")
        else:
            self._serve_static(path)

    def _post(self, path: str) -> None:
        if path == "/api/login":
            self._handle_login()
            return
        principal = self._require_principal()
        if principal.kind == "session":
            assert principal.session is not None
            self._require_csrf(principal.session)
        self._dispatch("POST", path, principal)

    def _delete(self, path: str) -> None:
        self._dispatch("DELETE", path, self._require_principal())

    def _dispatch(self, method: str, path: str, principal: RequestPrincipal) -> None:
        handler = find_route(type(self), method, path)
        if handler is None:
            raise ApiError(HTTPStatus.NOT_FOUND, "接口不存在。")
        handler(self, path, principal)

    def _respond(self, action: Callable[[str], None]) -> None:
        try:
            action(urlsplit(self.path).path)
        except ApiError as exc:
            self._send_json(exc.status, {"error": exc.message})
        except SkillAccessError as exc:
            self._send_json(HTTPStatus.FORBIDDEN, {"error": str(exc)})
        except BackupNotFound as exc:
            self._send_json(HTTPStatus.NOT_FOUND, {"error": str(exc)})
        except VaultError as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
        except BrokenPipeError:
            return
        except Exception as exc:  # Keep implementation details out of the browser response.
            print(f"web request failed: {type(exc).__name__}")
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "服务器暂时无法完成请求。"})

    def log_message(self, message_format: str, *args: object) -> None:
        print(f"[agent-vault-web] {self.address_string()} {message_format % args}")


def build_server(
    host: str = DEFAULT_HOST,
    port: int = DEFAULT_PORT,
    *,
    vault: Vault | None = None,
    username: str | None = None,
    password: str | None = None,
    trust_proxy: bool = False,
) -> VaultWebServer:
    selected_vault = vault or Vault()
    selected_vault.init()
    selected_api_keys = ApiKeyStore(selected_vault.home)
    selected_api_keys.init()
    selected_username = username or os.environ.get("AGENT_VAULT_WEB_USERNAME", DEFAULT_USERNAME)
    selected_password = password or os.environ.get("AGENT_VAULT_WEB_PASSWORD", DEFAULT_PASSWORD)
    if not selected_username or not selected_password:
        raise VaultError("Web username and password cannot be empty.")
    return VaultWebServer((host, port), selected_vault, selected_api_keys, selected_username, selected_password,
                          trust_proxy=trust_proxy)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Run the local Agent Vault web console.")
    parser.add_argument("--host", default=DEFAULT_HOST, help=f"Bind address. Default: {DEFAULT_HOST}")
    parser.add_argument("--port", default=DEFAULT_PORT, type=int, help=f"Listen port. Default: {DEFAULT_PORT}")
    parser.add_argument(
        "--trust-proxy",
        action="store_true",
        default=os.environ.get("AGENT_VAULT_WEB_TRUST_PROXY") == "1",
        help="Rate limit logins by X-Real-IP from a local reverse proxy that always overwrites this header.",
    )
    parser.add_argument("--open", action="store_true", help="Open the console in the default browser.")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        server = build_server(args.host, args.port, trust_proxy=args.trust_proxy)
    except (OSError, VaultError) as exc:
        print(f"error: {exc}")
        return 1

    host, port = server.server_address[:2]
    browser_host = "127.0.0.1" if host in ("0.0.0.0", "::") else host
    url = f"http://{browser_host}:{port}"
    print(f"Agent Vault web console: {url}")
    print("Press Ctrl+C to stop.")
    if args.open:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping Agent Vault web console.")
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
