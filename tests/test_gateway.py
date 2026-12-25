"""The gateway against unrelated upstream MCP services, over real HTTP connections."""
import asyncio
import json
import re
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import urlsplit

import pytest

pytest.importorskip("mcp", reason="requires the services extra")
import httpx
from mcp.server.fastmcp import FastMCP
from starlette.requests import Request
from starlette.responses import JSONResponse, RedirectResponse, Response

import agent_vault
from agent_vault import mcp_proxy
from agent_vault.service_center import UNAVAILABLE
from test_mcp_mounts import call, center, listing, names, serve


class Upstream:
    """A standard MCP server with its own token that records every request it receives."""

    def __init__(self, name, token, stateless):
        self.token, self.headers = token, []
        self.mcp = FastMCP(name, stateless_http=stateless, json_response=stateless)
        self.inner = self.mcp.streamable_http_app()

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http":
            headers = {key.decode(): value.decode() for key, value in scope["headers"]}
            self.headers.append(headers)
            if headers.get("authorization") != f"Bearer {self.token}":
                return await JSONResponse({"error": "no"}, 401)(scope, receive, send)
        await self.inner(scope, receive, send)


@pytest.fixture
def library():
    upstream = Upstream("Library", "library-token", stateless=True)

    @upstream.mcp.tool()
    def search(title: str) -> dict[str, str]:
        """Find a book"""
        return {"book": title}

    return upstream


@pytest.fixture
def weather():
    upstream = Upstream("Weather", "weather-token", stateless=False)

    @upstream.mcp.tool()
    def search(city: str, days: int = 1) -> dict[str, str]:
        """Find a forecast"""
        return {"forecast": f"{city}/{days}"}

    return upstream


def grant(keys, *service_ids):
    key = keys.create("agent")
    keys.update_permissions(key["id"], {"service_ids": list(service_ids)})
    return key["api_key"]


def test_there_are_no_tools_without_a_connection(vault_home, fake_keyring):
    with center(vault_home) as (keys, _, url):
        key = keys.create("agent")["api_key"]
        result = listing(url, key)
        assert result.tools == [] and result.meta is None
        assert call(url, key, "anything.search", {}).isError
        assert httpx.post(url + "/anything", json={}, headers={"Authorization": f"Bearer {key}"}).status_code == 404


def test_backend_names_no_project():
    source = Path(agent_vault.__file__).parent
    for path in source.glob("*.py"):
        assert not re.search(r"cyberstream|musecenter|movie|subtitle|service_operations",
                             path.read_text(encoding="utf-8"), re.I), path.name


def test_same_tool_name_and_separate_identities(vault_home, fake_keyring, library, weather):
    with serve(library) as library_url, serve(weather) as weather_url, center(vault_home) as (keys, services, url):
        services.create("library", "Library", library_url, library.token)
        services.create("weather", "Weather", weather_url, weather.token)
        both, reader = grant(keys, "library", "weather"), grant(keys, "library")

        tools = {tool.name: tool for tool in listing(url, both).tools}
        assert set(tools) == {"library.search", "weather.search"}
        assert tools["library.search"].inputSchema["required"] == ["title"]
        assert set(tools["weather.search"].inputSchema["properties"]) == {"city", "days"}
        assert names(url, reader) == ["library.search"]
        assert names(url + "/weather", both) == ["search"]

        def run(number):
            if number % 2:
                return call(url, both, "weather.search", {"city": str(number), "days": 2}).structuredContent
            return call(url, reader, "library.search", {"title": str(number)}).structuredContent

        with ThreadPoolExecutor(4) as pool:
            assert list(pool.map(run, range(4))) == [
                {"book": "0"}, {"forecast": "1/2"}, {"book": "2"}, {"forecast": "3/2"}]

        # A key without the grant reaches nothing, whichever route or name it tries.
        seen = len(weather.headers)
        assert call(url, reader, "weather.search", {"city": "x"}).isError
        assert call(url + "/library", reader, "weather.search", {"city": "x"}).isError
        denied = httpx.post(url + "/weather", json={}, headers={"Authorization": f"Bearer {reader}"})
        assert denied.status_code == 403
        assert httpx.post(url, json={}, headers={"Authorization": f"Bearer {library.token}"}).status_code == 401
        assert len(weather.headers) == seen

        # Each upstream saw its own token only, and never a caller's key.
        for upstream, foreign in ((library, weather.token), (weather, library.token)):
            assert {headers["authorization"] for headers in upstream.headers} == {f"Bearer {upstream.token}"}
            assert foreign not in str(upstream.headers) and "avk_" not in str(upstream.headers)


