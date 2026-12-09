"""Minimal JSON HTTP client (stdlib only) for workers talking to the Cuewright API."""
from __future__ import annotations

import json
import urllib.error
import urllib.request


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str, body: dict | None = None):
        super().__init__(f"{status} {code}: {message}")
        self.status = status
        self.code = code
        self.body = body or {}


class Api:
    def __init__(self, base_url: str, token: str, timeout: float = 30.0):
        self.base = base_url.rstrip("/")
        self.token = token
        self.timeout = timeout

    def _req(self, method: str, path: str, body: dict | None = None) -> tuple[int, dict | None]:
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.base + path, data=data, method=method)
        req.add_header("authorization", f"Bearer {self.token}")
        req.add_header("user-agent", "cuewright-worker/0.1")
        if data is not None:
            req.add_header("content-type", "application/json")
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as r:
                raw = r.read()
                return r.status, (json.loads(raw) if raw else None)
        except urllib.error.HTTPError as e:
            raw = e.read()
            try:
                payload = json.loads(raw) if raw else {}
            except ValueError:
                payload = {}
            err = payload.get("error", {}) if isinstance(payload, dict) else {}
            raise ApiError(e.code, err.get("code", "HTTP_ERROR"), err.get("message", str(e)), err.get("details")) from None

    def get(self, path: str):
        return self._req("GET", path)

    def post(self, path: str, body: dict | None = None):
        return self._req("POST", path, body if body is not None else {})

    def download(self, signed_path: str) -> bytes:
        """Fetch a short-lived signed URL issued by the API (relative path)."""
        with urllib.request.urlopen(urllib.request.Request(self.base + signed_path, headers={"user-agent": "cuewright-worker/0.1"}), timeout=self.timeout) as r:
            return r.read()
