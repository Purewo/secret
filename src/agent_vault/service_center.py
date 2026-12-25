"""Servercenter: one MCP endpoint for every connected upstream, over streamable HTTP."""
from __future__ import annotations

import argparse
import asyncio
import logging
from contextvars import ContextVar

import uvicorn
from mcp import types
from mcp.server.fastmcp import FastMCP
from starlette.datastructures import Headers
from starlette.responses import JSONResponse

from .api_keys import ApiKeyStore
from .log_safety import protect_logs
from .mcp_proxy import RemoteMcpError, RemoteServices

logger = logging.getLogger(__name__)
MAX_REQUEST_BYTES = 28 * 1024 * 1024
# tools/list has no error field, so services that could not be listed are reported in its _meta.
UNAVAILABLE = "agent-vault/unavailable"
INACTIVE_MESSAGE = "此服务的授权已停用，请管理员在服务中心确认连接后重新授权此 Key。"
# Connections this request may use, and the one whose own endpoint is being used.
mounts: ContextVar[dict[str, dict]] = ContextVar("mounted_services", default={})
inactive: ContextVar[tuple[str, ...]] = ContextVar("inactive_services", default=())
direct: ContextVar[dict | None] = ContextVar("direct_service", default=None)


async def shared_tools(services: dict[str, dict], paused: tuple[str, ...], remote: RemoteServices) -> types.ListToolsResult:
    """List every granted service. One failing upstream must not hide the others."""
    async def listed(service):
        try:
            return service["id"], await remote.tools(service), None
        except RemoteMcpError as exc:
            logger.warning("Skipped service %s: %s", service["id"], exc)
            return service["id"], [], str(exc)

    found = await asyncio.gather(*map(listed, services.values()))
    # Service ids never contain a dot, so the first one always ends the prefix.
    tools = [tool.model_copy(update={"name": f"{service_id}.{tool.name}"})
             for service_id, native, _ in found for tool in native]
    errors = {service_id: INACTIVE_MESSAGE for service_id in paused}
    errors.update({service_id: error for service_id, _, error in found if error})
    return types.ListToolsResult(tools=tools, _meta={UNAVAILABLE: errors} if errors else None)


def build_app(keys: ApiKeyStore):
    store = keys.services
    remote = RemoteServices(store)
    server = FastMCP("Servercenter", stateless_http=True, json_response=True,
                     max_request_body_size=MAX_REQUEST_BYTES)
    protect_logs()  # FastMCP has just installed the root log handler.

    async def list_tools(request: types.ListToolsRequest):
        if service := direct.get():
            result = types.ListToolsResult(tools=await remote.tools(service))
        else:
            result = await shared_tools(mounts.get(), inactive.get(), remote)
        return types.ServerResult(result)

    async def invoke(name: str, arguments: dict | None) -> types.CallToolResult:
        if service := direct.get():
            return await remote.call(service, name, arguments)
        service_id, _, native = name.partition(".")
        if (service := mounts.get().get(service_id)) and native:
            return await remote.call(service, native, arguments)
        raise ValueError(INACTIVE_MESSAGE if service_id in inactive.get() else "工具不存在或当前 Key 未获授权")

    async def call_tool(request: types.CallToolRequest):
        try:
            result = await invoke(request.params.name, request.params.arguments)
        except ValueError as exc:  # Includes RemoteMcpError.
            result = types.CallToolResult(content=[types.TextContent(type="text", text=str(exc))], isError=True)
        return types.ServerResult(result)

    # Tools depend on the key and path of each request, so bypass FastMCP's global registry.
    handlers = server._mcp_server.request_handlers
    handlers[types.ListToolsRequest], handlers[types.CallToolRequest] = list_tools, call_tool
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
        records = {record["id"]: record for record in await asyncio.to_thread(store.records)}
        # Compare bindings again: the address may have changed since the key was read.
        allowed = {service_id: records[service_id] for service_id, binding in key["service_grants"].items()
                   if service_id in records and records[service_id]["binding_id"] == binding}
        paused = tuple(key["permissions"]["inactive_service_ids"])
        path = scope["path"].removesuffix("/")
        native = None
        if path != "/mcp":
            service_id = path.removeprefix("/mcp/")
            if not path.startswith("/mcp/") or service_id not in records.keys() | set(paused):
                return await JSONResponse({"error": "未知 MCP 服务"}, 404)(scope, receive, send)
            native = allowed.get(service_id)
            if native is None:
                message = INACTIVE_MESSAGE if service_id in paused else "此 Key 未获该服务授权"
                return await JSONResponse({"error": message}, 403)(scope, receive, send)
        # Share the stateless SDK transport after resolving the public route and its grants.
        scope = {**scope, "path": "/mcp", "raw_path": b"/mcp"}
        markers = [(variable, variable.set(value))
                   for variable, value in ((direct, native), (mounts, allowed), (inactive, paused))]
        try:
            await transport(scope, receive, send)
        finally:
            for variable, marker in markers:
                variable.reset(marker)

    return app


def main():
    parser = argparse.ArgumentParser(description="Servercenter MCP service")
    parser.add_argument("--port", type=int, default=2006)
    args = parser.parse_args()
    keys = ApiKeyStore()
    keys.init()
    config = uvicorn.Config(build_app(keys), host="127.0.0.1", port=args.port)
    protect_logs("uvicorn", "uvicorn.access")
    uvicorn.Server(config).run()


if __name__ == "__main__":
    main()
