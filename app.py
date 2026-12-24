import json
import os
import re
import subprocess
import threading
import time
import uuid
from datetime import datetime
from pathlib import Path

import requests
from flask import Flask, Response, jsonify, make_response, render_template, request, stream_with_context

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"
PROMPTS_DIR = DATA / "prompts"
CHATS_DIR = DATA / "conversations"
for directory in (PROMPTS_DIR, CHATS_DIR):
    directory.mkdir(parents=True, exist_ok=True)

OLLAMA_URL = os.environ.get("OLLAMA_URL", "http://127.0.0.1:11435").rstrip("/")
HOST = os.environ.get("HOST", "0.0.0.0")
PORT = int(os.environ.get("PORT", "8080"))
HEARTBEAT_TTL = 150

app = Flask(__name__)
app.config["JSON_SORT_KEYS"] = False

state_lock = threading.RLock()
active_requests = {}  # request_id -> {sid, started}
last_seen = {}        # sid -> timestamp
file_lock = threading.RLock()


def now_iso():
    return datetime.now().astimezone().isoformat(timespec="seconds")


def session_id():
    sid = request.cookies.get("lac_sid")
    if not sid or not re.fullmatch(r"[a-f0-9-]{36}", sid):
        sid = str(uuid.uuid4())
    return sid


@app.after_request
def set_session_cookie(response):
    if not request.cookies.get("lac_sid"):
        response.set_cookie("lac_sid", getattr(request, "_lac_sid", str(uuid.uuid4())),
                            httponly=True, samesite="Lax")
    return response


@app.before_request
def attach_session():
    request._lac_sid = session_id()


def safe_id(value):
    return re.sub(r"[^a-zA-Z0-9_.-]", "_", str(value or ""))[:100]


def atomic_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    with file_lock:
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, path)


def read_json(path, default=None):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return default


def prompt_path(prompt_id):
    return PROMPTS_DIR / (safe_id(prompt_id) + ".json")


def chat_path(chat_id):
    return CHATS_DIR / (safe_id(chat_id) + ".json")


def ensure_default_prompt():
    path = prompt_path("default")
    if not path.exists():
        atomic_json(path, {
            "id": "default",
            "name": "Default Assistant",
            "content": "You are a helpful AI assistant. Answer clearly and accurately.",
            "created": now_iso(),
            "modified": now_iso()
        })


ensure_default_prompt()


def ollama_get(path, timeout=8):
    return requests.get(f"{OLLAMA_URL}{path}", timeout=timeout)


def get_models():
    response = ollama_get("/api/tags")
    response.raise_for_status()
    payload = response.json()
    return payload.get("models", [])


def get_model_context_limit(model):
    """Read the model's advertised context_length from /api/show model_info."""
    try:
        response = requests.post(
            f"{OLLAMA_URL}/api/show",
            json={"model": model},
            timeout=15
        )
        response.raise_for_status()
        info = response.json().get("model_info", {}) or {}
        values = []
        for key, value in info.items():
            if str(key).endswith(".context_length"):
                try:
                    values.append(int(value))
                except (TypeError, ValueError):
                    pass
        return max(values) if values else None
    except requests.RequestException:
        return None


def list_prompts():
    prompts = []
    for path in PROMPTS_DIR.glob("*.json"):
        item = read_json(path)
        if isinstance(item, dict) and item.get("id"):
            prompts.append(item)
    return sorted(prompts, key=lambda p: p.get("name", "").lower())


def list_chats():
    chats = []
    for path in CHATS_DIR.glob("*.json"):
        item = read_json(path)
        if isinstance(item, dict) and item.get("id"):
            messages = item.get("messages", [])
            last = next((m.get("content", "") for m in reversed(messages)
                        if m.get("role") == "user"), "")
            chats.append({
                "id": item["id"],
                "created": item.get("created", ""),
                "modified": item.get("modified", ""),
                "model": item.get("model", ""),
                "system_name": (item.get("system_message") or {}).get("name", ""),
                "preview": last[:140]
            })
    return sorted(chats, key=lambda c: c.get("modified", ""), reverse=True)


def other_active_count(sid):
    now = time.time()
    with state_lock:
        stale = [key for key, value in active_requests.items()
                 if now - value["started"] > 60 * 60]
        for key in stale:
            active_requests.pop(key, None)
        return sum(1 for value in active_requests.values() if value["sid"] != sid)


