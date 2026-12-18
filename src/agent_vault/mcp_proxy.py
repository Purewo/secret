"""Streamable HTTP client for mounted MCP services. Requires the services extra."""
from __future__ import annotations

import asyncio
import time
from typing import Any, Awaitable, Callable

import anyio
import httpx
from mcp import ClientSession, McpError, types
from mcp.client.streamable_http import streamable_http_client

from .mcp_services import McpServiceStore
from .storage import VaultError

LIST_TIMEOUT = 15
CALL_TIMEOUT = 80  # Stay below the 90 second reverse proxy limit so callers get a clear error.
CACHE_SECONDS = 60
FAILURE_CACHE_SECONDS = 10


class RemoteMcpError(ValueError):
    """A message that is safe to show to callers."""


def _reason(exc: BaseException) -> str:
    nested = getattr(exc, "exceptions", None)
    if nested:
        return _reason(nested[0])
    if isinstance(exc, httpx.HTTPStatusError):
        status = exc.response.status_code
        return f"上游拒绝了 Bearer Token（HTTP {status}）" if status in {401, 403} else f"上游返回 HTTP {status}"
    if isinstance(exc, (TimeoutError, httpx.TimeoutException)):
        return "上游响应超时"
    if isinstance(exc, McpError):
        return f"上游返回错误：{exc.error.message[:500]}"
    if isinstance(exc, VaultError):
        return "无法读取已保存的 Token"
    if isinstance(exc, httpx.TransportError):
        return "无法连接上游"
    return "上游未返回有效的 MCP 响应"


class RemoteServices:
    def __init__(self, store: McpServiceStore) -> None:
        self.store = store
        self._cache: dict[str, tuple[Any, float, list[types.Tool] | RemoteMcpError]] = {}

    async def _request(self, service: dict, timeout: float, action: Callable[[ClientSession], Awaitable[Any]]):
        # One upstream session per request keeps callers isolated. Calls are never
        # retried, since the upstream may already have applied them.
        done, result = False, None
        rejected: list[httpx.HTTPStatusError] = []

        async def note_rejection(response: httpx.Response) -> None:
            # Optional GET/DELETE requests may legitimately be refused.
            if response.request.method == "POST" and response.status_code >= 400:
                rejected.append(httpx.HTTPStatusError("rejected", request=response.request, response=response))

        try:
            token = await asyncio.to_thread(self.store.token, service)
            headers = {"Authorization": f"Bearer {token}"} if token else {}
            with anyio.fail_after(timeout):
                async with httpx.AsyncClient(headers=headers, timeout=httpx.Timeout(10, read=timeout),
                                             event_hooks={"response": [note_rejection]}) as http:
                    async with streamable_http_client(service["url"], http_client=http) as (reader, writer, _):
                        async with ClientSession(reader, writer) as session:
                            await session.initialize()
                            result = await action(session)
                            done = True
        except Exception as exc:
            if not done:  # A failed session teardown does not undo a completed call.
                raise RemoteMcpError(f"{service['name']}：{_reason(rejected[0] if rejected else exc)}") from None
        return result

    async def tools(self, service: dict, *, fresh: bool = False) -> list[types.Tool]:
        version = (service["url"], service["encrypted_token"])
        cached = self._cache.get(service["id"])
        if not fresh and cached and cached[0] == version and time.monotonic() < cached[1]:
            if isinstance(cached[2], RemoteMcpError):
                raise RemoteMcpError(str(cached[2]))
            return cached[2]

        async def fetch(session: ClientSession) -> list[types.Tool]:
            found, cursor, seen = [], None, set()
            while True:
                page = await session.list_tools(params=types.PaginatedRequestParams(cursor=cursor) if cursor else None)
                found += page.tools
                cursor = page.nextCursor
                if not cursor or cursor in seen:
                    return found
                seen.add(cursor)

        try:
            found = await self._request(service, LIST_TIMEOUT, fetch)
        except RemoteMcpError as exc:
            self._cache[service["id"]] = (version, time.monotonic() + FAILURE_CACHE_SECONDS, exc)
            raise
        self._cache[service["id"]] = (version, time.monotonic() + CACHE_SECONDS, found)
        return found

    async def call(self, service: dict, name: str, arguments: dict | None) -> types.CallToolResult:
        request = types.ClientRequest(types.CallToolRequest(
            params=types.CallToolRequestParams(name=name, arguments=arguments)))
        # send_request forwards the result as is; session.call_tool would list tools again to validate it.
        return await self._request(service, CALL_TIMEOUT,
                                   lambda session: session.send_request(request, types.CallToolResult))


def check_service(store: McpServiceStore, service_id: str) -> list[dict[str, str]]:
    """Connect once from synchronous code and summarize the discovered tools."""
    tools = asyncio.run(RemoteServices(store).tools(store.get(service_id), fresh=True))
    return [{"name": tool.name, "description": (tool.description or tool.title or "")[:300]} for tool in tools]
