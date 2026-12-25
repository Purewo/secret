import io
import json
import logging
import sqlite3

import pytest

from agent_vault.api_keys import ApiKeyStore
from agent_vault.client import build_parser
from agent_vault.log_safety import RedactingFilter, redact
from agent_vault.mcp_services import McpServiceStore
from agent_vault.storage import Vault, VaultError

URL = "https://notes.example/mcp"


@pytest.fixture
def keys(vault_home, fake_keyring):
    Vault(vault_home).init()
    store = ApiKeyStore(vault_home)
    store.init()
    return store


def make_legacy(vault_home, token="old-token"):
    """Write a database exactly as the previous release did."""
    home = vault_home / "Services"
    home.mkdir(parents=True)
    with sqlite3.connect(home / "services.db") as db:
        db.execute("CREATE TABLE services (id TEXT PRIMARY KEY, name TEXT NOT NULL, url TEXT NOT NULL,"
                   " encrypted_token BLOB, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)")
        row = ("notes", "Notes", URL, Vault(vault_home)._encrypt(token), "2026-01-01", "2026-01-01")
        db.execute("INSERT INTO services VALUES (?,?,?,?,?,?)", row)
    db.close()
    return row


def test_existing_connection_is_paused_and_kept_until_reconnected(vault_home, fake_keyring):
    Vault(vault_home).init()
    row = make_legacy(vault_home)
    keys = ApiKeyStore(vault_home)
    keys.init()
    keys.init()  # Repeated upgrades change nothing.
    services = keys.services
    with sqlite3.connect(services.path) as db:
        assert db.execute("SELECT * FROM services").fetchone() == (*row, None)
    [listed] = services.list()
    assert listed["status"] == "reconnect_required" and "重新连接" in listed["status_message"]
    with pytest.raises(VaultError, match="重新连接"):
        services.token(services.get("notes"))
    key = keys.create("agent")
    with pytest.raises(VaultError, match="重新连接"):
        keys.update_permissions(key["id"], {"service_ids": ["notes"]})

    # The administrator confirms the same address; the saved token becomes bound to it.
    assert services.update("notes", "Notes", URL)["status"] == "ready"
    assert services.token(services.get("notes")) == "old-token"
    assert keys.authenticate(key["api_key"])["service_grants"] == {}
    keys.update_permissions(key["id"], {"service_ids": ["notes"]})
    assert keys.authenticate(key["api_key"])["permissions"]["service_ids"] == ["notes"]


def test_existing_token_is_not_reused_for_another_address(vault_home, fake_keyring):
    Vault(vault_home).init()
    make_legacy(vault_home)
    services = McpServiceStore(vault_home)
    services.init()
    with pytest.raises(VaultError, match="Token"):
        services.update("notes", "Notes", "https://other.example/mcp")
    assert services.get("notes")["url"] == URL and services.list()[0]["status"] == "reconnect_required"


def test_token_and_grants_follow_the_address_not_the_id(keys):
    services = keys.services
    services.create("notes", "Notes", URL, "first")
    key = keys.create("agent")
    keys.update_permissions(key["id"], {"service_ids": ["notes"]})

    def permissions():
        return keys.authenticate(key["api_key"])["permissions"]

    services.update("notes", "Renamed", URL)
    services.update("notes", "Renamed", URL, "rotated")
    assert services.token(services.get("notes")) == "rotated"
    assert permissions()["service_ids"] == ["notes"]

    with pytest.raises(VaultError, match="Token"):
        services.update("notes", "Notes", "https://notes.example/other")
    services.update("notes", "Notes", "https://notes.example/other", "second")
    assert permissions()["service_ids"] == [] and permissions()["inactive_service_ids"] == ["notes"]
    keys.update_permissions(key["id"], {"skill_categories": []})  # An unrelated edit keeps it paused.
    assert permissions()["service_ids"] == [] and permissions()["inactive_service_ids"] == ["notes"]
    keys.update_permissions(key["id"], {"service_ids": ["notes"]})
    assert permissions()["service_ids"] == ["notes"] and permissions()["inactive_service_ids"] == []

    # Even if cleanup after a deletion never ran, a recreated id gets no access.
    services.delete("notes")
    services.create("notes", "Notes", URL)
    assert permissions()["service_ids"] == []
    keys.remove_service("notes")
    assert permissions()["inactive_service_ids"] == []


def test_token_is_sealed_with_its_address(keys):
    services = keys.services
    services.create("one", "One", "https://one.example/mcp", "token-one")
    services.create("two", "Two", "https://two.example/mcp")
    with sqlite3.connect(services.path) as db:
        db.execute("UPDATE services SET encrypted_token=(SELECT encrypted_token FROM services WHERE id='one') WHERE id='two'")
    db.close()
    with pytest.raises(VaultError, match="不属于"):
        services.token(services.get("two"))


@pytest.mark.parametrize("value", ["notes", [1], ["Bad Id"], None])
def test_invalid_service_lists_are_rejected(keys, value):
    key = keys.create("agent")
    for field in ("service_ids", "discard_inactive_service_ids"):
        with pytest.raises(VaultError):
            keys.update_permissions(key["id"], {field: value})


def test_credentials_are_redacted():
    text = redact("Authorization: Bearer abc.def avk_12-x https://u:p@a.example/mcp https://a.example/mcp?key=s3cret raw-token",
                  "raw-token")
    assert text == "Authorization: Bearer *** avk_*** https://***@a.example/mcp https://a.example/mcp?*** ***"


def test_log_handler_redacts_messages_and_tracebacks():
    output = io.StringIO()
    handler = logging.StreamHandler(output)
    handler.addFilter(RedactingFilter())
    logger = logging.Logger("test")
    logger.addHandler(handler)
    logger.info('HTTP Request: POST %s "%d"', "https://a.example/mcp?key=s3cret", 200)
    try:
        raise RuntimeError("Bearer s3cret")
    except RuntimeError:
        logger.exception("failed")
    logged = output.getvalue()
    assert "s3cret" not in logged and "a.example/mcp?***" in logged and "RuntimeError" in logged


def test_access_log_keeps_its_arguments():
    record = logging.LogRecord("uvicorn.access", logging.INFO, "", 0, '%s - "%s %s HTTP/%s" %d',
                               ("127.0.0.1", "GET", "/mcp?key=avk_s3cret", "1.1", 200), None)
    assert RedactingFilter().filter(record)
    assert len(record.args) == 5 and "s3cret" not in record.getMessage()


def test_client_has_no_service_specific_commands():
    [commands] = [action.choices for action in build_parser()._actions if action.dest == "command"]
    assert set(commands) == {"configure", "status", "pull", "push-entry", "skills", "backups", "memory"}
