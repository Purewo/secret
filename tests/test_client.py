from __future__ import annotations

from agent_vault.client import SyncClient


def test_pull_encodes_numeric_cursor_from_server(vault_home, fake_keyring, monkeypatch) -> None:
    client = SyncClient(vault_home)
    client.configure("https://vault.example", "avk_test")
    requests: list[str] = []

    def fake_request(method: str, path: str, payload=None):
        requests.append(path)
        return {"entries": [], "unassigned": [], "deleted_records": [], "cursor": 1}

    monkeypatch.setattr(client, "_request", fake_request)

    client.pull()
    client.pull()

    assert requests == ["/api/v1/sync/pull", "/api/v1/sync/pull?cursor=1"]


def test_named_profile_keeps_agent_key_separate(vault_home, fake_keyring) -> None:
    default = SyncClient(vault_home)
    codex = SyncClient(vault_home, profile="codex")
    default.configure("https://other-agent.example", "avk_other")
    codex.configure("https://vault.example", "avk_codex")

    assert default.config_path != codex.config_path
    assert default.status()["base_url"] == "https://other-agent.example"
    assert codex.status()["base_url"] == "https://vault.example"
    assert fake_keyring[("agent-vault-sync-client", "remote-api-key")] == "avk_other"
    assert fake_keyring[("agent-vault-sync-client", "remote-api-key:codex")] == "avk_codex"


def test_legacy_references_round_trip_without_moving_either_password(vault_home, fake_keyring, monkeypatch):
    from agent_vault.client import SyncClient, SyncClientError
    import pytest

    c = SyncClient(vault_home, profile="fixture")
    c.configure("https://example.test", "example-key")
    v = c.vault
    v.init()
    for entry in ("a", "b"):
        v.set_entry(entry, entry)
    v.set_secret("password", "local-a", entry="a")
    cfg = c._config_required()
    cfg["reference_aliases"] = {
        "a_password": {"local": "password", "entry": "a"},
        "password": {"local": "b_password", "entry": "b"},
    }
    c._save_config(cfg)
    payload = {"cursor": 2, "entries": [
        {"id": "a", "description": "a", "revision": 1,
         "variables": [{"name": "a_password", "field_name": "password", "value": "local-a"}]},
        {"id": "b", "description": "b", "revision": 2,
         "variables": [{"name": "password", "value": "remote-b"}]},
    ]}
    sent = []
    def exchange(method, path, body=None):
        if method == "GET":
            return payload
        sent.extend(body["variables"])
        return {"results": [{"ok": True, "revision": 3}]}
    monkeypatch.setattr(c, "_request", exchange)
    c.pull()
    assert v.get_values(["password", "b_password"]) == {"password": "local-a", "b_password": "remote-b"}
    assert v.get_entry("a")["records"][0]["field_name"] == "password"
    assert v.get_entry("b")["records"][0]["field_name"] == "password"
    c.push_entry("a")
    c.push_entry("b")
    assert [(x["name"],x["field_name"],x["value"]) for x in sent] == [
        ("a_password","password","local-a"), ("password","password","remote-b")]
    payload.update(entries=[], deleted_records=[{"name":"password","entry":"b"}], cursor=4)
    c.pull()
    assert v.get_values(["password"]) == {"password":"local-a"}
    assert [r["name"] for r in v.get_entry("b")["records"]] == []
    payload.update(deleted_records=[{"name":"password","entry":"a"}], cursor=5)
    with pytest.raises(SyncClientError):
        c.pull()
    assert c._config_required()["cursor"] == 4
    c.configure("https://example.test", "rotated-example-key")
    assert c._config_required()["reference_aliases"] == cfg["reference_aliases"]


def test_headless_linux_keeps_each_profile_key_in_a_private_file(vault_home, monkeypatch) -> None:
    import pytest

    from agent_vault import client as module
    from agent_vault.client import SyncClientError

    def no_keyring(*_args):
        raise RuntimeError("no keyring backend")

    monkeypatch.setattr(module.keyring, "get_password", no_keyring)
    monkeypatch.setattr(module.keyring, "set_password", no_keyring)
    monkeypatch.setattr(module, "_is_windows", lambda: False)
    first, second = SyncClient(vault_home, profile="one"), SyncClient(vault_home, profile="two")
    first.configure("https://vault.example", "avk_one")
    second.configure("https://vault.example", "avk_two")
    assert (first._api_key(), second._api_key()) == ("avk_one", "avk_two")
    assert first.status()["configured"] is True
    assert "avk_one" not in first.config_path.read_text(encoding="utf-8")

    monkeypatch.setattr(module, "_is_windows", lambda: True)
    with pytest.raises(SyncClientError, match="Credential Manager"):
        SyncClient(vault_home, profile="three").configure("https://vault.example", "avk_three")
    assert not (vault_home / "Client" / "profiles" / "three").exists()
