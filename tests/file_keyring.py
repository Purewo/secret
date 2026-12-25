"""Keyring backend for test subprocesses, so they never touch the real credential store."""
import json
import os
from pathlib import Path

from keyring.backend import KeyringBackend


class FileKeyring(KeyringBackend):
    priority = 1

    def _read(self):
        path = Path(os.environ["TEST_KEYRING_FILE"])
        return path, json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}

    def get_password(self, service, username):
        return self._read()[1].get(f"{service}/{username}")

    def set_password(self, service, username, password):
        path, values = self._read()
        path.write_text(json.dumps({**values, f"{service}/{username}": password}), encoding="utf-8")