@app.get("/")
def index():
    return render_template("index.html")


@app.get("/api/bootstrap")
def bootstrap():
    try:
        models = get_models()
        ollama_ok = True
        error = None
    except requests.RequestException as exc:
        models, ollama_ok, error = [], False, str(exc)
    sid = request._lac_sid
    with state_lock:
        last_seen[sid] = time.time()
    return jsonify({
        "ollama_ok": ollama_ok,
        "ollama_error": error,
        "models": [{"name": m.get("name"), "size": m.get("size")} for m in models],
        "prompts": list_prompts(),
        "chats": list_chats(),
        "active_elsewhere": other_active_count(sid) > 0,
        "ollama_url": OLLAMA_URL
    })


@app.post("/api/heartbeat")
def heartbeat():
    sid = request._lac_sid
    with state_lock:
        last_seen[sid] = time.time()
    return jsonify({"ok": True, "active_elsewhere": other_active_count(sid) > 0})


@app.get("/api/activity")
def activity():
    ollama_ps = ""
    ollama_ps_running = False
    try:
        result = subprocess.run(
            ["ollama", "ps"],
            capture_output=True,
            text=True,
            timeout=5,
            check=False
        )
        ollama_ps = result.stdout.strip()
        lines = [line for line in ollama_ps.splitlines() if line.strip()] if ollama_ps else []
        ollama_ps_running = len(lines) > 1
        if result.stderr.strip() and not ollama_ps_running:
            ollama_ps = result.stderr.strip()
    except (FileNotFoundError, subprocess.TimeoutExpired, OSError) as exc:
        ollama_ps = str(exc)

    return jsonify({
        "active_elsewhere": other_active_count(request._lac_sid) > 0,
        "ollama_ps": ollama_ps,
        "ollama_ps_running": ollama_ps_running
    })


@app.get("/api/model-context")
def model_context():
    model = request.args.get("model", "").strip()
    if not model:
        return jsonify({"error": "Model is required"}), 400
    return jsonify({"max_context": get_model_context_limit(model)})


@app.post("/api/prompts")
def save_prompt():
    payload = request.get_json(force=True)
    prompt_id = safe_id(payload.get("id") or str(uuid.uuid4()))
    name = str(payload.get("name", "")).strip()
    content = str(payload.get("content", ""))
    if not name or not content.strip():
        return jsonify({"error": "A name and non-empty system message are required."}), 400
    path = prompt_path(prompt_id)
    existing = read_json(path, {})
    prompt = {
        "id": prompt_id,
        "name": name[:120],
        "content": content,
        "created": existing.get("created", now_iso()),
        "modified": now_iso()
    }
    atomic_json(path, prompt)
    return jsonify(prompt)


@app.delete("/api/prompts/<prompt_id>")
def delete_prompt(prompt_id):
    prompt_id = safe_id(prompt_id)
    if prompt_id == "default":
        return jsonify({"error": "The built-in default prompt cannot be deleted."}), 400
    path = prompt_path(prompt_id)
    if not path.exists():
        return jsonify({"error": "System message not found."}), 404
    path.unlink()
    return jsonify({"ok": True})


@app.post("/api/chats")
def create_chat():
    payload = request.get_json(force=True)
    model = str(payload.get("model", "")).strip()
    prompt = payload.get("system_message") or {}
    context = payload.get("context", "128K")
    if not model:
        return jsonify({"error": "Select a model first."}), 400
    if not prompt.get("id") or not prompt.get("content"):
        return jsonify({"error": "Select a valid system message."}), 400
    stamp = datetime.now().astimezone()
    chat_id = stamp.strftime("%Y-%m-%d_%H-%M-%S") + "_" + uuid.uuid4().hex[:6]
    chat = {
        "id": chat_id,
        "created": now_iso(),
        "modified": now_iso(),
        "model": model,
        "context": context,
        "system_message": {
            "id": prompt.get("id"),
            "name": prompt.get("name", "System message"),
            "content": prompt.get("content", "")
        },
        "messages": []
    }
    atomic_json(chat_path(chat_id), chat)
    return jsonify(chat)


