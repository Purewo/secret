import asyncio
import json
import socket
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

import pytest

pytest.importorskip("mcp", reason="requires the services extra")
import httpx
import uvicorn
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client

from agent_vault.api_keys import ApiKeyStore
from agent_vault.cyberstream_catalog import CATEGORIES, OPS, discover
from agent_vault.service_center import MOVIES, CyberStream, build_app


def test_category_discovery_and_upload_schema():
    groups = discover("CyberStream")
    assert {item["category"] for item in groups} == set(CATEGORIES)
    summaries = [op for group in groups for op in discover(group["category"])]
    assert {op["operation"] for op in summaries} == set(OPS)
    assert all("inputSchema" not in op for op in summaries)
    upload = "cyberstream.subtitles.upload"
    assert discover("上传本地字幕")[0]["operation"] == upload
    assert "content_base64" in discover(upload)[0]["inputSchema"]["required"]
    args = dict(resource_id="8e060618-3d8e-4536-a4fc-fad92483b520",
                filename="../字幕.srt", content_base64="YQ==")
    with pytest.raises(ValueError):
        OPS[upload].model.model_validate(args)


def test_source_scan_forwards_optional_directory(monkeypatch):
    requests = []

    async def capture(self, method, url, **options):
        requests.append((method, url, options["json"]))
        return httpx.Response(202, request=httpx.Request(method, url),
                              json={"code": 200, "data": {"source_id": 7}})

    monkeypatch.setattr(httpx.AsyncClient, "request", capture)
    op = OPS["cyberstream.scan.source"]
    schema = op.info(schema=True)["inputSchema"]
    assert schema["required"] == ["source_id"]
    assert schema["properties"]["root_path"]["type"] == "string"
    adapter = CyberStream("https://library.example/api/v1", "test-token")
    url = "https://library.example/api/v1/storage/sources/7/scan"
    directory = "来自：云添加/湮灭"
    for fields in ({"root_path": directory}, {}):
        asyncio.run(adapter.invoke(op, {"source_id": 7, **fields}))
    for invalid in ("../other", "/outside", " ", 12):
        with pytest.raises(ValueError):
            asyncio.run(adapter.invoke(op, {"source_id": 7, "root_path": invalid}))
    assert requests == [("POST", url, {"root_path": directory}), ("POST", url, {})]


@pytest.mark.parametrize("endpoint", ["/mcp", "/mcp/cyberstream"])
def test_mcp_discovery_call_and_revocation(vault_home, fake_keyring, endpoint):
    requests = []

    class Library(BaseHTTPRequestHandler):
        def do_GET(self):
            requests.append((urlsplit(self.path), self.headers.get("Authorization")))
            movie = {"id": "123", "title": "Example", "poster_url": "private"}
            body = json.dumps({"code": 200, "data": {
                "items": [movie], "pagination": {"total_pages": 1}
            }}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    upstream = ThreadingHTTPServer(("127.0.0.1", 0), Library)
    threading.Thread(target=upstream.serve_forever, daemon=True).start()
    keys = ApiKeyStore(vault_home)
    keys.init()
    key = keys.create("MCP test")
    adapter = CyberStream(f"http://127.0.0.1:{upstream.server_port}/api/v1", "test-upstream")
    server = uvicorn.Server(uvicorn.Config(build_app(keys, adapter), log_level="warning"))

    async def exercise(url):
        async with httpx.AsyncClient(headers={"Authorization": "Bearer " + key["api_key"]}) as client:
            assert (await client.post(url + "/unknown", json={})).status_code == 404
            assert (await client.post(url + "/cyberstream", json={})).status_code == 403
            if endpoint.endswith("/cyberstream"):
                url += "/cyberstream"
                keys.update_permissions(key["id"], {"service_ids": ["cyberstream"]})
            async with streamable_http_client(url, http_client=client) as (reader, writer, _):
                async with ClientSession(reader, writer) as session:
                    await session.initialize()
                    tools = await session.list_tools()
                    assert {t.name for t in tools.tools} == {"describe_tool", "search_tools", "call_tool"}
                    call = {"operation": MOVIES, "arguments": {"keyword": "示例"}}
                    if endpoint == "/mcp":
                        assert (await session.call_tool("call_tool", call)).isError
                        assert not (await session.call_tool("search_tools", {})).content
                    keys.update_permissions(key["id"], {"service_ids": ["cyberstream"]})
                    results = await session.call_tool("search_tools", {"query": "最近入库"})
                    assert MOVIES in results.content[0].text
                    detail = await session.call_tool("describe_tool", {"operation": MOVIES})
                    assert "page_size" in detail.content[0].text
                    invalid = dict(call, arguments={"url": "arbitrary"})
                    assert (await session.call_tool("call_tool", invalid)).isError
                    result = await session.call_tool("call_tool", call)
                    assert not result.isError
                    movie = json.loads(result.content[0].text)["items"][0]
                    assert movie["title"] == "Example" and "poster_url" not in movie
            keys.revoke(key["id"])
            assert (await client.post(url, json={})).status_code == 401

    try:
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
            thread.start()
            try:
                for _ in range(200):
                    if server.started:
                        break
                    time.sleep(0.025)
                assert server.started
                asyncio.run(exercise(f"http://127.0.0.1:{sock.getsockname()[1]}/mcp"))
                [(path, auth)] = requests
                assert path.path == "/api/v1/movies" and auth == "Bearer test-upstream"
                assert parse_qs(path.query)["keyword"] == ["示例"]
            finally:
                server.should_exit = True
                thread.join(5)
    finally:
        upstream.shutdown()
        upstream.server_close()
