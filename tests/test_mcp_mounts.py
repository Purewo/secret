import asyncio
import json
import socket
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
from starlette.responses import JSONResponse

from agent_vault.api_keys import ApiKeyStore
from agent_vault.mcp_services import McpServiceStore
from agent_vault.service_center import CyberStream, build_app
from agent_vault.storage import Vault, VaultError
from test_web import login, request_json, running_web_server

TOKEN = "upstream-secret-token"


@contextmanager
def serve(app):
    server = uvicorn.Server(uvicorn.Config(app, log_level="error"))
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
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
    server = FastMCP("Muse", stateless_http=simple, json_response=simple)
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
        raise ValueError("muse exploded")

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
    with serve(build_app(keys, CyberStream("http://127.0.0.1:9/api/v1", "unused"))) as url:
        yield keys, services, url


def with_session(url, key, action):
    async def run():
        async with httpx.AsyncClient(headers={"Authorization": f"Bearer {key}"}, timeout=30) as client:
            async with streamable_http_client(url, http_client=client) as (reader, writer, _):
                async with ClientSession(reader, writer) as session:
                    await session.initialize()
                    return await action(session)
    return asyncio.run(run())


def search(url, key, query=""):
    result = with_session(url, key, lambda session: session.call_tool("search_tools", {"query": query}))
    assert not result.isError
    return [json.loads(item.text) for item in result.content]


def call(url, key, name, arguments):
    return with_session(url, key, lambda session: session.call_tool(name, arguments))


def test_shared_endpoint_discovers_and_forwards_granted_services(vault_home, fake_keyring, upstream):
    with center(vault_home) as (keys, services, url):
        services.create("muse", "MuseCenter", upstream.url, TOKEN)
        key = keys.create("agent")
        secret = key["api_key"]
        assert search(url, secret) == []
        forward = {"operation": "muse.add_note", "arguments": {"text": "你好"}}
        assert call(url, secret, "call_tool", forward).isError and not upstream.calls

        keys.update_permissions(key["id"], {"service_ids": ["muse"]})
        assert search(url, secret) == [{"service": "muse", "name": "MuseCenter", "count": 3}]
        assert {item["operation"] for item in search(url, secret, "musecenter")} == {
            "muse.add_note", "muse.picture", "muse.broken"}
        assert search(url, secret, "灵感笔记")[0]["operation"] == "muse.add_note"
        [exact] = search(url, secret, "muse.add_note")
        assert exact["inputSchema"]["required"] == ["text"]
        detail = call(url, secret, "describe_tool", {"operation": "muse.add_note"})
        assert json.loads(detail.content[0].text)["inputSchema"] == exact["inputSchema"]

        result = call(url, secret, "call_tool", forward)
        assert not result.isError and result.structuredContent == {"saved": "你好"}
        assert upstream.calls == ["你好"]
        failed = call(url, secret, "call_tool", {"operation": "muse.broken", "arguments": {}})
        assert failed.isError and "muse exploded" in failed.content[0].text

        keys.update_permissions(key["id"], {"service_ids": ["muse", "cyberstream"]})
        overview = search(url, secret)
        assert {"cyberstream", "muse"} == {item["service"] for item in overview}
        assert search(url, secret, "最近入库")[0]["operation"] == "cyberstream.movies.search"


def test_service_endpoint_exposes_native_tools_only_with_a_grant(vault_home, fake_keyring, upstream):
    with center(vault_home) as (keys, services, url):
        key = keys.create("agent")
        secret, headers = key["api_key"], {"Authorization": "Bearer " + key["api_key"]}
        assert httpx.post(url + "/muse", json={}, headers=headers).status_code == 404
        services.create("muse", "MuseCenter", upstream.url, TOKEN)
        assert httpx.post(url + "/muse", json={}, headers=headers).status_code == 403
        keys.update_permissions(key["id"], {"service_ids": ["muse"]})

        tools = with_session(url + "/muse", secret, lambda session: session.list_tools()).tools
        assert [tool.name for tool in tools] == ["add_note", "picture", "broken"]
        assert tools[0].outputSchema
        assert call(url + "/muse", secret, "add_note", {"text": "x"}).structuredContent == {"saved": "x"}
        assert call(url + "/muse", secret, "picture", {}).content[0].mimeType == "image/png"
        assert call(url + "/muse", secret, "broken", {}).isError
        assert call(url + "/muse", secret, "call_tool", {"operation": "muse.add_note", "arguments": {}}).isError
        # The shared endpoint keeps its own three tools.
        shared = with_session(url, secret, lambda session: session.list_tools()).tools
        assert {tool.name for tool in shared} == {"search_tools", "describe_tool", "call_tool"}


