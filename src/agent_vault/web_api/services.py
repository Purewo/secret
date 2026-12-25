"""Console routes for mounted MCP services."""
from __future__ import annotations

from http import HTTPStatus

from ..mcp_services import ServiceNotFound
from .base import ApiError, RequestPrincipal, RouteBase, route


class ServiceRoutes(RouteBase):

    @route("GET", r"/api/services")
    def list_services(self, path: str) -> None:
        self._require_admin_session()
        self._send_json(HTTPStatus.OK, {"services": self.server.services.list()})

    @route("POST", r"/api/services(?:/.*)?")
    def save_service(self, path: str, principal: RequestPrincipal) -> None:
        self._require_session_from_principal(principal)
        self._save_or_check_service(path)

    @route("DELETE", r"/api/services/.*")
    def delete_service(self, path: str, principal: RequestPrincipal) -> None:
        self._require_csrf(self._require_session_from_principal(principal))
        service_id = path[len("/api/services/") :].strip("/")
        self.server.services.delete(service_id)
        self.server.api_keys.remove_service(service_id)
        self._send_json(HTTPStatus.OK, {"deleted": service_id})

    def _save_or_check_service(self, path: str) -> None:
        services = self.server.services
        service_id = path.removeprefix("/api/services").strip("/")
        try:
            if service_id.endswith("/check"):
                try:
                    from ..mcp_proxy import RemoteMcpError, check_service
                except ImportError:
                    raise ApiError(HTTPStatus.SERVICE_UNAVAILABLE, "管理台未安装 services 依赖，无法检测 MCP 服务。") from None
                try:
                    tools = check_service(services, service_id.removesuffix("/check"))
                except RemoteMcpError as exc:
                    raise ApiError(HTTPStatus.BAD_GATEWAY, str(exc)) from None
                self._send_json(HTTPStatus.OK, {"tools": tools})
                return
            payload = self._read_json()
            name = self._required_string(payload, "name", max_length=80)
            url = self._required_string(payload, "url", max_length=2048)
            token = self._optional_string(payload, "token", max_length=8200) if "token" in payload else None
            if service_id:
                self._send_json(HTTPStatus.OK, {"service": services.update(service_id, name, url, token)})
            else:
                created = services.create(self._required_string(payload, "id", max_length=40), name, url, token or "")
                self._send_json(HTTPStatus.CREATED, {"service": created})
        except ServiceNotFound as exc:
            raise ApiError(HTTPStatus.NOT_FOUND, str(exc)) from None
