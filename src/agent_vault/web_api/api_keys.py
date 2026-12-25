"""Console routes for managing API keys and their permissions."""
from __future__ import annotations

from http import HTTPStatus

from .base import ApiError, RequestPrincipal, RouteBase, route


class ApiKeyRoutes(RouteBase):

    @route("GET", r"/api/api-keys")
    def list_api_keys(self, path: str) -> None:
        self._require_admin_session()
        self._send_json(HTTPStatus.OK, {"api_keys": self.server.api_keys.list()})

    @route("POST", r"/api/api-keys")
    def create_api_key(self, path: str, principal: RequestPrincipal) -> None:
        self._require_session_from_principal(principal)
        payload = self._read_json()
        name = self._required_string(payload, "name", max_length=80)
        note = self._optional_string(payload, "note", max_length=240)
        created = self.server.api_keys.create(name, note=note)
        self._send_json(HTTPStatus.CREATED, {"api_key": created})

    @route("POST", r"/api/api-keys/(?:.*/)?revoke")
    def revoke_api_key(self, path: str, principal: RequestPrincipal) -> None:
        self._require_session_from_principal(principal)
        key_id = path[len("/api/api-keys/") : -len("/revoke")].strip("/")
        revoked = self.server.api_keys.revoke(key_id)
        self._send_json(HTTPStatus.OK, {"api_key": revoked})

    @route("POST", r"/api/api-keys/(?:.*/)?restore")
    def restore_api_key(self, path: str, principal: RequestPrincipal) -> None:
        self._require_session_from_principal(principal)
        key_id = path[len("/api/api-keys/") : -len("/restore")].strip("/")
        restored = self.server.api_keys.restore(key_id)
        self._send_json(HTTPStatus.OK, {"api_key": restored})

    @route("POST", r"/api/api-keys/(?:.*/)?reveal")
    def reveal_api_key(self, path: str, principal: RequestPrincipal) -> None:
        self._require_session_from_principal(principal)
        key_id = path[len("/api/api-keys/") : -len("/reveal")].strip("/")
        self._send_json(HTTPStatus.OK, {"api_key": self.server.api_keys.reveal(key_id)})

    @route("POST", r"/api/api-keys/(?:.*/)?permissions")
    def update_api_key_permissions(self, path: str, principal: RequestPrincipal) -> None:
        self._require_session_from_principal(principal)
        key_id = path[len("/api/api-keys/") : -len("/permissions")].strip("/")
        payload = self._read_json()
        valid_content_categories = {category["id"] for category in self.server.vault.list_categories()} | {"__other__", "__all__"}
        selected_content = payload.get("categories", [])
        if not isinstance(selected_content, list) or any(
            not isinstance(category, str) or category not in valid_content_categories
            for category in selected_content
        ):
            raise ApiError(HTTPStatus.BAD_REQUEST, "包含不存在的保险柜分类。")
        valid_skill_categories = {category["id"] for category in self.server.skills.categories()} | {"__all__"}
        for field in ("skill_categories", "skill_upload_categories"):
            selected = payload.get(field, [])
            if not isinstance(selected, list) or any(not isinstance(category, str) or category not in valid_skill_categories for category in selected):
                raise ApiError(HTTPStatus.BAD_REQUEST, "包含不存在的 Skill 分类。")
        for field in ("memory_read", "memory_upload", "memory_delete", "backup_read", "backup_upload", "backup_delete"):
            if field in payload and not isinstance(payload[field], bool):
                raise ApiError(HTTPStatus.BAD_REQUEST, "Agent 备份权限必须是布尔值。")
        updated = self.server.api_keys.update_permissions(key_id, payload)
        self._send_json(HTTPStatus.OK, {"api_key": updated})

    @route("DELETE", r"/api/api-keys/.*")
    def delete_api_key(self, path: str, principal: RequestPrincipal) -> None:
        self._require_session_from_principal(principal)
        key_id = path[len("/api/api-keys/") :].strip("/")
        with self.server.backup_owner_lock:
            if self.server.agent_backups.has_backups(key_id):
                raise ApiError(HTTPStatus.CONFLICT, "该 Key 仍绑定 Agent 备份。可停用 Key；永久删除前须先清理备份。")
            self.server.api_keys.delete(key_id)
        self._send_json(HTTPStatus.OK, {"deleted": key_id})