def test_upstream_changes_need_no_restart(vault_home, fake_keyring, library, monkeypatch):
    with serve(library) as upstream_url, center(vault_home) as (keys, services, url):
        services.create("library", "Library", upstream_url, library.token)
        key = grant(keys, "library")
        assert names(url, key) == ["library.search"]
        library.mcp.remove_tool("search")
        library.mcp.add_tool(lambda isbn: isbn, name="lookup", description="new")
        assert names(url, key) == ["library.search"]  # A burst of listings is served from the cache.
        assert call(url, key, "library.lookup", {"isbn": "7"}).content[0].text == "7"  # Calls never are.
        assert call(url, key, "library.search", {"title": "x"}).isError
        monkeypatch.setattr(mcp_proxy.time, "monotonic", lambda now=time.monotonic: now() + mcp_proxy.CACHE_SECONDS)
        [tool] = listing(url, key).tools
        assert (tool.name, tool.description) == ("library.lookup", "new")


def test_going_offline_returning_and_removal(vault_home, fake_keyring, library, weather, monkeypatch):
    monkeypatch.setattr(mcp_proxy, "CACHE_SECONDS", 0)
    with serve(weather) as weather_url, center(vault_home) as (keys, services, url):
        with serve(library) as library_url:
            services.create("library", "Library", library_url, library.token)
            services.create("weather", "Weather", weather_url, weather.token)
            key = grant(keys, "library", "weather")
            assert names(url, key) == ["library.search", "weather.search"]

        result = listing(url, key)
        assert [tool.name for tool in result.tools] == ["weather.search"]
        assert "无法连接" in result.meta[UNAVAILABLE]["library"]
        failed = call(url, key, "library.search", {"title": "x"})
        assert failed.isError and "无法连接" in failed.content[0].text and "可能已执行" not in failed.content[0].text
        assert call(url, key, "weather.search", {"city": "x"}).structuredContent == {"forecast": "x/1"}

        returned = Upstream("Library", library.token, stateless=True)
        returned.mcp.add_tool(lambda title: title, name="search")
        with serve(returned, urlsplit(library_url).port):
            assert names(url, key) == ["library.search", "weather.search"]
            assert call(url, key, "library.search", {"title": "back"}).content[0].text == "back"
            services.delete("library")
            result = listing(url, key)
            assert [tool.name for tool in result.tools] == ["weather.search"]
            count = len(returned.headers)
            assert call(url, key, "library.search", {"title": "x"}).isError
            assert len(returned.headers) == count


class Scripted:
    """A minimal upstream whose reaction to tools/call and to the end of a session is scripted."""

    def __init__(self, mode):
        self.mode, self.calls, self.resumed = mode, 0, 0

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return
        request, reply = Request(scope, receive), Response(status_code=202)
        answer = {"jsonrpc": "2.0", "result": {"content": [{"type": "text", "text": "done"}]}}
        if request.method == "DELETE":
            await asyncio.sleep(20 if self.mode.startswith("slow-close") else 0)
        elif request.method == "GET":
            reply = Response(status_code=405)
            if last := request.headers.get("last-event-id"):
                self.resumed += 1
                reply = Response(f"data: {json.dumps({**answer, 'id': int(last)})}\n\n", media_type="text/event-stream")
        else:
            message = json.loads(await request.body())
            answer["id"] = message.get("id")
            if message["method"] == "initialize":
                result = {"protocolVersion": "2025-06-18", "capabilities": {"tools": {}},
                          "serverInfo": {"name": "scripted", "version": "1"}}
                reply = JSONResponse({**answer, "result": result}, headers={"mcp-session-id": "one"})
            elif message["method"] == "tools/list":
                reply = JSONResponse({**answer, "result": {"tools": []}})
            elif message["method"] == "tools/call":
                self.calls += 1
                reply = {
                    "html": Response("<html>", media_type="text/html"),
                    "broken-json": Response('{"jsonrpc"', media_type="application/json"),
                    "empty-stream": Response(": hello\n\n", media_type="text/event-stream"),
                    "resumable": Response(f"id: {answer['id']}\nretry: 600\ndata:\n\n", media_type="text/event-stream"),
                    "error": Response(status_code=500),
                    "slow-close-error": JSONResponse({"jsonrpc": "2.0", "id": answer["id"],
                                                      "error": {"code": -32602, "message": "bad city"}}),
                    "refused": Response(status_code=403),
                }.get(self.mode, JSONResponse(answer))
                if self.mode == "disconnect":
                    start = {"type": "http.response.start", "status": 200, "headers": [
                        (b"content-type", b"application/json"), (b"content-length", b"99")]}
                    await send(start)
                    return await send({"type": "http.response.body", "body": b"{"})
                if self.mode == "slow":
                    await asyncio.sleep(20)
        await reply(scope, receive, send)