@app.get("/api/chats/<chat_id>")
def get_chat(chat_id):
    path = chat_path(chat_id)
    chat = read_json(path)
    if not chat:
        return jsonify({"error": "Conversation not found."}), 404
    return jsonify(chat)


@app.patch("/api/chats/<chat_id>")
def update_chat(chat_id):
    path = chat_path(chat_id)
    chat = read_json(path)
    if not chat:
        return jsonify({"error": "Conversation not found."}), 404
    payload = request.get_json(force=True)
    if "system_message" in payload:
        prompt = payload["system_message"]
        if not prompt.get("content", "").strip():
            return jsonify({"error": "System message cannot be empty."}), 400
        chat["system_message"] = {
            "id": prompt.get("id"),
            "name": str(prompt.get("name", "System message"))[:120],
            "content": prompt["content"]
        }
    if "model" in payload:
        chat["model"] = str(payload["model"])
    if "context" in payload:
        chat["context"] = payload["context"]
    if "title" in payload:
        chat["title"] = str(payload["title"])[:160]
    chat["modified"] = now_iso()
    atomic_json(path, chat)
    return jsonify(chat)


@app.delete("/api/chats/<chat_id>")
def delete_chat(chat_id):
    path = chat_path(chat_id)
    if not path.exists():
        return jsonify({"error": "Conversation not found."}), 404
    path.unlink()
    return jsonify({"ok": True})


@app.post("/api/chats/<chat_id>/chat")
def chat_stream(chat_id):
    path = chat_path(chat_id)
    chat = read_json(path)
    if not chat:
        return jsonify({"error": "Conversation not found."}), 404
    payload = request.get_json(force=True)
    user_text = str(payload.get("message", "")).strip()
    if not user_text:
        return jsonify({"error": "Message is empty."}), 400

    model = chat.get("model")
    system = chat.get("system_message", {}).get("content", "")
    messages = [{"role": "system", "content": system}]
    messages.extend({"role": m["role"], "content": m["content"]}
                    for m in chat.get("messages", [])
                    if m.get("role") in ("user", "assistant"))
    messages.append({"role": "user", "content": user_text})

    context = str(chat.get("context", "128K"))
    options = {}
    if context in ("64K", "128K", "256K"):
        options["num_ctx"] = int(context[:-1]) * 1024
    elif context == "max":
        max_ctx = get_model_context_limit(model)
        if max_ctx:
            options["num_ctx"] = max_ctx

    request_id = str(uuid.uuid4())
    sid = request._lac_sid
    with state_lock:
        active_requests[request_id] = {"sid": sid, "started": time.time()}

    # Persist the user's message before inference, so it survives a disconnect.
    chat["messages"].append({"role": "user", "content": user_text, "created": now_iso()})
    chat["modified"] = now_iso()
    atomic_json(path, chat)

    def generate():
        assistant_text = ""
        try:
            body = {"model": model, "messages": messages, "stream": True}
            if options:
                body["options"] = options
            with requests.post(f"{OLLAMA_URL}/api/chat", json=body,
                               stream=True, timeout=(10, 3600)) as upstream:
                upstream.raise_for_status()
                for line in upstream.iter_lines(decode_unicode=True):
                    if not line:
                        continue
                    try:
                        chunk = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    if chunk.get("error"):
                        yield "data: " + json.dumps({"error": chunk["error"]}) + "\n\n"
                        return
                    piece = (chunk.get("message") or {}).get("content", "")
                    if piece:
                        assistant_text += piece
                        yield "data: " + json.dumps({"token": piece}, ensure_ascii=False) + "\n\n"
                    if chunk.get("done"):
                        break
            if assistant_text:
                current = read_json(path, chat)
                current["messages"].append({
                    "role": "assistant", "content": assistant_text, "created": now_iso()
                })
                current["modified"] = now_iso()
                atomic_json(path, current)
            yield "data: " + json.dumps({"done": True}) + "\n\n"
        except requests.RequestException as exc:
            yield "data: " + json.dumps({"error": f"Could not reach Ollama: {exc}"}) + "\n\n"
        finally:
            with state_lock:
                active_requests.pop(request_id, None)

    return Response(stream_with_context(generate()), mimetype="text/event-stream",
                    headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@app.get("/health")
def health():
    return jsonify({"ok": True})


if __name__ == "__main__":
    app.run(host=HOST, port=PORT, threaded=True, debug=False)
