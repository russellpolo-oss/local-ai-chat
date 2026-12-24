const $ = (id) => document.getElementById(id);
const state = {
  models: [], prompts: [], chats: [], chat: null, busy: false,
  controller: null, maxContext: null, selectedPrompt: null, toastTimer: null
};

function toast(message) {
  $("toast").textContent = message;
  $("toast").classList.remove("hidden");
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => $("toast").classList.add("hidden"), 3500);
}
async function api(url, options = {}) {
  const response = await fetch(url, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}
function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, c => ({
    "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"
  })[c]);
}
function setConnection(ok, detail = "") {
  $("connectionStatus").textContent = ok ? "Ollama connected" : "Ollama unavailable";
  $("connectionStatus").className = "status " + (ok ? "online" : "offline");
  if (!ok) {
    $("ollamaError").textContent = "Cannot connect to Ollama. " + detail +
      " Check that Ollama is running and that OLLAMA_URL in config.env is correct.";
    $("ollamaError").classList.remove("hidden");
  } else $("ollamaError").classList.add("hidden");
}
function selectedPrompt() {
  return state.prompts.find(p => p.id === $("promptSelect").value) || state.prompts[0];
}
function renderPrompts() {
  const select = $("promptSelect");
  const previous = select.value;
  select.innerHTML = state.prompts.map(p =>
    `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`).join("");
  if (state.prompts.some(p => p.id === previous)) select.value = previous;
  updatePromptPreview();
}
function updatePromptPreview() {
  const p = selectedPrompt();
  state.selectedPrompt = p;
  $("promptPreviewName").textContent = p?.name || "No system message";
  $("promptPreview").textContent = p?.content || "";
}
function renderChats() {
  $("chatCount").textContent = `${state.chats.length} saved`;
  $("noChats").classList.toggle("hidden", state.chats.length > 0);
  $("chatList").innerHTML = state.chats.map(c => `
    <div class="chat-card">
      <div class="chat-card-main" data-open-chat="${escapeHtml(c.id)}">
        <div class="chat-card-title">${escapeHtml(c.title || c.id.replaceAll("_", " "))}</div>
        <div class="chat-card-meta">${escapeHtml(c.model)} · ${escapeHtml(c.system_name)} · ${escapeHtml(c.modified || c.created)}</div>
        <div class="chat-card-preview">${escapeHtml(c.preview || "No messages yet")}</div>
      </div>
      <div class="button-row">
        <button class="button button-secondary" data-open-chat="${escapeHtml(c.id)}">Continue</button>
        <button class="button button-ghost" data-delete-chat="${escapeHtml(c.id)}" title="Delete conversation">Delete</button>
      </div>
    </div>`).join("");
}
async function refreshBootstrap() {
  const data = await api("/api/bootstrap");
  state.models = data.models || [];
  state.prompts = data.prompts || [];
  state.chats = data.chats || [];
  setConnection(data.ollama_ok, data.ollama_error || "");
  $("modelSelect").innerHTML = state.models.map(m =>
    `<option value="${escapeHtml(m.name)}">${escapeHtml(m.name)}</option>`).join("");
  $("chatModelSelect").innerHTML = $("modelSelect").innerHTML;
  if (!state.models.length) $("modelSelect").innerHTML = '<option value="">No models found</option>';
  renderPrompts();
  renderChats();
  await refreshActivity();
  await updateContextChoices($("modelSelect").value, $("contextSelect"));
}
async function refreshActivity() {
  try {
    await api("/api/heartbeat", { method: "POST", body: "{}" });
    const data = await api("/api/activity");
    $("activeWarning").classList.toggle("hidden", !data.active_elsewhere);
    const psOutput = data.ollama_ps_running
      ? (data.ollama_ps || "no active ollama sessions")
      : "no active ollama sessions";
    $("setupOllamaSessions").textContent = psOutput;
    $("chatOllamaSessions").textContent = psOutput;
  } catch (_) {}
}
async function updateContextChoices(model, select, preferred) {
  if (!model) return;
  const previous = preferred || select.value;
  try {
    const data = await api(`/api/model-context?model=${encodeURIComponent(model)}`);
    state.maxContext = data.max_context || null;
    for (const option of select.options) {
      if (option.value === "max") {
        option.disabled = !state.maxContext;
        option.textContent = state.maxContext
          ? `Model maximum (${formatContext(state.maxContext)})`
          : "Model maximum (not reported by model)";
      } else {
        const size = Number(option.value.replace("K", "")) * 1024;
        option.disabled = !!state.maxContext && size > state.maxContext;
      }
    }
    if (previous && [...select.options].some(o => o.value === previous && !o.disabled)) {
      select.value = previous;
    } else {
      const first = [...select.options].find(o => !o.disabled);
      if (first) select.value = first.value;
    }
  } catch (_) {
    state.maxContext = null;
  }
}
function formatContext(n) {
  return n >= 1024 ? `${Math.round(n / 1024)}K` : String(n);
}
function showPromptEditor(prompt = null) {
  $("promptDialogTitle").textContent = prompt ? "Edit system message" : "New system message";
  $("promptId").value = prompt?.id || "";
  $("promptName").value = prompt?.name || "";
  $("promptContent").value = prompt?.content || "";
  $("deletePromptBtn").classList.toggle("hidden", !prompt || prompt.id === "default");
  $("promptDialog").showModal();
}
async function savePrompt() {
  try {
    const saved = await api("/api/prompts", {
      method: "POST",
      body: JSON.stringify({ id: $("promptId").value || undefined,
        name: $("promptName").value, content: $("promptContent").value })
    });
    await refreshBootstrap();
    $("promptSelect").value = saved.id;
    updatePromptPreview();
    $("promptDialog").close();
    if (state.chat) {
      state.chat.system_message = { id: saved.id, name: saved.name, content: saved.content };
      await api(`/api/chats/${encodeURIComponent(state.chat.id)}`, {
        method: "PATCH", body: JSON.stringify({ system_message: state.chat.system_message })
      });
      updateChatHeader();
    }
    toast("System message saved.");
  } catch (err) { toast(err.message); }
}
async function deletePrompt() {
  const id = $("promptId").value;
  if (!id || !confirm("Delete this system message? Existing conversations keep their saved copy.")) return;
  try {
    await api(`/api/prompts/${encodeURIComponent(id)}`, { method: "DELETE" });
    await refreshBootstrap();
    $("promptDialog").close();
    toast("System message deleted.");
  } catch (err) { toast(err.message); }
}
async function startChat() {
  try {
    const prompt = selectedPrompt();
    const chat = await api("/api/chats", {
      method: "POST",
      body: JSON.stringify({ model: $("modelSelect").value, system_message: prompt,
        context: $("contextSelect").value })
    });
    state.chat = chat;
    renderChat();
  } catch (err) { toast(err.message); }
}
async function openChat(id) {
  try {
    state.chat = await api(`/api/chats/${encodeURIComponent(id)}`);
    renderChat();
  } catch (err) { toast(err.message); }
}
function renderChat() {
  $("setupView").classList.add("hidden");
  $("chatView").classList.remove("hidden");
  updateChatHeader();
  const list = $("messageList");
  list.innerHTML = "";
  for (const msg of state.chat.messages || []) appendMessage(msg.role, msg.content);
  list.scrollTop = list.scrollHeight;
  $("messageInput").focus();
}
function updateChatHeader() {
  $("currentModel").textContent = state.chat.model;
  $("chatPromptEdit").textContent = state.chat.system_message?.name || "Edit system message";
  $("currentContext").textContent = state.chat.context === "max" ? "Model maximum" : state.chat.context;
}
function appendMessage(role, content) {
  const row = document.createElement("div");
  row.className = `message ${role === "user" ? "user" : "assistant"}`;
  const avatar = document.createElement("div");
  avatar.className = "avatar";
  avatar.textContent = role === "user" ? "YOU" : "AI";
  const bubble = document.createElement("div");
  bubble.className = "bubble";
  bubble.textContent = content || "";
  row.append(avatar, bubble);
  $("messageList").append(row);
  $("messageList").scrollTop = $("messageList").scrollHeight;
  return bubble;
}
async function sendMessage() {
  if (!state.chat || state.busy) return;
  const input = $("messageInput");
  const text = input.value.trim();
  if (!text) return;
  input.value = "";
  appendMessage("user", text);
  const assistantBubble = appendMessage("assistant", "");
  state.busy = true;
  $("sendBtn").disabled = true;
  $("stopBtn").classList.remove("hidden");
  $("typingIndicator").classList.remove("hidden");
  state.controller = new AbortController();
  try {
    const response = await fetch(`/api/chats/${encodeURIComponent(state.chat.id)}/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: text }),
      signal: state.controller.signal
    });
    if (!response.ok) {
      const err = await response.json().catch(() => ({}));
      throw new Error(err.error || `Request failed (${response.status})`);
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split("\n\n");
      buffer = events.pop();
      for (const event of events) {
        const line = event.split("\n").find(l => l.startsWith("data: "));
        if (!line) continue;
        const data = JSON.parse(line.slice(6));
        if (data.token) {
          assistantBubble.textContent += data.token;
          $("messageList").scrollTop = $("messageList").scrollHeight;
        }
        if (data.error) toast(data.error);
      }
    }
    await reloadChatList();
  } catch (err) {
    if (err.name !== "AbortError") toast(err.message);
  } finally {
    state.busy = false;
    state.controller = null;
    $("sendBtn").disabled = false;
    $("stopBtn").classList.add("hidden");
    $("typingIndicator").classList.add("hidden");
    refreshActivity();
  }
}
async function reloadChatList() {
  try {
    state.chats = (await api("/api/bootstrap")).chats || [];
    renderChats();
  } catch (_) {}
}
async function applySettings() {
  const model = $("chatModelSelect").value;
  const context = $("chatContextSelect").value;
  try {
    state.chat = await api(`/api/chats/${encodeURIComponent(state.chat.id)}`, {
      method: "PATCH", body: JSON.stringify({ model, context })
    });
    updateChatHeader();
    $("settingsDialog").close();
    toast("Conversation settings updated.");
  } catch (err) { toast(err.message); }
}
function showSettings() {
  $("chatModelSelect").value = state.chat.model;
  $("chatContextSelect").value = state.chat.context || "128K";
  $("settingsDialog").showModal();
  updateContextChoices(state.chat.model, $("chatContextSelect"), state.chat.context || "128K");
}
function backToList() {
  if (state.busy && !confirm("A response is currently being generated. Leave this conversation?")) return;
  $("chatView").classList.add("hidden");
  $("setupView").classList.remove("hidden");
  state.chat = null;
  refreshBootstrap().catch(err => toast(err.message));
}

$("promptSelect").addEventListener("change", updatePromptPreview);
$("modelSelect").addEventListener("change", () => updateContextChoices($("modelSelect").value, $("contextSelect")));
$("chatModelSelect").addEventListener("change", () => updateContextChoices($("chatModelSelect").value, $("chatContextSelect")));
$("editPromptBtn").addEventListener("click", () => showPromptEditor(selectedPrompt()));
$("newPromptBtn").addEventListener("click", () => showPromptEditor());
$("savePromptBtn").addEventListener("click", savePrompt);
$("deletePromptBtn").addEventListener("click", deletePrompt);
$("startChatBtn").addEventListener("click", startChat);
$("chatPromptEdit").addEventListener("click", () => {
  const current = state.chat.system_message;
  showPromptEditor({ ...current });
});
$("sendBtn").addEventListener("click", sendMessage);
$("stopBtn").addEventListener("click", () => state.controller?.abort());
$("messageInput").addEventListener("keydown", e => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendMessage(); }
});
$("newChatBtn").addEventListener("click", backToList);
$("backBtn").addEventListener("click", backToList);
$("changeModelBtn").addEventListener("click", showSettings);
$("saveSettingsBtn").addEventListener("click", applySettings);
$("chatList").addEventListener("click", e => {
  const open = e.target.closest("[data-open-chat]");
  const del = e.target.closest("[data-delete-chat]");
  if (del) {
    const id = del.dataset.deleteChat;
    if (confirm("Permanently delete this conversation?")) {
      api(`/api/chats/${encodeURIComponent(id)}`, { method: "DELETE" })
        .then(reloadChatList).then(() => toast("Conversation deleted."))
        .catch(err => toast(err.message));
    }
  } else if (open) openChat(open.dataset.openChat);
});

setInterval(refreshActivity, 60000);
refreshBootstrap().catch(err => {
  setConnection(false, err.message);
  toast(err.message);
});
