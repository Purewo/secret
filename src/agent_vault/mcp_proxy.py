"""Streamable HTTP client for mounted MCP services. Requires the services extra."""
from __future__ import annotations

import asyncio
import json
import re
import time
from typing import Any, Awaitable, Callable

import anyio
import httpx
from mcp import ClientSession, McpError, types
from mcp.client.streamable_http import streamable_http_client

from .log_safety import redact
from .mcp_services import RECONNECT_MESSAGE, McpServiceStore
from .storage import VaultError

LIST_TIMEOUT = 15
CALL_TIMEOUT = 80  # Stay below the 90 second reverse proxy limit so callers get a clear error.
CLOSE_TIMEOUT = 3  # Neither a result nor an error waits longer than this for the session to end.
ANSWER_GRACE = 2  # How long an answer may still take to arrive after its HTTP response has ended.
CACHE_SECONDS = 10  # Absorbs bursts of tools/list; upstream changes show up after at most this long.
MAYBE_APPLIED = "。调用可能已执行，请先核实结果，不要直接重试"


class RemoteMcpError(ValueError):
    """A message that is safe to show to callers."""


class NoAnswer(Exception):
    """The HTTP response ended without a valid JSON-RPC answer."""


class _WatchedBody(httpx.AsyncByteStream):
    """Report the end of a response body, which the SDK does not do when the answer is missing."""

    def __init__(self, body: httpx.AsyncByteStream, ended: Callable[[], None]) -> None:
        self.body, self.ended = body, ended
        self.resumable, self.tail = False, b"\n"

    async def __aiter__(self):
        async for chunk in self.body:
            # The SDK resumes an interrupted event stream once it has seen an event id.
            self.resumable = self.resumable or bool(re.search(rb"[\r\n]id:", self.tail + chunk))
            self.tail = (self.tail + chunk)[-3:]
            yield chunk

    async def aclose(self) -> None:
        try:
            await self.body.aclose()
        finally:
            if not self.resumable:
                self.ended()


def _innermost(exc: BaseException) -> BaseException:
    while nested := getattr(exc, "exceptions", None):
        exc = nested[0]
    return exc


def _reason(exc: BaseException, token: str) -> str:
    if isinstance(exc, httpx.HTTPStatusError):
        status = exc.response.status_code
        if status < 400:
            return "上游要求重定向，请管理员改用最终的 MCP 地址"
        return f"上游拒绝了 Bearer Token（HTTP {status}）" if status in {401, 403} else f"上游返回 HTTP {status}"
    if isinstance(exc, (TimeoutError, httpx.TimeoutException)):
        return "上游响应超时"
    if isinstance(exc, McpError):
        return f"上游返回错误：{redact(exc.error.message, token)[:500]}"
    if isinstance(exc, VaultError):
        return "无法读取已保存的 Token"
    if isinstance(exc, httpx.TransportError):
        return "无法连接上游"
    return "上游未返回有效的 MCP 响应"


class RemoteServices:
    def __init__(self, store: McpServiceStore) -> None:
        self.store = store
        self._cache: dict[str, tuple[Any, float, list[types.Tool] | RemoteMcpError]] = {}

    async def _request(self, service: dict, timeout: float, action: Callable[[ClientSession], Awaitable[Any]],
                       *, changes: bool = False):
        # One upstream session per request keeps callers isolated. Calls are never
        # retried, since the upstream may already have applied them.
        if not service["binding_id"]:
            raise RemoteMcpError(f"{service['name']}：{RECONNECT_MESSAGE}")
        done, started, result, token, sent = False, False, None, "", 0
        failures: list[Exception] = []
        scope = anyio.CancelScope()

        async def count_request(request: httpx.Request) -> None:
            nonlocal sent
            sent += request.method == "POST"

        async def inspect(response: httpx.Response) -> None:
            request, status = response.request, response.status_code
            error = httpx.HTTPStatusError("rejected", request=request, response=response)
            # Optional GET/DELETE requests may legitimately be refused.
            if request.method == "POST" and status >= 300:
                failures.append(error)
            if 300 <= status < 400:  # The SDK would follow these within the same host, token included.
                raise error
            if request.method == "POST" and status == 200:
                response.stream = _WatchedBody(response.stream, lambda: expect_answer(request))

        def expect_answer(request: httpx.Request) -> None:
            seen = sent

            def give_up() -> None:
                # Any later request shows that the session moved on, so the answer did arrive.
                if not done and sent == seen and "method" in json.loads(request.content):
                    failures.append(NoAnswer())
                    scope.cancel()

            asyncio.get_running_loop().call_later(ANSWER_GRACE, give_up)

        try:
            token = await asyncio.to_thread(self.store.token, service)
            headers = {"Authorization": f"Bearer {token}"} if token else {}
            with anyio.fail_after(timeout) as scope:
                async with httpx.AsyncClient(headers=headers, timeout=httpx.Timeout(10, read=timeout),
                                             event_hooks={"request": [count_request], "response": [inspect]}) as http:
                    async with streamable_http_client(service["url"], http_client=http) as (reader, writer, _):
                        async with ClientSession(reader, writer) as session:
                            try:
                                await session.initialize()
                                started = True
                                result = await action(session)
                                done = True
                            except Exception as exc:  # Closing the session may fail too and hide this one.
                                failures.append(_innermost(exc))
                                raise
                            finally:
                                scope.deadline = min(scope.deadline, anyio.current_time() + CLOSE_TIMEOUT)
        except Exception as exc:
            failures.append(_innermost(exc))
        if done:  # A failed session teardown does not undo a completed call.
            return result
        error = failures[0]
        reason = _reason(error, token)
        refused = isinstance(error, (McpError, httpx.ConnectError, httpx.ConnectTimeout)) or (
            isinstance(error, httpx.HTTPStatusError) and error.response.status_code < 500)
        if changes and started and not refused:
            reason += MAYBE_APPLIED
        raise RemoteMcpError(f"{service['name']}：{reason}")

    async def tools(self, service: dict, *, fresh: bool = False) -> list[types.Tool]:
        version = (service["binding_id"], service["encrypted_token"])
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
            self._cache[service["id"]] = (version, time.monotonic() + CACHE_SECONDS, exc)
            raise
        self._cache[service["id"]] = (version, time.monotonic() + CACHE_SECONDS, found)
        return found

    async def call(self, service: dict, name: str, arguments: dict | None) -> types.CallToolResult:
        request = types.ClientRequest(types.CallToolRequest(
            params=types.CallToolRequestParams(name=name, arguments=arguments)))
        # send_request forwards the result as is; session.call_tool would list tools again to validate it.
        return await self._request(service, CALL_TIMEOUT,
                                   lambda session: session.send_request(request, types.CallToolResult),
                                   changes=True)


def check_service(store: McpServiceStore, service_id: str) -> list[dict[str, str]]:
    """Connect once from synchronous code and summarize the discovered tools."""
    tools = asyncio.run(RemoteServices(store).tools(store.get(service_id), fresh=True))
    return [{"name": tool.name, "description": (tool.description or tool.title or "")[:300]} for tool in tools]
