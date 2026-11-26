"""Servercenter's read-only service catalog over streamable HTTP."""
from __future__ import annotations

import argparse
import asyncio
import os
from contextvars import ContextVar
from urllib.parse import urlsplit

import httpx
import uvicorn
from mcp.server.fastmcp import FastMCP
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from starlette.datastructures import Headers
from starlette.responses import JSONResponse

from .api_keys import CYBERSTREAM_MOVIE_SEARCH as MOVIES, CYBERSTREAM_SERVICE, ApiKeyStore
from .storage import Vault, VaultError

DESCRIPTION = "按片名搜索 CyberStream 片库，或查看最近入库的影视，结果按入库时间倒序。"
TERMS = ("cyberstream", "movies", "movie", "film", "recent", "search", "library",
         "片库", "影片", "电影", "影视", "剧集", "最近", "入库", "搜索", "片名")
grants: ContextVar[tuple[str, ...]] = ContextVar("service_ids", default=())


class MovieQuery(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    keyword: str = Field(default="", max_length=120, description="片名关键词，留空查看最近入库")
    page: int = Field(default=1, ge=1, le=10000)
    page_size: int = Field(default=10, ge=1, le=30)


def describe_movies():
    return {"service": CYBERSTREAM_SERVICE, "operation": MOVIES, "description": DESCRIPTION, "inputSchema": MovieQuery.model_json_schema()}


class CyberStream:
    def __init__(self, base_url: str, token: str, *, vault_login: bool = False):
        parts = urlsplit(base_url)
        if not parts.hostname or parts.username or parts.password or parts.query or parts.fragment:
            raise ValueError("Invalid CyberStream API base URL")
        if parts.scheme != "https" and not (
            parts.scheme == "http" and parts.hostname in {"127.0.0.1", "::1", "localhost"}
        ):
            raise ValueError("Use HTTPS for remote CyberStream servers")
        self.movies_url = base_url.rstrip("/") + "/movies"
        self.login_url = base_url.rstrip("/") + "/auth/login"
        self.token = token
        self.vault_login = vault_login
        self.cookies = httpx.Cookies()
        self.login_lock = asyncio.Lock()

    async def _login(self, client: httpx.AsyncClient, previous: httpx.Cookies):
        async with self.login_lock:
            if self.cookies is previous:
                names = ["CYBERSTREAM_BACKEND_USERNAME", "CYBERSTREAM_BACKEND_PASSWORD"]
                account = await asyncio.to_thread(Vault().get_values, names)
                login = await client.post(self.login_url, json={
                    "username": account[names[0]], "password": account[names[1]],
                })
                login.raise_for_status()
                if not client.cookies:
                    raise ValueError("Missing CyberStream session")
                self.cookies = httpx.Cookies(client.cookies)
            client.cookies.update(self.cookies)

    async def movies(self, query: MovieQuery):
        headers = {"Authorization": f"Bearer {self.token}"} if self.token else {}
        params = {**query.model_dump(), "sort_by": "date_added", "order": "desc"}
        try:
            previous = self.cookies
            async with httpx.AsyncClient(timeout=12, cookies=previous) as client:
                response = await client.get(self.movies_url, headers=headers, params=params)
                if response.status_code == 401 and self.vault_login and not self.token:
                    await self._login(client, previous)
                    response = await client.get(self.movies_url, params=params)
            response.raise_for_status()
            payload = response.json()
            if payload["code"] != 200:
                raise ValueError()
            data = payload["data"]
            fields = ("id", "title", "year", "rating", "date_added")
            items = [{key: movie.get(key) for key in fields} for movie in data["items"][:query.page_size]]
            return {"items": items, "page": query.page, "total_pages": int(data["pagination"]["total_pages"])}
        except httpx.HTTPStatusError as exc:
            raise ValueError(f"CyberStream 返回 HTTP {exc.response.status_code}") from None
        except (httpx.HTTPError, VaultError, ValueError, KeyError, AttributeError, TypeError):
            raise ValueError("CyberStream 不可用或返回了未知的数据格式") from None


def build_app(keys: ApiKeyStore, upstream: CyberStream):
    server = FastMCP("Servercenter", stateless_http=True, json_response=True)

    @server.tool()
    def search_tools(query: str = "") -> list[dict]:
        """按需求查找已授权操作并读取参数。空查询列出可用操作。"""
        words = query.strip().lower()
        if CYBERSTREAM_SERVICE in grants.get() and (not words or any(term in words for term in TERMS)):
            return [describe_movies()]
        return []

    @server.tool()
    def describe_tool(operation: str) -> dict:
        """查看已授权操作的说明和参数。"""
        if operation != MOVIES or CYBERSTREAM_SERVICE not in grants.get():
            raise ValueError("操作不可用")
        return describe_movies()

    @server.tool()
    async def call_tool(operation: str, arguments: dict) -> dict:
        """按操作标识和已公布的参数调用服务。"""
        if operation != MOVIES or CYBERSTREAM_SERVICE not in grants.get():
            raise ValueError("操作不可用")
        try:
            query = MovieQuery.model_validate(arguments)
        except ValidationError as exc:
            fields = ", ".join(str(error["loc"][0]) for error in exc.errors())
            raise ValueError(f"参数不符合操作定义：{fields}") from None
        return await upstream.movies(query)

    transport = server.streamable_http_app()

    async def app(scope, receive, send):
        if scope["type"] != "http":
            return await transport(scope, receive, send)
        bearer = Headers(scope=scope).get("authorization", "")
        scheme, _, token = bearer.partition(" ")
        key = await asyncio.to_thread(keys.authenticate, token) if scheme.lower() == "bearer" else None
        if key is None:
            error = JSONResponse({"error": "API Key 无效或已撤销"}, 401, headers={"WWW-Authenticate": "Bearer"})
            return await error(scope, receive, send)
        marker = grants.set(tuple(key["permissions"].get("service_ids", [])))
        try:
            await transport(scope, receive, send)
        finally:
            grants.reset(marker)

    return app


def main():
    parser = argparse.ArgumentParser(description="Servercenter MCP service")
    parser.add_argument("--port", type=int, default=2006)
    parser.add_argument("--vault-login", action="store_true", help="Use the CyberStream account in Agent Vault")
    args = parser.parse_args()
    upstream = CyberStream(
        os.environ.get("CYBERSTREAM_API_BASE", "https://pioneer.fan:884/api/v1"),
        os.environ.get("CYBERSTREAM_API_TOKEN", ""),
        vault_login=args.vault_login,
    )
    keys = ApiKeyStore()
    keys.init()
    uvicorn.run(build_app(keys, upstream), host="127.0.0.1", port=args.port)


if __name__ == "__main__":
    main()
