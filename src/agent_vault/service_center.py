"""Servercenter's service catalog over streamable HTTP."""
from __future__ import annotations

import argparse
import base64
import binascii
import asyncio
import os
from contextvars import ContextVar
from urllib.parse import urlsplit

import httpx
import uvicorn
from mcp import types
from mcp.server.fastmcp import FastMCP
from pydantic import ValidationError
from starlette.datastructures import Headers
from starlette.responses import JSONResponse

from .api_keys import CYBERSTREAM_MOVIE_SEARCH as MOVIES, CYBERSTREAM_SERVICE, SERVICE_IDS, ApiKeyStore
from .cyberstream_catalog import CATEGORIES, GENERIC_QUERIES, MAX_SUBTITLE, OPS, Operation, discover, ranked, relevance
from .mcp_proxy import RemoteMcpError, RemoteServices
from .mcp_services import McpServiceStore
from .storage import Vault, VaultError

grants: ContextVar[tuple[str, ...]] = ContextVar("service_ids", default=())
# Mounted services this request may use, and the one whose own tools are exposed directly.
mounts: ContextVar[dict[str, dict]] = ContextVar("mounted_services", default={})
direct: ContextVar[dict | None] = ContextVar("direct_service", default=None)


class CyberStream:
    def __init__(self, base_url: str, token: str, *, vault_login: bool = False):
        parts = urlsplit(base_url)
        if not parts.hostname or parts.username or parts.password or parts.query or parts.fragment:
            raise ValueError("Invalid CyberStream API base URL")
        if parts.scheme != "https" and not (
            parts.scheme == "http" and parts.hostname in {"127.0.0.1", "::1", "localhost"}
        ):
            raise ValueError("Use HTTPS for remote CyberStream servers")
        self.base_url = base_url.rstrip("/")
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

    async def invoke(self, op: Operation, arguments: dict):
        try:
            values = op.model.model_validate(arguments).model_dump(exclude_none=True)
        except ValidationError as exc:
            fields = ", ".join(str(error["loc"][0]) for error in exc.errors())
            raise ValueError(f"参数不符合操作定义：{fields}") from None
        route = op.route.format(**{key: values.pop(key) for key in op.path_fields})
        headers = {"Authorization": f"Bearer {self.token}"} if self.token else {}
        if op.name == MOVIES:
            values.update(sort_by="date_added", order="desc")
        if op.name == "cyberstream.subtitles.upload":
            try:
                content = base64.b64decode(values["content_base64"], validate=True)
            except (ValueError, binascii.Error):
                raise ValueError("字幕内容需要有效的 Base64") from None
            if not 0 < len(content) <= MAX_SUBTITLE:
                raise ValueError("字幕应为非空文件，最大 20 MiB")
            options = {"files": {"file": (values["filename"], content, "application/octet-stream")},
                       "data": {"set_default": str(values["set_default"]).lower()}}
        elif op.method in {"GET", "DELETE"}:
            options = {"params": values}
        else:
            options = {"json": values}
        try:
            previous = self.cookies
            async with httpx.AsyncClient(timeout=90, cookies=previous) as client:
                url = self.base_url + route
                response = await client.request(op.method, url, headers=headers, **options)
                if response.status_code == 401 and self.vault_login and not self.token:
                    await self._login(client, previous)
                    response = await client.request(op.method, url, **options)
            response.raise_for_status()
            if op.name == "cyberstream.subtitles.download" and "application/json" not in response.headers.get("content-type", ""):
                return {"content_base64": base64.b64encode(response.content).decode("ascii"),
                        "content_disposition": response.headers.get("content-disposition")}
            payload = response.json()
            if payload["code"] != 200:
                raise ValueError("CyberStream API error")
            data = payload["data"]
            if op.name == MOVIES:
                fields = ("id", "title", "year", "rating", "date_added")
                items = [{key: movie.get(key) for key in fields} for movie in data["items"][:values["page_size"]]]
                return {"items": items, "page": values["page"], "total_pages": int(data["pagination"]["total_pages"])}
            if op.name.startswith("cyberstream.storage."):
                fields = ("id", "name", "type", "status")
                if isinstance(data, list):
                    return {"items": [{key: item.get(key) for key in fields} for item in data]}
                return {key: data.get(key) for key in fields}
            if isinstance(data, dict):
                return data
            return {"items": data} if isinstance(data, list) else {"status": response.status_code, "data": data}
        except httpx.HTTPStatusError as exc:
            raise ValueError(f"CyberStream 返回 HTTP {exc.response.status_code}") from None
        except (httpx.HTTPError, VaultError, ValueError, KeyError, AttributeError, TypeError):
            raise ValueError("CyberStream 不可用或返回了未知的数据格式") from None


def tool_info(service: dict, tool: types.Tool, schema=False) -> dict:
    text = tool.description or tool.title or ""
    item = {"service": service["id"], "operation": f"{service['id']}.{tool.name}",
            "description": text if schema else text[:300]}
    if schema:
        item["inputSchema"] = tool.inputSchema
    return item


