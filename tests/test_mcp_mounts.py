import asyncio
import json
import logging
import socket
import sqlite3
import threading
import time
from contextlib import contextmanager

import pytest

pytest.importorskip("mcp", reason="requires the services extra")
import httpx
import uvicorn
from mcp import ClientSession, McpError, types
from mcp.client.streamable_http import streamable_http_client
from mcp.server.fastmcp import FastMCP
from starlette.requests import Request
from starlette.responses import JSONResponse, RedirectResponse

from agent_vault.api_keys import ApiKeyStore
from agent_vault.mcp_services import McpServiceStore
from agent_vault.log_safety import RedactingFilter, protect_logs
from agent_vault.service_center import UNAVAILABLE, build_app
from agent_vault.storage import Vault, VaultError
from test_web import login, request_json, running_web_server

TOKEN = "upstream-secret-token"


@contextmanager
def serve(app, port=0):
    server = uvicorn.Server(uvicorn.Config(app, log_level="error"))
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", port))
        thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
        thread.start()
        while not server.started:
            assert thread.is_alive()
            time.sleep(0.01)
        try:
            yield f"http://127.0.0.1:{sock.getsockname()[1]}/mcp"
        finally:
            server.should_exit = True
            thread.join(5)


@pytest.fixture(params=["stateless-json", "stateful-sse"])
def upstream(request):
    simple = request.param == "stateless-json"
    server = FastMCP("Notes", stateless_http=simple, json_response=simple)
    server.calls = []

    @server.tool()
    def add_note(text: str) -> dict[str, str]:
        """保存一条灵感笔记"""
        server.calls.append(text)
        return {"saved": text}

    @server.tool()
    def picture() -> types.CallToolResult:
        """生成图片"""
        return types.CallToolResult(content=[types.ImageContent(type="image", data="YQ==", mimeType="image/png")])

    @server.tool()
    def broken() -> str:
        """总是失败"""
        raise ValueError("notes exploded")

    inner = server.streamable_http_app()

    async def app(scope, receive, send):
        if scope["type"] == "http" and dict(scope["headers"]).get(b"authorization") != f"Bearer {TOKEN}".encode():
            return await JSONResponse({"error": "no"}, 401)(scope, receive, send)
        await inner(scope, receive, send)

    with serve(app) as url:
        server.url = url
        yield server


@contextmanager
def center(vault_home):
    Vault(vault_home).init()
    keys = ApiKeyStore(vault_home)
    keys.init()
    services = McpServiceStore(vault_home)
    services.init()
    with serve(build_app(keys)) as url:
        yield keys, services, url


def with_session(url, key, action):
    async def run():
        async with httpx.AsyncClient(headers={"Authorization": f"Bearer {key}"}, timeout=30) as client:
            async with streamable_http_client(url, http_client=client) as (reader, writer, _):
                async with ClientSession(reader, writer) as session:
                    await session.initialize()
                    return await action(session)
    return asyncio.run(run())


def listing(url, key):
    return with_session(url, key, lambda session: session.list_tools())


def names(url, key):
    return [tool.name for tool in listing(url, key).tools]


def call(url, key, name, arguments):
    return with_session(url, key, lambda session: session.call_tool(name, arguments))


def test_shared_endpoint_lists_and_calls_only_granted_tools(vault_home, fake_keyring, upstream):
    with center(vault_home) as (keys, services, url):
        services.create("notes", "Notes", upstream.url, TOKEN)
        key = keys.create("agent")
        secret = key["api_key"]
        assert names(url, secret) == []
        assert call(url, secret, "notes.add_note", {"text": "你好"}).isError and not upstream.calls

        keys.update_permissions(key["id"], {"service_ids": ["notes"]})
        assert names(url, secret) == ["notes.add_note", "notes.picture", "notes.broken"]
        shared, native = listing(url, secret).tools[0], listing(url + "/notes", secret).tools[0]
        assert shared.inputSchema["required"] == ["text"] and shared.outputSchema
        assert shared.model_dump(exclude={"name"}) == native.model_dump(exclude={"name"})

        result = call(url, secret, "notes.add_note", {"text": "你好"})
        assert not result.isError and result.structuredContent == {"saved": "你好"}
        assert upstream.calls == ["你好"]
        assert call(url, secret, "notes.picture", {}).content[0].mimeType == "image/png"
        failed = call(url, secret, "notes.broken", {})
        assert failed.isError and "notes exploded" in failed.content[0].text
        for unavailable in ("add_note", "notes.", "unknown.add_note", "search_tools", "call_tool"):
            assert call(url, secret, unavailable, {}).isError


