"""Console routes for entries, categories and secret variables."""
from __future__ import annotations

from http import HTTPStatus
from typing import Any

from .base import ApiError, RequestPrincipal, RouteBase, route

CATEGORY_COLORS = {"mint", "blue", "yellow", "coral", "lilac"}


class VaultRoutes(RouteBase):

    @route("GET", r"/api/snapshot")
    def snapshot(self, path: str) -> None:
        self._require_admin_session()
        self._send_json(HTTPStatus.OK, self._snapshot())

    @route("POST", r"/api/entries")
    def save_entry(self, path: str, principal: RequestPrincipal) -> None:
        self._require_session_from_principal(principal)
        payload = self._read_json()
        entry_id = self._required_string(payload, "id", max_length=80)
        description = self._required_string(payload, "description", max_length=240)
        tags = self._tags(payload.get("tags"))
        category = self._optional_string(payload, "category", max_length=80) or None
        self._require_api_permission(principal, "add", category or "__other__")
        entry = self.server.vault.set_entry(entry_id, description, tags=tags, category=category)
        self._send_json(HTTPStatus.CREATED, {"entry": entry})

    @route("POST", r"/api/entries/rename")
    def rename_entry(self, path: str, principal: RequestPrincipal) -> None:
        self._require_session_from_principal(principal)
        payload = self._read_json()
        entry_id = self._required_string(payload, "id", max_length=80)
        new_id = self._required_string(payload, "name", max_length=80)
        self._send_json(HTTPStatus.OK, {"entry": self.server.vault.rename_entry(entry_id, new_id)})

    @route("POST", r"/api/entries/fields")
    def save_entry_fields(self, path: str, principal: RequestPrincipal) -> None:
        self._require_session_from_principal(principal)
        payload = self._read_json()
        entry = self._required_string(payload, "entry", max_length=80)
        items = payload.get("fields")
        if not isinstance(items, list) or not items:
            raise ApiError(HTTPStatus.BAD_REQUEST, "请至少添加一个字段。")
        fields = []
        for item in items:
            if not isinstance(item, dict):
                raise ApiError(HTTPStatus.BAD_REQUEST, "字段格式无效。")
            name = self._required_string(item, "name", max_length=128)
            value = item.get("value")
            if not isinstance(value, str) or not 0 < len(value) <= 128 * 1024:
                raise ApiError(HTTPStatus.BAD_REQUEST, "请填写有效的变量值。")
            fields.append({"name": name, "value": value, "reference": self._optional_string(item, "reference", max_length=128),
                           "tags": self._tags(item.get("tags")),
                           "note": self._optional_string(item, "note", max_length=240)})
        records = self.server.vault.save_entry_fields(entry, fields)
        self._send_json(HTTPStatus.CREATED, {"records": records})

    @route("POST", r"/api/categories")
    def save_category(self, path: str, principal: RequestPrincipal) -> None:
        self._require_session_from_principal(principal)
        payload = self._read_json()
        category_id = self._required_string(payload, "id", max_length=80)
        name = self._required_string(payload, "name", max_length=40)
        color = self._optional_string(payload, "color", max_length=16) or "mint"
        if color not in CATEGORY_COLORS:
            raise ApiError(HTTPStatus.BAD_REQUEST, "分类颜色无效。")
        category = self.server.vault.set_category(category_id, name, color=color)
        self._send_json(HTTPStatus.CREATED, {"category": category})

    @route("POST", r"/api/categories/assign")
    def assign_category(self, path: str, principal: RequestPrincipal) -> None:
        self._require_session_from_principal(principal)
        payload = self._read_json()
        category_value = payload.get("category")
        if category_value in (None, "", "__other__"):
            category_id = None
        elif isinstance(category_value, str):
            category_id = category_value.strip()
        else:
            raise ApiError(HTTPStatus.BAD_REQUEST, "category 必须是分类标识。")
        entry_ids = payload.get("entries")
        if not isinstance(entry_ids, list) or not entry_ids or not all(
            isinstance(entry_id, str) for entry_id in entry_ids
        ):
            raise ApiError(HTTPStatus.BAD_REQUEST, "entries 必须是非空条目标识数组。")
        if len(entry_ids) > 200:
            raise ApiError(HTTPStatus.BAD_REQUEST, "一次最多移动 200 个资源。")
        assigned = self.server.vault.assign_category(category_id, entry_ids)
        self._send_json(HTTPStatus.OK, {"assigned": len(assigned)})

    @route("POST", r"/api/secrets/reveal")
    def reveal_secret(self, path: str, principal: RequestPrincipal) -> None:
        self._require_session_from_principal(principal)
        payload = self._read_json()
        name = self._required_string(payload, "name", max_length=128)
        record = self.server.vault.get_secret(name)
        self._require_api_permission(principal, "read", self._record_category(record))
        self._send_json(HTTPStatus.OK, {"name": record["name"], "value": record["value"]})

    @route("POST", r"/api/secrets")
    def save_secret(self, path: str, principal: RequestPrincipal) -> None:
        self._require_session_from_principal(principal)
        payload = self._read_json()
        name = self._required_string(payload, "name", max_length=128)
        value = payload.get("value")
        if not isinstance(value, str) or not value:
            raise ApiError(HTTPStatus.BAD_REQUEST, "秘密值不能为空。")
        if len(value) > 128 * 1024:
            raise ApiError(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, "秘密值过长。")
        note = self._optional_string(payload, "note", max_length=240)
        entry = self._optional_string(payload, "entry", max_length=80) or None
        tags = self._tags(payload.get("tags"))
        self._require_api_permission(principal, "add", self._entry_category(entry))
        record = self.server.vault.set_secret(name, value, note=note, tags=tags, entry=entry, require_owner=True, resolve_field=True)
        self._send_json(HTTPStatus.CREATED, {"record": record})

    @route("DELETE", r"/api/secrets/.*")
    def delete_secret(self, path: str, principal: RequestPrincipal) -> None:
        self._require_session_from_principal(principal)
        name = path[len("/api/secrets/") :].strip("/")
        if not name:
            raise ApiError(HTTPStatus.BAD_REQUEST, "变量名不能为空。")
        record = self.server.vault.get_secret(name)
        self._require_api_permission(principal, "delete", self._record_category(record))
        self.server.vault.delete_secret(name)
        self._send_json(HTTPStatus.OK, {"deleted": name})

    def _snapshot(self, principal: RequestPrincipal | None = None) -> dict[str, Any]:
        diagnostics = self.server.vault.diagnose()
        records = self.server.vault.list_records()
        entries = []
        for public_entry in self.server.vault.list_entries():
            detail = self.server.vault.get_entry(public_entry["id"])
            detail["secret_count"] = public_entry["secret_count"]
            detail["variables"] = detail.pop("records")
            entries.append(detail)
        categories = self.server.vault.list_categories()
        category_ids = {category["id"] for category in categories}
        other_count = sum(1 for entry in entries if entry.get("category") not in category_ids)
        categories.append(
            {
                "id": "__other__",
                "name": "其他",
                "color": "neutral",
                "entry_count": other_count,
                "built_in": True,
            }
        )
        unassigned = [record for record in records if not record.get("entry")]
        if principal is not None and principal.kind == "api_key":
            allowed = self._api_key_categories(principal)
            entries = [entry for entry in entries if self._entry_category_value(entry) in allowed]
            unassigned = unassigned if "__other__" in allowed else []
            allowed_entry_ids = {entry["id"] for entry in entries}
            records = [record for record in records if (record.get("entry") in allowed_entry_ids) or (not record.get("entry") and "__other__" in allowed)]
            categories = [category for category in categories if category["id"] in allowed or (category["id"] == "__other__" and "__other__" in allowed)]
        return {
            "status": {
                "ready": diagnostics.vault_exists and diagnostics.key_exists and diagnostics.decryptable,
                "vault_exists": diagnostics.vault_exists,
                "key_exists": diagnostics.key_exists,
                "decryptable": diagnostics.decryptable,
            },
            "metrics": {
                "entries": len(entries),
                "secrets": len(records),
                "unassigned": len(unassigned),
            },
            "entries": entries,
            "categories": categories,
            "unassigned": unassigned,
        }
