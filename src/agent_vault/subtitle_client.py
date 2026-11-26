import base64
import json
from pathlib import Path

import httpx
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client

from .client import SyncClientError
from .cyberstream_catalog import MAX_SUBTITLE


async def upload(url: str, key: str, resource_id: str, path: Path, set_default: bool):
    try:
        with path.open("rb") as source:
            content = source.read(MAX_SUBTITLE + 1)
    except OSError as exc:
        raise SyncClientError(f"Cannot read subtitle file: {path}") from exc
    if not 0 < len(content) <= MAX_SUBTITLE:
        raise SyncClientError("Subtitle must be nonempty and no larger than 20 MiB.")
    arguments = {"resource_id": resource_id, "filename": path.name, "set_default": set_default,
                 "content_base64": base64.b64encode(content).decode("ascii")}
    try:
        async with httpx.AsyncClient(headers={"Authorization": f"Bearer {key}"}, timeout=120) as client:
            async with streamable_http_client(url, http_client=client) as (reader, writer, _):
                async with ClientSession(reader, writer) as session:
                    await session.initialize()
                    result = await session.call_tool("call_tool", {
                        "operation": "cyberstream.subtitles.upload", "arguments": arguments,
                    })
    except Exception as exc:
        raise SyncClientError("MCP connection failed; check the endpoint and API Key.") from exc
    if result.isError:
        raise SyncClientError(result.content[0].text)
    return json.loads(result.content[0].text)