def test_unavailable_upstream_is_reported_without_hiding_other_services(vault_home, fake_keyring, upstream):
    with center(vault_home) as (keys, services, url):
        services.create("muse", "MuseCenter", upstream.url, "wrong-token")
        services.create("offline", "Offline", "http://127.0.0.1:9/mcp", TOKEN)
        key = keys.create("agent")
        keys.update_permissions(key["id"], {"service_ids": ["muse", "offline", "cyberstream"]})
        overview = {item["service"]: item for item in search(url, key["api_key"])}
        assert "HTTP 401" in overview["muse"]["error"]
        assert "无法连接" in overview["offline"]["error"]
        assert "category" in overview["cyberstream"]
        assert search(url, key["api_key"], "最近入库")[0]["operation"] == "cyberstream.movies.search"

        failed = call(url + "/offline", key["api_key"], "anything", {})
        assert failed.isError and "无法连接" in failed.content[0].text
        error = with_session(url + "/muse", key["api_key"], list_tools_error)
        assert "HTTP 401" in error and "wrong-token" not in error

        services.update("muse", "MuseCenter", upstream.url, TOKEN)  # A new token bypasses the cached failure.
        assert search(url, key["api_key"], "muse")[0]["operation"] == "muse.add_note"


async def list_tools_error(session):
    with pytest.raises(McpError) as error:
        await session.list_tools()
    return str(error.value)


def test_admin_api_manages_services_without_exposing_tokens(vault_home, fake_keyring, upstream):
    with running_web_server() as address:
        cookie, csrf = login(address)
        session = {"cookie": cookie, "csrf_token": csrf}
        body = {"id": "muse", "name": "MuseCenter", "url": upstream.url, "token": "Bearer " + TOKEN}
        assert request_json(address, "POST", "/api/services", body, cookie=cookie)[0] == 403
        status, created, _ = request_json(address, "POST", "/api/services", body, **session)
        assert status == 201 and created["service"]["has_token"] and TOKEN not in json.dumps(created)
        assert request_json(address, "POST", "/api/services", body, **session)[0] == 400
        assert TOKEN not in json.dumps(request_json(address, "GET", "/api/services", cookie=cookie)[1])
        assert TOKEN not in json.dumps(request_json(address, "GET", "/api/snapshot", cookie=cookie)[1])
        assert TOKEN.encode() not in (vault_home / "Services" / "services.db").read_bytes()

        status, checked, _ = request_json(address, "POST", "/api/services/muse/check", {}, **session)
        assert status == 200 and [tool["name"] for tool in checked["tools"]] == ["add_note", "picture", "broken"]
        edit = {"name": "Muse", "url": upstream.url}
        assert request_json(address, "POST", "/api/services/muse", edit, **session)[1]["service"]["has_token"]
        assert request_json(address, "POST", "/api/services/muse/check", {}, **session)[0] == 200
        request_json(address, "POST", "/api/services/muse", {**edit, "token": ""}, **session)
        status, failed, _ = request_json(address, "POST", "/api/services/muse/check", {}, **session)
        assert status == 502 and "HTTP 401" in failed["error"]
        assert request_json(address, "POST", "/api/services/nothing", edit, **session)[0] == 404

        key = request_json(address, "POST", "/api/api-keys", {"name": "agent"}, **session)[1]["api_key"]
        bearer = {"authorization": "Bearer " + key["api_key"]}
        assert request_json(address, "GET", "/api/services", **bearer)[0] == 403
        assert request_json(address, "POST", "/api/services", body, **bearer)[0] == 403
        assert request_json(address, "DELETE", "/api/services/muse", **bearer)[0] == 403
        permissions = f"/api/api-keys/{key['id']}/permissions"
        assert request_json(address, "POST", permissions, {"service_ids": ["unknown"]}, **session)[0] == 400
        grant = {"service_ids": ["muse", "cyberstream"]}
        assert request_json(address, "POST", permissions, grant, **session)[0] == 200

        assert request_json(address, "DELETE", "/api/services/muse", cookie=cookie)[0] == 403
        assert request_json(address, "DELETE", "/api/services/muse", **session)[0] == 200
        # Recreating the id must not bring the old grant back.
        request_json(address, "POST", "/api/services", body, **session)
        [listed] = request_json(address, "GET", "/api/api-keys", cookie=cookie)[1]["api_keys"]
        assert listed["permissions"]["service_ids"] == ["cyberstream"]


def test_service_configuration_is_validated(vault_home, fake_keyring):
    Vault(vault_home).init()
    store = McpServiceStore(vault_home)
    store.init()
    for url in ("ftp://a/mcp", "mcp.example.com", "http://mcp.example.com/mcp", "http://8.8.8.8/mcp",
                "https://user:pass@example.com/mcp", "https://example.com/mcp#x", "https://example.com:x/mcp"):
        with pytest.raises(VaultError):
            store.create("muse", "Muse", url)
    for service_id in ("cyberstream", "Muse", "a.b", "a/b", "", "1a"):
        with pytest.raises(VaultError):
            store.create(service_id, "Muse", "https://example.com/mcp")
    with pytest.raises(VaultError):
        store.create("muse", "Muse", "https://example.com/mcp", "line\nbreak")
    store.create("lan", "LAN", "http://192.168.31.5:9000/mcp")
    assert [service["id"] for service in store.list()] == ["lan"]
