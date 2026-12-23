# Local AI Chat

A small LAN-accessible Flask interface for an existing local Ollama server. Ollama remains private to the host; only this web application listens on the LAN.

## Features

- Discover installed Ollama models dynamically.
- Create, edit, select, and delete system messages.
- Start and resume conversations stored as individual JSON files.
- Stream assistant responses into the browser.
- Change the active system message during a conversation; the new prompt is used for future requests.
- Choose 64K, 128K, 256K, or the model's advertised maximum context length.
- Leave other Ollama generation parameters at model defaults.
- Advisory warning when another browser session currently has a generation request running.
- No user accounts or authentication.

## Requirements

- Linux (tested design target: OpenMandriva).
- Python 3.9 or newer.
- Ollama already installed and running.
- Network access from client devices to the host's chosen web port.

## Quick start

```bash
cd local-ai-chat
cp config.env.example config.env
```

Edit `config.env` if your Ollama API is not at `http://127.0.0.1:11435`. The default in this package is port **11435**, matching the target setup; change it to `11434` if that is your actual Ollama port.

Then run:

```bash
chmod +x run.sh install.sh uninstall.sh
./run.sh
```

Open `http://<server-LAN-IP>:8080` from a browser on the local network.

The first run creates a Python virtual environment and installs Flask and Requests.

## Install as a systemd service

From the project directory:

```bash
sudo ./install.sh
```

The installer creates `/etc/systemd/system/local-ai-chat.service`, installs dependencies in `.venv`, and enables the service at boot.

Useful commands:

```bash
sudo systemctl status local-ai-chat
sudo journalctl -u local-ai-chat -f
sudo systemctl restart local-ai-chat
```

To remove only the service (preserving project data):

```bash
sudo ./uninstall.sh
```

## Configuration

Edit `config.env`:

```bash
OLLAMA_URL=http://127.0.0.1:11435
HOST=0.0.0.0
PORT=8080
```

Do not change Ollama's bind address to `0.0.0.0` for this application. The browser talks to Flask; Flask talks to Ollama over loopback.

## Data layout

- `data/prompts/*.json` — reusable system messages.
- `data/conversations/*.json` — individual conversation histories.
- `config.env` — local server configuration.

Back up the `data` directory to preserve prompts and conversations.

## Context length behavior

The application queries Ollama `/api/show` and looks for the model metadata field ending in `.context_length`. Choices larger than the reported model context are disabled. “Model maximum” is enabled only when Ollama reports a context length. If that metadata is unavailable, choose one of the fixed options or check the model metadata.

The chosen context is sent as `options.num_ctx` on each chat request. Ollama may still be constrained by available system RAM/VRAM; selecting a large context does not guarantee that it will fit comfortably in memory.

## Active-session warning

The warning is advisory, not a lock. The server tracks active generation requests and excludes the current browser session from the count. Other browsers poll the status every 60 seconds. The warning does not prevent submission.

If a browser is forcibly closed while a generation is still running, the request normally ends when the connection is closed; the server also removes abandoned request records after one hour.

## Security notes

There is deliberately no authentication. Anyone who can reach the web port can submit prompts and read, edit, or delete saved conversations. Use only on a trusted LAN and restrict port 8080 with your host firewall if needed. Do not port-forward this service to the internet.

The app does not expose the Ollama API to LAN clients. Confirm Ollama is still listening only on loopback.

## Current limitations / sensible next improvements

- Markdown rendering and syntax-highlighted code blocks are not included in this initial version; assistant output is displayed as plain text.
- This is a single-host JSON-file application. It is intended for a small trusted LAN, not a public multi-user deployment.
- Context metadata differs among models and Ollama versions. If a model does not expose `context_length` through `/api/show`, the “Model maximum” choice is unavailable.
- The app records a conversation's messages and current configuration, but does not implement multi-tab coordination within the same browser profile.