@contextmanager
def scripted(vault_home, mode):
    upstream = Scripted(mode)
    with serve(upstream) as upstream_url, center(vault_home) as (keys, services, url):
        services.create("scripted", "Scripted", upstream_url)
        yield upstream, url, grant(keys, "scripted")


@pytest.mark.parametrize("mode", ["html", "broken-json", "empty-stream", "disconnect", "error", "slow"])
def test_unclear_outcome_is_reported_soon_and_never_retried(vault_home, fake_keyring, monkeypatch, mode):
    monkeypatch.setattr(mcp_proxy, "ANSWER_GRACE", 0.3)
    if mode == "slow":
        monkeypatch.setattr(mcp_proxy, "CALL_TIMEOUT", 2)
    with scripted(vault_home, mode) as (upstream, url, key):
        started = time.monotonic()
        result = call(url, key, "scripted.anything", {})
        assert result.isError and "可能已执行" in result.content[0].text
        assert ("超时" in result.content[0].text) == (mode == "slow")
        assert time.monotonic() - started < 12 and upstream.calls == 1


def test_refused_call_is_not_reported_as_possibly_applied(vault_home, fake_keyring):
    with scripted(vault_home, "refused") as (_, url, key):
        result = call(url, key, "scripted.anything", {})
        assert result.isError and "HTTP 403" in result.content[0].text and "可能已执行" not in result.content[0].text


@pytest.mark.parametrize(("mode", "text"), [("slow-close", "done"), ("slow-close-error", "Scripted：上游返回错误：bad city")])
def test_outcome_does_not_wait_for_the_session_to_close(vault_home, fake_keyring, monkeypatch, mode, text):
    monkeypatch.setattr(mcp_proxy, "CLOSE_TIMEOUT", 0.3)
    with scripted(vault_home, mode) as (_, url, key):
        started = time.monotonic()
        assert call(url, key, "scripted.anything", {}).content[0].text == text
        assert time.monotonic() - started < 12


def test_interrupted_stream_may_be_resumed(vault_home, fake_keyring, monkeypatch):
    monkeypatch.setattr(mcp_proxy, "ANSWER_GRACE", 0.1)
    with scripted(vault_home, "resumable") as (upstream, url, key):
        assert call(url, key, "scripted.anything", {}).content[0].text == "done"
        assert (upstream.calls, upstream.resumed) == (1, 1)


def test_token_does_not_follow_a_redirect_on_the_same_host(vault_home, fake_keyring):
    paths = []

    async def shared_host(scope, receive, send):
        if scope["type"] == "http":
            paths.append(scope["path"])
            await RedirectResponse("/other", 307)(scope, receive, send)

    with serve(shared_host) as upstream_url, center(vault_home) as (keys, services, url):
        services.create("moved", "Moved", upstream_url, "moved-token")
        key = grant(keys, "moved")
        assert "重定向" in listing(url, key).meta[UNAVAILABLE]["moved"]
        assert call(url, key, "moved.anything", {}).isError
    assert set(paths) == {"/mcp"}