async def search_services(query: str, cyberstream: bool, services: dict[str, dict], remote: RemoteServices) -> list[dict]:
    words = query.strip().lower()
    if cyberstream and (words.startswith(CYBERSTREAM_SERVICE) or words in CATEGORIES or words in CATEGORIES.values()):
        return discover(query)

    async def listed(service):
        try:
            return service, await remote.tools(service), None
        except RemoteMcpError as exc:
            return service, [], str(exc)

    selected = [service for service in services.values() if words in (service["id"], service["name"].lower())]
    found = await asyncio.gather(*map(listed, selected or services.values()))
    if selected:
        return [item for service, tools, error in found for item in (
            [{"service": service["id"], "name": service["name"], "error": error}] if error
            else [tool_info(service, tool) for tool in tools])]
    if words in GENERIC_QUERIES:
        return (discover("") if cyberstream else []) + [
            {"service": service["id"], "name": service["name"], **({"error": error} if error else {"count": len(tools)})}
            for service, tools, error in found]
    matches = [(score, op.info) for score, op in ranked(words)] if cyberstream else []
    for service, tools, _ in found:
        for tool in tools:
            def info(schema=False, service=service, tool=tool):
                return tool_info(service, tool, schema)
            if words == f"{service['id']}.{tool.name}".lower():
                return [info(True)]
            label = f"{service['id']} {service['name']} {tool.name} {tool.title or ''} {tool.description or ''}".lower()
            if score := relevance(words, label):
                matches.append((score, info))
    matches.sort(key=lambda match: -match[0])
    return [info(len(matches) == 1) for _, info in matches[:5]]


def build_app(keys: ApiKeyStore, upstream: CyberStream):
    store = McpServiceStore(keys.home.parent)
    store.init()
    remote = RemoteServices(store)
    server = FastMCP("Servercenter", stateless_http=True, json_response=True,
                     max_request_body_size=4*((MAX_SUBTITLE+2)//3) + 65536)

    @server.tool()
    async def search_tools(query: str = "") -> list[dict]:
        """空查询列出已授权服务；输入服务标识、服务名称或分类浏览操作，或用关键词查找操作。"""
        return await search_services(query, CYBERSTREAM_SERVICE in grants.get(), mounts.get(), remote)

    @server.tool()
    async def describe_tool(operation: str) -> dict:
        """读取单个已授权操作的说明和输入参数。"""
        service_id, _, name = operation.partition(".")
        if service := mounts.get().get(service_id):
            for tool in await remote.tools(service):
                if tool.name == name:
                    return tool_info(service, tool, schema=True)
        if CYBERSTREAM_SERVICE not in grants.get() or operation not in OPS:
            raise ValueError("操作不可用")
        return OPS[operation].info(schema=True)

    @server.tool()
    async def call_tool(operation: str, arguments: dict) -> dict:
        """按操作标识和输入参数调用已授权服务。"""
        service_id, _, name = operation.partition(".")
        if (service := mounts.get().get(service_id)) and name:
            return await remote.call(service, name, arguments)
        if CYBERSTREAM_SERVICE not in grants.get() or operation not in OPS:
            raise ValueError("操作不可用")
        return await upstream.invoke(OPS[operation], arguments)

    # A mounted service's own endpoint exposes its native tools instead of the three above.
    handlers = server._mcp_server.request_handlers
    own_list, own_call = handlers[types.ListToolsRequest], handlers[types.CallToolRequest]

    async def list_tools(request: types.ListToolsRequest):
        if service := direct.get():
            return types.ServerResult(types.ListToolsResult(tools=await remote.tools(service)))
        return await own_list(request)

    async def call_native_tool(request: types.CallToolRequest):
        if service := direct.get():
            try:
                result = await remote.call(service, request.params.name, request.params.arguments)
            except RemoteMcpError as exc:
                result = types.CallToolResult(content=[types.TextContent(type="text", text=str(exc))], isError=True)
            return types.ServerResult(result)
        return await own_call(request)

    handlers[types.ListToolsRequest], handlers[types.CallToolRequest] = list_tools, call_native_tool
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
        allowed = tuple(key["permissions"].get("service_ids", []))
        path = scope["path"].removesuffix("/")
        mounted = {record["id"]: record for record in await asyncio.to_thread(store.records)}
        native = None
        if path != "/mcp":
            service = path.removeprefix("/mcp/")
            if not path.startswith("/mcp/") or service not in SERVICE_IDS | mounted.keys():
                return await JSONResponse({"error": "未知 MCP 服务"}, 404)(scope, receive, send)
            if service not in allowed:
                return await JSONResponse({"error": "此 Key 未获该服务授权"}, 403)(scope, receive, send)
            allowed = (service,)
            native = mounted.get(service)
        # Share the stateless SDK transport after resolving the public route and its grants.
        scope = {**scope, "path": "/mcp", "raw_path": b"/mcp"}
        markers = [(grants, grants.set(allowed)), (direct, direct.set(native)),
                   (mounts, mounts.set({key: mounted[key] for key in allowed if key in mounted}))]
        try:
            await transport(scope, receive, send)
        finally:
            for variable, marker in markers:
                variable.reset(marker)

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