def test_same_tool_name_is_routed_by_service(vault_home, fake_keyring, upstream):
    other = FastMCP("Other", stateless_http=True, json_response=True)

    @other.tool()
    def add_note(text: str) -> dict[str, str]:
        return {"other": text}

    with serve(other.streamable_http_app()) as other_url, center(vault_home) as (keys, services, url):
        services.create("notes", "Notes", upstream.url, TOKEN)
        services.create("notes_2", "Other", other_url)
        key = keys.create("agent")
        secret = key["api_key"]
        keys.update_permissions(key["id"], {"service_ids": ["notes", "notes_2"]})
        listed = names(url, secret)
        assert len(listed) == len(set(listed)) and {"notes.add_note", "notes_2.add_note"} <= set(listed)
        assert call(url, secret, "notes.add_note", {"text": "a"}).structuredContent == {"saved": "a"}
        assert call(url, secret, "notes_2.add_note", {"text": "b"}).structuredContent == {"other": "b"}
        assert upstream.calls == ["a"]

        # A dedicated endpoint cannot reach other services, even ones the key may use.
        assert names(url + "/notes_2", secret) == ["add_note"]
        assert call(url + "/notes_2", secret, "notes.add_note", {"text": "c"}).isError
        keys.update_permissions(key["id"], {"service_ids": ["notes_2"]})
        assert names(url, secret) == ["notes_2.add_note"]
        assert call(url, secret, "notes.add_note", {"text": "d"}).isError
        assert upstream.calls == ["a"]


def test_service_endpoint_exposes_native_tools_only_with_a_grant(vault_home, fake_keyring, upstream):
    with center(vault_home) as (keys, services, url):
        key = keys.create("agent")
        secret, headers = key["api_key"], {"Authorization": "Bearer " + key["api_key"]}
        assert httpx.post(url + "/notes", json={}, headers=headers).status_code == 404
        services.create("notes", "Notes", upstream.url, TOKEN)
        assert httpx.post(url + "/notes", json={}, headers=headers).status_code == 403
        keys.update_permissions(key["id"], {"service_ids": ["notes"]})

        tools = with_session(url + "/notes", secret, lambda session: session.list_tools()).tools
        assert [tool.name for tool in tools] == ["add_note", "picture", "broken"]
        assert tools[0].outputSchema
        assert call(url + "/notes", secret, "add_note", {"text": "x"}).structuredContent == {"saved": "x"}
        assert call(url + "/notes", secret, "picture", {}).content[0].mimeType == "image/png"
        assert call(url + "/notes", secret, "broken", {}).isError
        assert call(url + "/notes", secret, "notes.add_note", {"text": "x"}).isError
        assert upstream.calls == ["x"]


def test_unavailable_upstream_is_reported_without_hiding_other_services(vault_home, fake_keyring, upstream):
    with center(vault_home) as (keys, services, url):
        services.create("notes", "Notes", upstream.url, "wrong-token")
        services.create("offline", "Offline", "http://127.0.0.1:9/mcp", TOKEN)
        key = keys.create("agent")
        keys.update_permissions(key["id"], {"service_ids": ["notes", "offline"]})
        result = listing(url, key["api_key"])
        assert result.tools == []
        assert "HTTP 401" in result.meta[UNAVAILABLE]["notes"] and "wrong-token" not in str(result.meta)
        assert "无法连接" in result.meta[UNAVAILABLE]["offline"]

        failed = call(url, key["api_key"], "offline.anything", {})
        assert failed.isError and "无法连接" in failed.content[0].text
        failed = call(url + "/offline", key["api_key"], "anything", {})
        assert failed.isError and "无法连接" in failed.content[0].text
        error = with_session(url + "/notes", key["api_key"], list_tools_error)
        assert "HTTP 401" in error and "wrong-token" not in error

        services.update("notes", "Notes", upstream.url, TOKEN)  # A new token bypasses the cached failure.
        result = listing(url, key["api_key"])
        assert {tool.name for tool in result.tools} == {"notes.add_note", "notes.picture", "notes.broken"}
        assert set(result.meta[UNAVAILABLE]) == {"offline"}
        assert call(url, key["api_key"], "notes.add_note", {"text": "ok"}).structuredContent == {"saved": "ok"}


