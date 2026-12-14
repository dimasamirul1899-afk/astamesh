#!/usr/bin/env python3
"""Local mail relay for AstaMesh engine: POST /send -> Resend API via Muse surrogate.
Binds 127.0.0.1:8799. Requires header X-Relay-Token matching ~/.config/astamesh/relay-token.
Body JSON: {to, subject, text, html?, from?}. Response: {ok, id} or {ok:false, error}.
"""
import json, os, sys, urllib.request, urllib.error
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request, read_json_response

TOKEN_PATH = os.path.expanduser("~/.config/astamesh/relay-token")
TOKEN = open(TOKEN_PATH).read().strip() if os.path.exists(TOKEN_PATH) else ""
DEFAULT_FROM = "AstaMesh <no-reply@astastore.id>"

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise RuntimeError("redirect refused")

def resend_send(payload):
    data = json.dumps(payload).encode()
    req = urllib.request.Request("https://api.resend.com/emails", data=data, method="POST")
    req.add_header("Content-Type", "application/json")
    req.add_header("User-Agent", "astamesh-resend-relay/1.0")
    add_surrogate_to_request(req, "custom.resend", allowed_hosts=("api.resend.com",))
    try:
        with urllib.request.build_opener(urllib.request.ProxyHandler(), NoRedirect()).open(req, timeout=20) as r:
            return r.status, read_json_response(r)
    except urllib.error.HTTPError as e:
        try: return e.code, json.loads(e.read().decode() or "{}")
        except Exception: return e.code, {}

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def _json(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
    def do_GET(self):
        if self.path == "/health": return self._json(200, {"ok": True, "service": "resend-relay"})
        return self._json(404, {"ok": False})
    def do_POST(self):
        if self.path != "/send": return self._json(404, {"ok": False})
        if not TOKEN or self.headers.get("X-Relay-Token") != TOKEN: return self._json(401, {"ok": False, "error": "unauthorized"})
        try:
            body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
        except Exception:
            return self._json(400, {"ok": False, "error": "bad json"})
        to = body.get("to"); subject = body.get("subject"); text = body.get("text"); html = body.get("html")
        if not to or not subject or not (text or html): return self._json(400, {"ok": False, "error": "to/subject/text wajib"})
        payload = {"from": body.get("from") or DEFAULT_FROM, "to": [to] if isinstance(to, str) else to, "subject": subject}
        if text: payload["text"] = text
        if html: payload["html"] = html
        try:
            status, r = resend_send(payload)
        except Exception as e:
            return self._json(502, {"ok": False, "error": f"relay: {e}"})
        if status == 200 and r.get("id"): return self._json(200, {"ok": True, "id": r["id"]})
        return self._json(502, {"ok": False, "error": f"resend {status}: {str(r)[:300]}"})

if __name__ == "__main__":
    port = int(os.environ.get("RELAY_PORT", "8799"))
    ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
