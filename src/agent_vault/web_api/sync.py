"""API key routes used by the sync client."""
from __future__ import annotations

from http import HTTPStatus
from typing import Any
from urllib.parse import parse_qs, unquote, urlsplit

from ..storage import VaultError
from .base import ApiError, RequestPrincipal, RouteBase, route


class SyncRoutes(RouteBase):

    @route("GET", r"/api/v1/sync/pull")
    def sync_pull(self, path: str) -> None:
        principal = self._require_principal()
        self._require_api_key_principal(principal)
        self._require_api_permission(principal, "read")
        cursor = parse_qs(urlsplit(self.path).query).get("cursor", [""])[0]
        self._send_json(HTTPStatus.OK, self._sync_pull(principal, cursor))

    @route("POST", r"/api/v1/sync/push")
    def sync_push(self, path: str, principal: RequestPrincipal) -> None:
        self._require_api_key_principal(principal)
        self._require_api_permission(principal, "add")
        self._send_json(HTTPStatus.OK, self._sync_push(principal, self._read_json()))

    @route("POST", r"/api/v1/entries/(?:.*/)?push")
    def push_entry(self, path: str, principal: RequestPrincipal) -> None:
        self._require_api_key_principal(principal)
        self._require_api_permission(principal, "add")
        entry_id = unquote(path[len("/api/v1/entries/") : -len("/push")].strip("/"))
        payload = self._read_json()
        payload["id"] = entry_id
        self._send_json(HTTPStatus.OK, self._sync_push(principal, {"entries": [payload]}))

    @route("DELETE", r"/api/v1/entries/.*")
    def delete_synced_entry(self, path: str, principal: RequestPrincipal) -> None:
        self._require_api_key_principal(principal)
        entry_id = unquote(path[len("/api/v1/entries/") :].strip("/"))
        if not entry_id:
            raise ApiError(HTTPStatus.BAD_REQUEST, "条目 ID 不能为空。")
        entry = self.server.vault.get_entry(entry_id)
        category = self._entry_category_value(entry)
        self._require_api_permission(principal, "delete", category)
        result = self.server.vault.delete_entry(entry_id, expected_category=category)
        self._send_json(HTTPStatus.OK, result)

    @route("DELETE", r"/api/v1/secrets/.*")
    def delete_synced_secret(self, path: str, principal: RequestPrincipal) -> None:
        self._require_api_key_principal(principal)
        name = path[len("/api/v1/secrets/") :].strip("/")
        if not name:
            raise ApiError(HTTPStatus.BAD_REQUEST, "变量名不能为空。")
        record = self.server.vault.get_secret(name)
        self._require_api_permission(principal, "delete", self._record_category(record))
        self.server.vault.delete_secret(name)
        self._send_json(HTTPStatus.OK, {"deleted": name})

    def _sync_pull(self, principal: RequestPrincipal, cursor: str) -> dict[str, Any]:
        allowed = self._api_key_categories(principal)
        try:
            after_revision = int(cursor or 0)
        except ValueError as exc:
            raise ApiError(HTTPStatus.BAD_REQUEST, "cursor 必须是整数 revision。") from exc
        changes = self.server.vault.list_sync_changes(after_revision)
        changed_entries = {change["entity_id"] for change in changes if change["entity_type"] == "entry"}
        changed_entries.update(change["parent_id"] for change in changes if change["entity_type"] == "record" and change.get("parent_id"))
        deleted_records = [change for change in changes if change["entity_type"] == "record" and change["operation"] == "delete"]
        deleted_entries = [change for change in changes if change["entity_type"] == "entry" and change["operation"] == "delete"]
        full_pull = after_revision == 0
        entries: list[dict[str, Any]] = []
        current_entries = self.server.vault.list_entries()
        current_entry_ids = {entry["id"] for entry in current_entries}
        for public_entry in current_entries:
            if self._entry_category_value(public_entry) not in allowed and "__all__" not in allowed:
                continue
            if not full_pull and public_entry["id"] not in changed_entries:
                continue
            detail = self.server.vault.get_entry(public_entry["id"])
            variables = []
            newest = detail.get("updated_at", "")
            for public_record in detail.pop("records"):
                full_record = self.server.vault.get_secret(public_record["name"])
                newest = max(newest, full_record.get("updated_at", ""))
                variables.append(
                    {
                        "name": full_record["name"],
                        **({"field_name": full_record["field_name"]} if "field_name" in full_record else {}),
                        "value": full_record["value"],
                        "note": full_record.get("note", ""),
                        "tags": full_record.get("tags", []),
                        "created_at": full_record.get("created_at"),
                        "updated_at": full_record.get("updated_at"),
                    }
                )
            detail["variables"] = variables
            entries.append(detail)

        unassigned = []
        if "__other__" in allowed or "__all__" in allowed:
            for public_record in self.server.vault.list_records():
                if public_record.get("entry"):
                    continue
                full_record = self.server.vault.get_secret(public_record["name"])
                if full_pull or public_record["name"] in {change["entity_id"] for change in changes if change["entity_type"] == "record"}:
                    unassigned.append(
                        {
                            "name": full_record["name"],
                            "value": full_record["value"],
                            "note": full_record.get("note", ""),
                            "tags": full_record.get("tags", []),
                            "created_at": full_record.get("created_at"),
                            "updated_at": full_record.get("updated_at"),
                        }
                    )

        categories = [
            category
            for category in self.server.vault.list_categories()
            if category["id"] in allowed or "__all__" in allowed
        ]
        if "__other__" in allowed or "__all__" in allowed:
            categories.append({"id": "__other__", "name": "其他", "color": "neutral"})
        return {
            "schema_version": 1,
            "cursor": self.server.vault.sync_cursor(),
            "scope": {"categories": sorted(allowed)},
            "metrics": {"entries": len(entries), "unassigned": len(unassigned), "variables": sum(len(entry["variables"]) for entry in entries) + len(unassigned)},
            "categories": categories,
            "entries": entries,
            "unassigned": unassigned,
            "deleted_records": [
                {"name": change["entity_id"], "entry": change.get("parent_id"), "category": change["category"]}
                for change in deleted_records
                if change["category"] in allowed or "__all__" in allowed
            ],
            "deleted_entries": [
                {"id": change["entity_id"], "category": change["category"]}
                for change in deleted_entries
                if change["entity_id"] not in current_entry_ids
                and (change["category"] in allowed or "__all__" in allowed)
            ],
        }

    def _sync_push(self, principal: RequestPrincipal, payload: dict[str, Any]) -> dict[str, Any]:
        items = payload.get("entries", [])
        if not isinstance(items, list):
            raise ApiError(HTTPStatus.BAD_REQUEST, "entries 必须是数组。")
        results: list[dict[str, Any]] = []
        for item in items:
            if not isinstance(item, dict):
                results.append({"ok": False, "code": "invalid_entry", "message": "条目格式无效。"})
                continue
            entry_id = str(item.get("id", "")).strip()
            try:
                category = str(item.get("category") or "__other__")
                self._require_api_permission(principal, "add", category)
                existing = self.server.vault.get_entry(entry_id)
                self._require_api_permission(principal, "read", self._entry_category_value(existing))
                expected_revision = item.get("expected_revision")
                if expected_revision is not None and int(expected_revision) != int(existing.get("revision", 0)):
                    results.append({"ok": False, "code": "conflict", "message": "远端条目已发生变化，请先拉取再解决冲突。", "entry_id": entry_id})
                    continue
            except ApiError as exc:
                results.append({"ok": False, "code": "permission_denied", "message": exc.message, "entry_id": entry_id})
                continue
            except VaultError as exc:
                if "not found" not in str(exc).lower() and "not found" not in str(exc):
                    results.append({"ok": False, "code": "permission_or_validation", "message": str(exc), "entry_id": entry_id})
                    continue
                existing = None
            variables = item.get("variables", [])
            if not isinstance(variables, list) or any(
                not isinstance(variable, dict) or not isinstance(variable.get("name"), str)
                for variable in variables
            ):
                results.append({"ok": False, "code": "invalid_entry", "message": "条目变量格式无效。", "entry_id": entry_id})
                continue
            try:
                prior_records = {record["name"]: record for record in self.server.vault.list_records()}
                for variable in variables:
                    prior = prior_records.get(variable["name"])
                    if prior is not None:
                        self._require_api_permission(principal, "read", self._record_category(prior))
            except ApiError as exc:
                results.append({"ok": False, "code": "permission_denied", "message": exc.message, "entry_id": entry_id})
                continue
            try:
                category_value = None if category == "__other__" else category
                saved = self.server.vault.set_entry(entry_id, str(item.get("description", "")), tags=item.get("tags", []), category=category_value)
                for variable in variables:
                    self.server.vault.set_secret(
                        variable["name"],
                        variable["value"],
                        note=variable.get("note", ""),
                        tags=variable.get("tags", []),
                        entry=entry_id,
                        field_name=variable.get("field_name"),
                    )
                updated_entry = self.server.vault.get_entry(entry_id)
                results.append({"ok": True, "entry_id": entry_id, "updated_at": updated_entry["updated_at"], "revision": updated_entry.get("revision", 0)})
            except (KeyError, TypeError, ValueError) as exc:
                results.append({"ok": False, "code": "invalid_entry", "message": f"条目变量格式无效：{exc}", "entry_id": entry_id})
            except VaultError as exc:
                results.append({"ok": False, "code": "write_failed", "message": str(exc), "entry_id": entry_id})
        return {"schema_version": 1, "results": results}
