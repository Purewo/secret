"""Skill repository routes for the console and API keys."""
from __future__ import annotations

from http import HTTPStatus
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

from ..skill_store import MAX_PACKAGE_BYTES
from .base import ApiError, RequestPrincipal, RouteBase, route


class SkillRoutes(RouteBase):

    @route("GET", r"/api(?:/v1)?/skills/categories")
    def list_skill_categories(self, path: str) -> None:
        allowed = self._skill_access(path)
        self._send_json(HTTPStatus.OK, {"categories": self.server.skills.categories(allowed)})

    @route("GET", r"/api(?:/v1)?/skills")
    def list_skills(self, path: str) -> None:
        allowed = self._skill_access(path)
        category = parse_qs(urlsplit(self.path).query).get("category", [None])[0]
        self._send_json(HTTPStatus.OK, {"skills": self.server.skills.list_skills(category, allowed)})

    @route("GET", r"/api(?:/v1)?/skills/.*")
    def read_skill(self, path: str) -> None:
        allowed = self._skill_access(path)
        tail = path.split("/skills/", 1)[1]
        parts = [unquote(part) for part in tail.split("/")]
        if len(parts) == 4 and parts[1] == "versions" and parts[3] == "preview":
            self._send_json(HTTPStatus.OK, self.server.skills.preview(parts[0], parts[2], allowed))
            return
        if len(parts) == 4 and parts[1] == "versions" and parts[3] == "download":
            archive, digest = self.server.skills.download(parts[0], parts[2], allowed)
            self._send_skill_file(archive, digest)
            return
        if len(parts) == 1 and parts[0]:
            self._send_json(HTTPStatus.OK, {"skill": self.server.skills.detail(parts[0], allowed)})
            return
        raise ApiError(HTTPStatus.NOT_FOUND, "接口不存在。")

    @route("POST", r"/api/skills/categories")
    def create_skill_category(self, path: str, principal: RequestPrincipal) -> None:
        self._require_session_from_principal(principal)
        payload = self._read_json()
        category = self.server.skills.add_category(
            self._required_string(payload, "id", max_length=80),
            self._required_string(payload, "name", max_length=40),
        )
        self._send_json(HTTPStatus.CREATED, {"category": category})

    @route("POST", r"/api(?:/v1)?/skills/upload")
    def upload_skill(self, path: str, principal: RequestPrincipal) -> None:
        allowed = self._skill_write_access(path, principal)
        if self.headers.get("Content-Type", "").split(";", 1)[0].lower() != "application/zip":
            raise ApiError(HTTPStatus.UNSUPPORTED_MEDIA_TYPE, "请上传 ZIP 压缩包。")
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError as exc:
            raise ApiError(HTTPStatus.BAD_REQUEST, "上传长度无效。") from exc
        if length <= 0 or length > MAX_PACKAGE_BYTES:
            raise ApiError(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, "Skill 压缩包最大 25 MB。")
        query = parse_qs(urlsplit(self.path).query)
        value = lambda key, default="": query.get(key, [default])[0]
        environment = value("environment", "auto")
        if environment not in ("auto", "yes", "no"):
            raise ApiError(HTTPStatus.BAD_REQUEST, "环境依赖选项无效。")
        skill_id = value("skill_id") or None
        category = value("category", "__other__")
        name = value("name")
        description = value("description")
        created = self.server.skills.upload(
            self.rfile, length, name=name, description=description,
            version=value("version"), category=category,
            skill_id=skill_id, environment_note=value("environment_note"),
            requires_environment=None if environment == "auto" else environment == "yes",
            allowed=allowed,
        )
        self._send_json(HTTPStatus.CREATED, {"skill": created})

    @route("POST", r"/api(?:/v1)?/skills/.*")
    def update_skill(self, path: str, principal: RequestPrincipal) -> None:
        parts = [unquote(part) for part in path.split("/skills/", 1)[1].split("/")]
        if len(parts) == 2 and parts[0] and parts[1] == "metadata":
            allowed = self._skill_write_access(path, principal)
            payload = self._read_json()
            if not payload or set(payload) - {"name", "description"}:
                raise ApiError(HTTPStatus.BAD_REQUEST, "仅支持更新 Skill 名称和简介，请至少提供一项。")
            name = self._required_string(payload, "name", 80) if "name" in payload else None
            description = self._required_string(payload, "description", 500) if "description" in payload else None
            updated = self.server.skills.update_metadata(parts[0], name=name, description=description, allowed=allowed)
            self._send_json(HTTPStatus.OK, {"skill": updated})
            return
        raise ApiError(HTTPStatus.NOT_FOUND, "接口不存在。")

    def _skill_access(self, path: str) -> set[str] | None:
        principal = self._require_principal()
        if principal.kind == "session":
            return None
        if not path.startswith("/api/v1/skills"):
            raise ApiError(HTTPStatus.FORBIDDEN, "API Key 只能使用 Skill 查询接口。")
        permissions = (principal.api_key or {}).get("permissions", {})
        allowed = set(permissions.get("skill_categories", [])) if isinstance(permissions, dict) else set()
        if not allowed:
            raise ApiError(HTTPStatus.FORBIDDEN, "API Key 未授权任何 Skill 分类。")
        return allowed

    @staticmethod
    def _skill_write_access(path: str, principal: RequestPrincipal) -> set[str] | None:
        if (principal.kind == "api_key") != path.startswith("/api/v1/skills/"):
            raise ApiError(HTTPStatus.FORBIDDEN, "请使用对应身份的 Skill 写入接口。")
        if principal.kind == "session":
            return None
        permissions = (principal.api_key or {}).get("permissions", {})
        allowed = set(permissions.get("skill_upload_categories", [])) if isinstance(permissions, dict) else set()
        if not allowed:
            raise ApiError(HTTPStatus.FORBIDDEN, "API Key 无权上传或修改任何 Skill 分类。")
        return allowed

    def _send_skill_file(self, path: Path, digest: str) -> None:
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "application/zip")
        self.send_header("Content-Length", str(path.stat().st_size))
        self.send_header("Content-Disposition", f'attachment; filename="{path.name}"')
        self.send_header("X-Content-SHA256", digest)
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        with path.open("rb") as archive:
            while block := archive.read(1024 * 1024):
                self.wfile.write(block)
