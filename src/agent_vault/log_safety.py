"""Keep credentials out of log output and error messages."""
from __future__ import annotations

import logging
import re

MASK = "***"
_PATTERNS = (
    (re.compile(r"(?i)\b(bearer\s+)[A-Za-z0-9._~+/=-]+"), r"\1" + MASK),
    (re.compile(r"\bavk_[A-Za-z0-9_-]+"), "avk_" + MASK),
    # Query strings and userinfo in URLs may both carry credentials.
    (re.compile(r"(?i)\b(https?://)[^\s/@\"']+@"), r"\1" + MASK + "@"),
    (re.compile(r"(?i)\b(https?://[^\s?\"'<>]+\?)[^\s\"'<>]+"), r"\1" + MASK),
)


def redact(text: str, *secrets: str) -> str:
    for secret in secrets:
        if secret:
            text = text.replace(secret, MASK)
    for pattern, replacement in _PATTERNS:
        text = pattern.sub(replacement, text)
    return text


class RedactingFilter(logging.Filter):
    """Attach to handlers, so records from every library pass through it."""

    def filter(self, record: logging.LogRecord) -> bool:
        if record.name == "uvicorn.access":  # Its formatter needs the original arguments.
            record.args = tuple(redact(arg) if isinstance(arg, str) else arg for arg in record.args or ())
            return True
        message = record.getMessage()
        if record.exc_info:
            message += "\n" + logging.Formatter().formatException(record.exc_info)
            record.exc_info = record.exc_text = None
        record.msg, record.args = redact(message), ()
        return True


def protect_logs(*names: str) -> None:
    """Protect the handlers of the root logger and of loggers that do not propagate to it."""
    for name in ("", *names):
        for handler in logging.getLogger(name).handlers:
            if not any(isinstance(item, RedactingFilter) for item in handler.filters):
                handler.addFilter(RedactingFilter())