async def list_tools_error(session):
    with pytest.raises(McpError) as error:
        await session.list_tools()
    return str(error.value)


def test_admin_api_manages_services_without_exposing_tokens(vault_home, fake_keyring, upstream):
    with running_web_server() as address:
        cookie, csrf = login(address)
        session = {"cookie": cookie, "csrf_token": csrf}
        body = {"id": "notes", "name": "Notes", "url": upstream.url, "token": "Bearer " + TOKEN}
        assert request_json(address, "POST", "/api/services", body, cookie=cookie)[0] == 403
        status, created, _ = request_json(address, "POST", "/api/services", body, **session)
        assert status == 201 and created["service"]["has_token"] and TOKEN not in json.dumps(created)
        assert request_json(address, "POST", "/api/services", body, **session)[0] == 400
        assert TOKEN not in json.dumps(request_json(address, "GET", "/api/services", cookie=cookie)[1])
        assert TOKEN not in json.dumps(request_json(address, "GET", "/api/snapshot", cookie=cookie)[1])
        assert TOKEN.encode() not in (vault_home / "Services" / "services.db").read_bytes()

        status, checked, _ = request_json(address, "POST", "/api/services/notes/check", {}, **session)
        assert status == 200 and [tool["name"] for tool in checked["tools"]] == ["add_note", "picture", "broken"]
        edit = {"name": "Notes", "url": upstream.url}
        assert request_json(address, "POST", "/api/services/notes", edit, **session)[1]["service"]["has_token"]
        assert request_json(address, "POST", "/api/services/notes/check", {}, **session)[0] == 200
        request_json(address, "POST", "/api/services/notes", {**edit, "token": ""}, **session)
        status, failed, _ = request_json(address, "POST", "/api/services/notes/check", {}, **session)
        assert status == 502 and "HTTP 401" in failed["error"]
        assert request_json(address, "POST", "/api/services/nothing", edit, **session)[0] == 404

        key = request_json(address, "POST", "/api/api-keys", {"name": "agent"}, **session)[1]["api_key"]
        bearer = {"authorization": "Bearer " + key["api_key"]}
        assert request_json(address, "GET", "/api/services", **bearer)[0] == 403
        assert request_json(address, "POST", "/api/services", body, **bearer)[0] == 403
        assert request_json(address, "DELETE", "/api/services/notes", **bearer)[0] == 403
        permissions = f"/api/api-keys/{key['id']}/permissions"
        assert request_json(address, "POST", permissions, {"service_ids": ["unknown"]}, **session)[0] == 400
        request_json(address, "POST", "/api/services", {**body, "id": "other"}, **session)
        grant = {"service_ids": ["notes", "other"]}
        assert request_json(address, "POST", permissions, grant, **session)[0] == 200

        assert request_json(address, "DELETE", "/api/services/notes", cookie=cookie)[0] == 403
        assert request_json(address, "DELETE", "/api/services/notes", **session)[0] == 200
        # Recreating the id must not bring the old grant back.
        request_json(address, "POST", "/api/services", body, **session)
        [listed] = request_json(address, "GET", "/api/api-keys", cookie=cookie)[1]["api_keys"]
        assert listed["permissions"]["service_ids"] == ["other"]
        assert listed["permissions"]["inactive_service_ids"] == []


