"""Connect a never-seen upstream to running, unmodified servers through the admin API only.

The console and the gateway run as separate processes from their real entry points.
The upstreams speak MCP with the standard library alone, so nothing here depends on
how the MCP SDK or an earlier test upstream happens to behave.
"""
import json
import os
import socket
import subprocess
import sys
import threading
import time
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

pytest.importorskip("mcp", reason="requires the services extra")
import httpx

from test_mcp_mounts import call, listing, names
from test_web import login, request_json

ROOT = Path(__file__).parent.parent


class Upstream(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, token, tools, port=0):
        super().__init__(("127.0.0.1", port), Handler)
        self.token, self.tools, self.seen, self.calls = token, tools, [], []
        self.url = f"http://127.0.0.1:{self.server_port}/rpc/v1"


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, status, payload=None):
        body = json.dumps(payload).encode() if payload is not None else b""
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self.reply(405)

    do_DELETE = do_GET

    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.seen.append(str(self.headers))
        if self.headers["Authorization"] != f"Bearer {self.server.token}":
            return self.reply(401, {})
        method, params = request["method"], request.get("params") or {}
        if "id" not in request:
            return self.reply(202)
        if method == "initialize":
            result = {"protocolVersion": params["protocolVersion"], "capabilities": {"tools": {}},
                      "serverInfo": {"name": "stdlib", "version": "0"}}
        elif method == "tools/list":  # One tool per page.
            page, tools = int(params.get("cursor", 0)), list(self.server.tools)
            result = {"tools": tools[page:page + 1]}
            if page + 1 < len(tools):
                result["nextCursor"] = str(page + 1)
        else:
            self.server.calls.append(params)
            result = {"content": [{"type": "text", "text": "已处理"}], "structuredContent": {"echo": params["arguments"]},
                      "isError": bool(params["arguments"].get("fail"))}
        self.reply(200, {"jsonrpc": "2.0", "id": request["id"], "result": result})


@contextmanager
def running(upstream):
    thread = threading.Thread(target=upstream.serve_forever, daemon=True)
    thread.start()
    try:
        yield upstream
    finally:
        upstream.shutdown()
        upstream.server_close()
        thread.join(5)


@contextmanager
def process(module, home):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    env = {**os.environ, "AGENT_VAULT_HOME": str(home), "TEST_KEYRING_FILE": str(home.parent / "keyring.json"),
           "PYTHON_KEYRING_BACKEND": "file_keyring.FileKeyring", "PYTHONUNBUFFERED": "1", "PYTHONUTF8": "1",
           "PYTHONPATH": os.pathsep.join([str(ROOT / "src"), str(ROOT / "tests")])}
    log = home.parent / f"{module}.log"
    with log.open("wb") as output:
        child = subprocess.Popen([sys.executable, "-m", module, "--port", str(port)], env=env,
                                 stdout=output, stderr=subprocess.STDOUT)
        try:
            for _ in range(600):
                assert child.poll() is None, log.read_text(encoding="utf-8")
                with socket.socket() as probe:
                    if probe.connect_ex(("127.0.0.1", port)) == 0:
                        break
                time.sleep(0.05)
            yield child, port, log
        finally:
            child.terminate()
            child.wait(10)


def tool(name, **properties):
    return {"name": name, "description": f"说明 {name}", "inputSchema": {"type": "object", "properties": properties}}


def test_new_upstream_needs_no_code_or_restart(vault_home):
    first = Upstream("first-token", [tool("lookup", q={"type": "string"})])
    nested = {"type": "object", "properties": {"sku": {"type": "string"}, "数量": {"type": "integer"}}}
    third = Upstream("third-token", [tool("lookup", sku={"type": "string"}), tool("stock.adjust", item=nested)])
    with (process("agent_vault.web", vault_home) as (web, web_port, web_log),
          process("agent_vault.service_center", vault_home) as (gateway, port, gateway_log), running(first)):
        address, url = ("127.0.0.1", web_port), f"http://127.0.0.1:{port}/mcp"
        cookie, csrf = login(address)

        def admin(method, path, payload=None, status=200):
            code, body, _ = request_json(address, method, path, payload, cookie=cookie, csrf_token=csrf)
            assert code == status, body
            return body

        def key_for(*service_ids):
            key = admin("POST", "/api/api-keys", {"name": "agent"}, 201)["api_key"]
            admin("POST", f"/api/api-keys/{key['id']}/permissions", {"service_ids": list(service_ids)})
            return key["api_key"]

        admin("POST", "/api/services", {"id": "first", "name": "First", "url": first.url, "token": first.token}, 201)
        first_only = key_for("first")
        assert names(url, first_only) == ["first.lookup"]

        # The former built-in service is an ordinary unknown id now.
        headers = {"Authorization": f"Bearer {first_only}"}
        assert httpx.post(url + "/cyberstream", json={}, headers=headers).status_code == 404
        assert call(url, first_only, "cyberstream.movies.search", {}).isError

        with running(third):
            body = {"id": "third", "name": "第三方", "url": third.url, "token": third.token}
            assert third.token not in json.dumps(admin("POST", "/api/services", body, 201))
            checked = admin("POST", "/api/services/third/check", {})["tools"]
            assert [item["name"] for item in checked] == ["lookup", "stock.adjust"]
            both = key_for("first", "third")

            tools = {item.name: item for item in listing(url, both).tools}
            assert set(tools) == {"first.lookup", "third.lookup", "third.stock.adjust"}
            assert tools["third.stock.adjust"].inputSchema == third.tools[1]["inputSchema"]
            arguments = {"item": {"sku": "A-1", "数量": 3}}
            for endpoint, name in ((url, "third.stock.adjust"), (url + "/third", "stock.adjust")):
                assert call(endpoint, both, name, arguments).structuredContent == {"echo": arguments}
            assert third.calls == [{"name": "stock.adjust", "arguments": arguments}] * 2
            assert call(url, both, "third.lookup", {"fail": True}).isError

            seen = len(third.seen)
            assert names(url, first_only) == ["first.lookup"]
            assert call(url, first_only, "third.lookup", {}).isError
            assert httpx.post(url + "/third", json={}, headers=headers).status_code == 403
            assert len(third.seen) == seen

        # Disconnected: only this service fails. Back on the same address: it works again.
        failed = call(url, both, "third.lookup", {})
        assert failed.isError and "无法连接" in failed.content[0].text
        assert not call(url, both, "first.lookup", {}).isError
        with running(Upstream(third.token, third.tools, third.server_port)) as returned:
            assert not call(url, both, "third.lookup", {}).isError
            assert third.token in "".join(returned.seen) and first.token not in "".join(returned.seen + third.seen)
        assert third.token not in "".join(first.seen) and "avk_" not in "".join(first.seen + third.seen)
        assert web.poll() is None and gateway.poll() is None

    assert (vault_home.parent / "keyring.json").exists()  # Not the real credential store.
    logs = web_log.read_text(encoding="utf-8") + gateway_log.read_text(encoding="utf-8")
    stored = b"".join(path.read_bytes() for path in vault_home.rglob("*") if path.is_file())
    for secret in (first.token, third.token, first_only, both):
        assert secret not in logs and secret.encode() not in stored
    assert "POST /mcp" in logs  # The gateway did log, so the check above means something.