def test_service_configuration_is_validated(vault_home, fake_keyring):
    Vault(vault_home).init()
    store = McpServiceStore(vault_home)
    store.init()
    for url in ("ftp://a/mcp", "mcp.example.com", "http://mcp.example.com/mcp", "http://8.8.8.8/mcp",
                "https://user:pass@example.com/mcp", "https://example.com/mcp#x", "https://example.com:x/mcp"):
        with pytest.raises(VaultError):
            store.create("notes", "Notes", url)
    for service_id in ("Notes", "a.b", "a/b", "", "1a"):
        with pytest.raises(VaultError):
            store.create(service_id, "Notes", "https://example.com/mcp")
    with pytest.raises(VaultError):
        store.create("notes", "Notes", "https://example.com/mcp", "line\nbreak")
    store.create("lan", "LAN", "http://192.168.31.5:9000/mcp")
    assert [service["id"] for service in store.list()] == ["lan"]


def test_paused_grant_is_explained_and_cannot_call(vault_home, fake_keyring, upstream):
    with center(vault_home) as (keys, services, url):
        key = keys.create("agent")
        secret, headers = key["api_key"], {"Authorization": "Bearer " + key["api_key"]}
        with sqlite3.connect(keys.path) as db:
            db.execute("UPDATE api_keys SET permissions=?", (json.dumps({"service_ids": ["notes"]}),))
        db.close()
        for _ in range(2):  # Before and after a service with the same id is connected.
            result = listing(url, secret)
            assert result.tools == [] and "重新授权" in result.meta[UNAVAILABLE]["notes"]
            refused = call(url, secret, "notes.add_note", {"text": "x"})
            assert refused.isError and "重新授权" in refused.content[0].text
            response = httpx.post(url + "/notes", json={}, headers=headers)
            assert response.status_code == 403 and "重新授权" in response.json()["error"]
            if not services.list():
                services.create("notes", "Notes", upstream.url, TOKEN)
        assert upstream.calls == []
        keys.update_permissions(key["id"], {"service_ids": ["notes"]})
        assert not call(url, secret, "notes.add_note", {"text": "x"}).isError


def test_token_is_not_sent_to_a_redirect_target(vault_home, fake_keyring):
    received = []

    async def target(scope, receive, send):
        if scope["type"] == "http":
            received.append(dict(scope["headers"]))
            await JSONResponse({})(scope, receive, send)

    with serve(target) as target_url:
        async def redirecting(scope, receive, send):
            if scope["type"] == "http":
                await RedirectResponse(target_url, 307)(scope, receive, send)

        with serve(redirecting) as redirect_url, center(vault_home) as (keys, services, url):
            services.create("notes", "Notes", redirect_url, TOKEN)
            key = keys.create("agent")
            keys.update_permissions(key["id"], {"service_ids": ["notes"]})
            assert listing(url, key["api_key"]).tools == []
            assert call(url, key["api_key"], "notes.add_note", {"text": "x"}).isError
    assert received == []


def test_upstream_errors_do_not_repeat_the_token(vault_home, fake_keyring, caplog):
    async def echo(scope, receive, send):
        if scope["type"] != "http":
            return
        request = json.loads(await Request(scope, receive).body())
        error = {"code": -32000, "message": "bad credential " + TOKEN}
        await JSONResponse({"jsonrpc": "2.0", "id": request.get("id"), "error": error})(scope, receive, send)

    with serve(echo) as echo_url, center(vault_home) as (keys, services, url):
        services.create("notes", "Notes", echo_url, TOKEN)
        key = keys.create("agent")
        keys.update_permissions(key["id"], {"service_ids": ["notes"]})
        reason = listing(url, key["api_key"]).meta[UNAVAILABLE]["notes"]
        assert "bad credential" in reason and TOKEN not in reason
        assert "Skipped service notes" in caplog.text and TOKEN not in caplog.text


def test_server_log_handlers_are_protected(vault_home, fake_keyring):
    Vault(vault_home).init()
    keys = ApiKeyStore(vault_home)
    keys.init()
    uvicorn.Config(build_app(keys))
    protect_logs("uvicorn", "uvicorn.access")
    for name in ("", "uvicorn", "uvicorn.access"):
        handlers = logging.getLogger(name).handlers
        assert handlers and all(any(isinstance(item, RedactingFilter) for item in handler.filters) for handler in handlers)
