// ── Helpers ────────────────────────────────────────────
const $ = id => document.getElementById(id);

function escapeHtml(text) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** Very lightweight markdown: code blocks, inline code, bold, italic */
function renderMarkdown(text) {
  // Fenced code blocks
  text = text.replace(/```(\w*)\n?([\s\S]*?)```/g, (_, lang, code) =>
    `<pre><code>${escapeHtml(code.trim())}</code></pre>`
  );
  // Inline code
  text = text.replace(/`([^`]+)`/g, (_, c) =>
    `<code>${escapeHtml(c)}</code>`
  );
  // Bold
  text = text.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  // Italic
  text = text.replace(/\*(.+?)\*/g, "<em>$1</em>");
  // Newlines → <br> (outside code blocks already replaced)
  text = text.replace(/\n/g, "<br>");
  return text;
}

// ── DOM refs ────────────────────────────────────────────
const chatArea          = $("chatArea");
const msgInput          = $("msgInput");
const sendBtn           = $("sendBtn");
const newChatBtn        = $("newChatBtn");
const welcome           = $("welcome");
const sessionsList      = $("sessionsList");
const menuBtn           = $("menuBtn");
const sidebar           = $("sidebar");
const sidebarOverlay    = $("sidebarOverlay");
const personaSelect     = $("personaSelect");
const personaDrawer     = $("personaDrawer");
const customPromptInput = $("customPromptInput");
const savePersonaBtn    = $("savePersonaBtn");
const closeDrawerBtn    = $("closeDrawerBtn");

// New DOM refs for Document Q&A / Theme / API Key
const themeToggleBtn     = $("themeToggleBtn");
const attachBtn          = $("attachBtn");
const chatFileInput      = $("chatFileInput");
const attachmentsPreview = $("attachmentsPreview");
const keyConfigBtn       = $("keyConfigBtn");
const apiKeyModal        = $("apiKeyModal");
const apiKeyInput        = $("apiKeyInput");
const saveApiKeyBtn      = $("saveApiKeyBtn");

// ── App State ───────────────────────────────────────────
let currentSessionId = localStorage.getItem("active_session_id") || null;
let sessions = [];
let predefinedPersonas = {};
let attachedFiles = []; // holds { path, name, size, type }
let audioCtx = null;
let welcomeCanvasAnimationId = null;

// ── Auto-resize textarea ────────────────────────────────
msgInput.addEventListener("input", () => {
  msgInput.style.height = "auto";
  msgInput.style.height = Math.min(msgInput.scrollHeight, 160) + "px";
});

// ── Keyboard shortcut ───────────────────────────────────
msgInput.addEventListener("keydown", e => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    send();
  }
});

// ── Mobile Sidebar Toggle ───────────────────────────────
function toggleSidebar() {
  sidebar.classList.toggle("open");
  sidebarOverlay.classList.toggle("open");
}

if (menuBtn) menuBtn.addEventListener("click", toggleSidebar);
if (sidebarOverlay) sidebarOverlay.addEventListener("click", toggleSidebar);

// Close sidebar on link click on mobile
function closeSidebarOnMobile() {
  if (window.innerWidth <= 768) {
    sidebar.classList.remove("open");
    sidebarOverlay.classList.remove("open");
  }
}

// ── Append a message bubble ─────────────────────────────
function appendMsg(role, html, cls = "") {
  if (welcome) welcome.style.display = "none";

  const isUser = role === "user";
  const row = document.createElement("div");
  row.className = `msg ${role} ${cls}`;

  const av = document.createElement("div");
  av.className = "avatar";
  av.textContent = isUser ? "U" : "✦";

  const bub = document.createElement("div");
  bub.className = "bubble";
  bub.innerHTML = html;

  row.appendChild(av);
  row.appendChild(bub);
  chatArea.appendChild(row);
  chatArea.scrollTop = chatArea.scrollHeight;
  return bub;
}

// ── Send message ────────────────────────────────────────
async function send() {
  const msg = msgInput.value.trim();
  if (!msg || sendBtn.disabled) return;

  playSoftClick();

  // Stop canvas animation if it's running
  if (welcomeCanvasAnimationId) {
    cancelAnimationFrame(welcomeCanvasAnimationId);
    welcomeCanvasAnimationId = null;
  }

  // Make sure we have a session. If not, create one.
  if (!currentSessionId) {
    await createSession();
  }

  // Check for API Key first
  const hfToken = localStorage.getItem("hf_token");
  if (!hfToken) {
    if (apiKeyModal) {
      apiKeyModal.style.display = "flex";
      if (apiKeyInput) apiKeyInput.focus();
    }
    return;
  }

  // Build user message HTML with inline attachments preview
  let userHtml = escapeHtml(msg).replace(/\n/g, "<br>");
  if (attachedFiles.length > 0) {
    const attachmentItemsHtml = attachedFiles.map(file => {
      return `<div class="bubble-attachment-item">📎 ${escapeHtml(file.name)} (${formatBytes(file.size)})</div>`;
    }).join('');
    userHtml += `<div class="bubble-attachments">${attachmentItemsHtml}</div>`;
  }

  // Show user bubble
  appendMsg("user", userHtml);

  // Copy active attached files and clear list
  const filesArray = attachedFiles.map(f => f.path);
  attachedFiles = [];
  renderAttachmentsPreview();

  // Reset input
  msgInput.value = "";
  msgInput.style.height = "auto";
  sendBtn.disabled = true;

  // Create AI bubble with streaming cursor
  const aiBub = appendMsg("ai", '<span class="cursor"></span>');
  let accumulated = "";

  try {
    const resp = await fetch("/chat", {
      method: "POST",
      headers: { 
        "Content-Type": "application/json",
        "X-HF-Token": hfToken
      },
      body: JSON.stringify({ 
        message: msg, 
        session_id: currentSessionId,
        selected_files: filesArray
      }),
    });

    if (resp.status === 401) {
      localStorage.removeItem("hf_token");
      if (apiKeyModal) {
        apiKeyModal.style.display = "flex";
        if (apiKeyInput) {
          apiKeyInput.value = "";
          apiKeyInput.focus();
        }
      }
      throw new Error("Hugging Face Access Token is missing or invalid. Please re-enter it.");
    }

    if (!resp.ok) throw new Error(`Server error ${resp.status}`);

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        // Process any remaining buffer on stream close
        if (buffer.trim()) {
          const lines = [buffer];
          for (const line of lines) {
            if (!line.startsWith("data:")) continue;
            const raw = line.slice(5).trim();
            if (!raw) continue;
            try {
              const data = JSON.parse(raw);
              if (data.token) accumulated += data.token;
              if (data.done) playChime();
            } catch (e) {}
          }
        }
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop(); // keep incomplete line

      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const raw = line.slice(5).trim();
        if (!raw) continue;

        const data = JSON.parse(raw);

        if (data.error) {
          aiBub.innerHTML = `⚠ ${escapeHtml(data.error)}`;
          aiBub.closest(".msg").classList.add("error");
          break;
        }

        if (data.token) {
          accumulated += data.token;
          aiBub.innerHTML = renderMarkdown(accumulated) + '<span class="cursor"></span>';
          chatArea.scrollTop = chatArea.scrollHeight;
        }

        if (data.done) {
          aiBub.innerHTML = renderMarkdown(accumulated);
          playChime();
          // Re-fetch sessions to update the title in the sidebar (since it auto-generates on first msg)
          await loadSessionsList(false);
        }
      }
    }

  } catch (err) {
    aiBub.innerHTML = `⚠ ${escapeHtml(err.message)}`;
    aiBub.closest(".msg").classList.add("error");
  } finally {
    sendBtn.disabled = false;
    msgInput.focus();
  }
}

// ── Sessions Management ──────────────────────────────────

// Fetch all sessions and update sidebar
async function loadSessionsList(selectActive = true) {
  try {
    const res = await fetch("/api/sessions");
    sessions = await res.json();
    
    renderSessionsList();

    if (selectActive) {
      if (sessions.length > 0) {
        // If saved session id is in the list, activate it, else activate first
        const exists = sessions.some(s => s.id === currentSessionId);
        if (exists) {
          await switchSession(currentSessionId);
        } else {
          await switchSession(sessions[0].id);
        }
      } else {
        // No sessions exist, create a new one
        await createSession();
      }
    }
  } catch (err) {
    console.error("Error loading sessions:", err);
  }
}

// Render sessions in the sidebar
function renderSessionsList() {
  if (!sessionsList) return;
  sessionsList.innerHTML = "";
  
  sessions.forEach(sess => {
    const isActive = sess.id === currentSessionId;
    
    const li = document.createElement("li");
    li.className = `session-item ${isActive ? "active" : ""}`;
    li.dataset.id = sess.id;
    
    const titleWrap = document.createElement("div");
    titleWrap.className = "session-title-wrap";
    
    // Bubble/Chat icon
    const icon = document.createElement("span");
    icon.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" style="margin-top: 2px;">
      <path d="M12 21C16.9706 21 21 16.9706 21 12C21 7.02944 16.9706 3 12 3C7.02944 3 3 7.02944 3 12C3 13.9021 3.59022 15.6669 4.59844 17.1207L3.5 20.5L6.87933 19.4016C8.33315 20.4098 10.0979 21 12 21Z" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>`;
    icon.style.color = "var(--muted)";
    
    const title = document.createElement("span");
    title.className = "session-title";
    title.textContent = sess.title;
    title.title = sess.title;
    
    titleWrap.appendChild(icon);
    titleWrap.appendChild(title);
    
    const actions = document.createElement("div");
    actions.className = "session-actions";
    
    // Rename button
    const renameBtn = document.createElement("button");
    renameBtn.className = "session-action-btn rename-btn";
    renameBtn.title = "Rename chat";
    renameBtn.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7M18.5 2.5a2.121 2.121 0 1 1 3 3L12 15l-4 1 1-4 9.5-9.5z" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>`;
    renameBtn.addEventListener("click", e => {
      e.stopPropagation();
      startRename(sess.id, sess.title, title);
    });
    
    // Delete button
    const deleteBtn = document.createElement("button");
    deleteBtn.className = "session-action-btn delete-btn";
    deleteBtn.title = "Delete chat";
    deleteBtn.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path d="M19 7l-.867 12.142A2 2 0 0 1 16.138 21H7.862a2 2 0 0 1-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v3M4 7h16" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>`;
    deleteBtn.addEventListener("click", async e => {
      e.stopPropagation();
      if (confirm("Are you sure you want to delete this chat session?")) {
        await deleteSession(sess.id);
      }
    });
    
    actions.appendChild(renameBtn);
    actions.appendChild(deleteBtn);
    
    li.appendChild(titleWrap);
    li.appendChild(actions);
    
    li.addEventListener("click", () => {
      if (currentSessionId !== sess.id) {
        switchSession(sess.id);
      }
      closeSidebarOnMobile();
    });
    
    sessionsList.appendChild(li);
  });
}

// Create new session via API
async function createSession() {
  try {
    const res = await fetch("/api/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" }
    });
    const newSess = await res.json();
    currentSessionId = newSess.id;
    localStorage.setItem("active_session_id", currentSessionId);
    
    await loadSessionsList(true);
  } catch (err) {
    console.error("Error creating session:", err);
  }
}

// Switch to a different session
async function switchSession(sessionId) {
  currentSessionId = sessionId;
  localStorage.setItem("active_session_id", sessionId);
  
  // Highlight active session in sidebar
  document.querySelectorAll(".session-item").forEach(item => {
    item.classList.toggle("active", item.dataset.id === sessionId);
  });
  
  // Sync the persona selector UI
  syncPersonaUI(sessionId);
  
  // Clear chat container
  chatArea.innerHTML = "";
  if (welcome) welcome.style.display = "flex";
  chatArea.appendChild(welcome);
  
  // Load messages
  try {
    const res = await fetch(`/api/sessions/${sessionId}/messages`);
    const data = await res.json();
    
    if (data.messages && data.messages.length > 0) {
      if (welcome) welcome.style.display = "none";
      data.messages.forEach(msg => {
        const html = msg.role === "user" ? escapeHtml(msg.content).replace(/\n/g, "<br>") : renderMarkdown(msg.content);
        appendMsg(msg.role, html);
      });
    }
  } catch (err) {
    console.error("Error fetching messages:", err);
  }
}

// Delete session via API
async function deleteSession(sessionId) {
  try {
    await fetch(`/api/sessions/${sessionId}`, { method: "DELETE" });
    
    if (currentSessionId === sessionId) {
      // Find another session to switch to
      const remaining = sessions.filter(s => s.id !== sessionId);
      if (remaining.length > 0) {
        currentSessionId = remaining[0].id;
        localStorage.setItem("active_session_id", currentSessionId);
      } else {
        currentSessionId = null;
        localStorage.removeItem("active_session_id");
      }
    }
    
    await loadSessionsList(true);
  } catch (err) {
    console.error("Error deleting session:", err);
  }
}

// Start rename input mode
function startRename(sessionId, currentTitle, titleEl) {
  const input = document.createElement("input");
  input.type = "text";
  input.className = "session-rename-input";
  input.value = currentTitle;
  
  titleEl.replaceWith(input);
  input.focus();
  input.select();
  
  async function save() {
    const newTitle = input.value.trim();
    if (newTitle && newTitle !== currentTitle) {
      try {
        const res = await fetch(`/api/sessions/${sessionId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: newTitle })
        });
        if (res.ok) {
          await loadSessionsList(false);
        }
      } catch (err) {
        console.error("Error renaming session:", err);
      }
    } else {
      // Revert if empty or unchanged
      input.replaceWith(titleEl);
    }
  }
  
  input.addEventListener("keydown", e => {
    if (e.key === "Enter") {
      e.preventDefault();
      save();
    } else if (e.key === "Escape") {
      input.replaceWith(titleEl);
    }
  });
  
  input.addEventListener("blur", save);
}

// ── Persona Management ────────────────────────────────────

// Load predefined personas list from backend and populate dropdown
async function loadPersonas() {
  try {
    const res = await fetch("/api/personas");
    predefinedPersonas = await res.json();
    
    if (personaSelect) {
      personaSelect.innerHTML = "";
      
      // Add predefined persona options
      Object.keys(predefinedPersonas).forEach(key => {
        const opt = document.createElement("option");
        opt.value = key;
        opt.textContent = `${predefinedPersonas[key].icon} ${predefinedPersonas[key].name}`;
        personaSelect.appendChild(opt);
      });
      
      // Add custom persona option
      const optCustom = document.createElement("option");
      optCustom.value = "custom";
      optCustom.textContent = "🔧 Custom Persona...";
      personaSelect.appendChild(optCustom);
    }
  } catch (err) {
    console.error("Error loading predefined personas:", err);
  }
}

// Sync persona dropdown and drawer states to matching session prompt
function syncPersonaUI(sessionId) {
  if (!personaSelect) return;
  const activeSess = sessions.find(s => s.id === sessionId);
  if (!activeSess) return;
  
  const prompt = activeSess.system_prompt;
  
  if (!prompt) {
    personaSelect.value = "default";
    if (personaDrawer) personaDrawer.classList.remove("open");
  } else {
    // Find matching predefined persona
    let matchedKey = null;
    Object.keys(predefinedPersonas).forEach(key => {
      if (predefinedPersonas[key].prompt === prompt) {
        matchedKey = key;
      }
    });
    
    if (matchedKey) {
      personaSelect.value = matchedKey;
      if (personaDrawer) personaDrawer.classList.remove("open");
    } else {
      personaSelect.value = "custom";
      if (customPromptInput) customPromptInput.value = prompt;
      if (personaDrawer) personaDrawer.classList.add("open");
    }
  }
}

// Save persona prompt via PATCH
async function savePersona(prompt) {
  if (!currentSessionId) return;
  try {
    const res = await fetch(`/api/sessions/${currentSessionId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ system_prompt: prompt })
    });
    
    if (res.ok) {
      // Sync local sessions state
      const activeSess = sessions.find(s => s.id === currentSessionId);
      if (activeSess) {
        activeSess.system_prompt = prompt;
      }
    }
  } catch (err) {
    console.error("Error saving session persona:", err);
  }
}

// ── Init ────────────────────────────────────────────────
if (newChatBtn) newChatBtn.addEventListener("click", createSession);
if (sendBtn) sendBtn.addEventListener("click", send);

// Persona Dropdown change handler
if (personaSelect) {
  personaSelect.addEventListener("change", async () => {
    const val = personaSelect.value;
    if (val === "custom") {
      if (personaDrawer) {
        personaDrawer.classList.add("open");
        if (customPromptInput) customPromptInput.focus();
      }
    } else {
      if (personaDrawer) personaDrawer.classList.remove("open");
      const prompt = predefinedPersonas[val].prompt;
      await savePersona(prompt);
    }
  });
}

// Custom Persona Save Button handler
if (savePersonaBtn) {
  savePersonaBtn.addEventListener("click", async () => {
    if (!customPromptInput) return;
    const prompt = customPromptInput.value.trim();
    if (!prompt) {
      alert("Prompt cannot be empty! If you want to use the default persona, select 'Helpful Assistant' from the dropdown.");
      return;
    }
    await savePersona(prompt);
    if (personaDrawer) personaDrawer.classList.remove("open");
  });
}

// Custom Persona Close Button handler
if (closeDrawerBtn) {
  closeDrawerBtn.addEventListener("click", () => {
    if (personaDrawer) personaDrawer.classList.remove("open");
    // Revert dropdown state back if prompt is empty/default
    const activeSess = sessions.find(s => s.id === currentSessionId);
    if (activeSess && !activeSess.system_prompt && personaSelect) {
      personaSelect.value = "default";
    }
  });
}

// ── Web Audio Synthesizer ───────────────────────────────
function initAudio() {
  if (!audioCtx) {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume();
  }
}

function playSoftClick() {
  try {
    initAudio();
    if (!audioCtx) return;
    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gainNode = audioCtx.createGain();
    
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(600, now);
    osc.frequency.exponentialRampToValueAtTime(150, now + 0.05);
    
    gainNode.gain.setValueAtTime(0.05, now);
    gainNode.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
    
    osc.connect(gainNode);
    gainNode.connect(audioCtx.destination);
    
    osc.start(now);
    osc.stop(now + 0.06);
  } catch (e) {
    console.error("Audio error:", e);
  }
}

function playScanArpeggio() {
  try {
    initAudio();
    if (!audioCtx) return;
    const now = audioCtx.currentTime;
    const notes = [261.63, 329.63, 392.00, 523.25]; // C4, E4, G4, C5
    notes.forEach((freq, idx) => {
      const osc = audioCtx.createOscillator();
      const gainNode = audioCtx.createGain();
      
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.08);
      
      gainNode.gain.setValueAtTime(0.0, now + idx * 0.08);
      gainNode.gain.linearRampToValueAtTime(0.08, now + idx * 0.08 + 0.02);
      gainNode.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.08 + 0.3);
      
      osc.connect(gainNode);
      gainNode.connect(audioCtx.destination);
      
      osc.start(now + idx * 0.08);
      osc.stop(now + idx * 0.08 + 0.35);
    });
  } catch (e) {
    console.error("Audio error:", e);
  }
}

function playChime() {
  try {
    initAudio();
    if (!audioCtx) return;
    const now = audioCtx.currentTime;
    const notes = [523.25, 659.25]; // C5, E5
    notes.forEach((freq, idx) => {
      const osc = audioCtx.createOscillator();
      const gainNode = audioCtx.createGain();
      
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.12);
      
      gainNode.gain.setValueAtTime(0.0, now + idx * 0.12);
      gainNode.gain.linearRampToValueAtTime(0.06, now + idx * 0.12 + 0.03);
      gainNode.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.12 + 0.4);
      
      osc.connect(gainNode);
      gainNode.connect(audioCtx.destination);
      
      osc.start(now + idx * 0.12);
      osc.stop(now + idx * 0.12 + 0.45);
    });
  } catch (e) {
    console.error("Audio error:", e);
  }
}

// ── Theme Switcher Logic ────────────────────────────────
function initTheme() {
  const savedTheme = localStorage.getItem("app_theme") || "light";
  if (savedTheme === "dark") {
    document.body.classList.add("dark-theme");
  } else {
    document.body.classList.remove("dark-theme");
  }
  
  if (themeToggleBtn) {
    themeToggleBtn.addEventListener("click", () => {
      playSoftClick();
      document.body.classList.toggle("dark-theme");
      const isDark = document.body.classList.contains("dark-theme");
      localStorage.setItem("app_theme", isDark ? "dark" : "light");
    });
  }
}

function formatBytes(bytes) {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

// ── Chat Attachments Logic ──────────────────────────────
function initChatAttachments() {
  if (attachBtn && chatFileInput) {
    attachBtn.addEventListener("click", () => {
      playSoftClick();
      chatFileInput.click();
    });
    
    chatFileInput.addEventListener("change", async () => {
      const files = chatFileInput.files;
      if (files.length === 0) return;
      
      for (let i = 0; i < files.length; i++) {
        const formData = new FormData();
        formData.append("file", files[i]);
        
        try {
          const res = await fetch("/api/upload", {
            method: "POST",
            body: formData
          });
          const data = await res.json();
          if (data.success) {
            // Check if file is already attached
            const exists = attachedFiles.some(f => f.path === data.file.path);
            if (!exists) {
              attachedFiles.push(data.file);
            }
          } else {
            alert(`Error uploading ${files[i].name}: ${data.error}`);
          }
        } catch (err) {
          console.error("Upload error:", err);
          alert(`Failed to upload ${files[i].name}`);
        }
      }
      
      chatFileInput.value = ""; // Reset file input selection
      playScanArpeggio();
      renderAttachmentsPreview();
    });
  }
}

function renderAttachmentsPreview() {
  if (!attachmentsPreview) return;
  
  if (attachedFiles.length === 0) {
    attachmentsPreview.innerHTML = "";
    attachmentsPreview.style.display = "none";
    return;
  }
  
  attachmentsPreview.innerHTML = "";
  attachmentsPreview.style.display = "flex";
  
  attachedFiles.forEach((file, index) => {
    const card = document.createElement("div");
    card.className = "attachment-card";
    
    // Choose icon by type
    let icon = "📄";
    if (file.type === "code") icon = "💻";
    else if (file.type === "image") icon = "🖼️";
    else if (file.type === "audio") icon = "🎵";
    else if (file.type === "video") icon = "🎥";
    
    card.innerHTML = `
      <span>${icon}</span>
      <span class="attachment-card-name" title="${file.name}">${file.name}</span>
      <button class="attachment-card-remove" title="Remove attachment">✕</button>
    `;
    
    const removeBtn = card.querySelector(".attachment-card-remove");
    removeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      playSoftClick();
      attachedFiles.splice(index, 1);
      renderAttachmentsPreview();
    });
    
    attachmentsPreview.appendChild(card);
  });
}

// ── Canvas Particle Field (Welcome Background) ──────────
function initWelcomeCanvas() {
  const welcomePanel = $("welcome");
  if (!welcomePanel) return;
  
  let canvas = $("welcomeCanvas");
  if (!canvas) {
    canvas = document.createElement("canvas");
    canvas.id = "welcomeCanvas";
    canvas.style.position = "absolute";
    canvas.style.top = "0";
    canvas.style.left = "0";
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.zIndex = "0";
    canvas.style.pointerEvents = "none";
    canvas.style.opacity = "0.4";
    welcomePanel.appendChild(canvas);
  }
  
  const ctx = canvas.getContext("2d");
  
  let width = (canvas.width = welcomePanel.clientWidth);
  let height = (canvas.height = welcomePanel.clientHeight);
  
  window.addEventListener("resize", () => {
    if (welcomePanel.style.display !== "none") {
      width = canvas.width = welcomePanel.clientWidth;
      height = canvas.height = welcomePanel.clientHeight;
    }
  });
  
  const particles = [];
  const particleCount = 40;
  
  class Particle {
    constructor() {
      this.reset();
    }
    
    reset() {
      this.x = Math.random() * width;
      this.y = Math.random() * height;
      this.vx = (Math.random() - 0.5) * 0.4;
      this.vy = (Math.random() - 0.5) * 0.4;
      this.size = Math.random() * 2 + 1;
      this.color = document.body.classList.contains("dark-theme")
        ? "rgba(155, 89, 182, " + (Math.random() * 0.3 + 0.1) + ")" // Purple for dark theme
        : "rgba(192, 57, 43, " + (Math.random() * 0.2 + 0.05) + ")"; // Accent for light theme
    }
    
    update() {
      this.x += this.vx;
      this.y += this.vy;
      
      // Wrap around screen
      if (this.x < 0 || this.x > width || this.y < 0 || this.y > height) {
        this.reset();
      }
    }
    
    draw() {
      // Respect Gemini Watermark Cover - bypass (1110, 645) watermark zone
      if (Math.abs(this.x - 1110) < 15 && Math.abs(this.y - 645) < 15) {
        return;
      }
      
      ctx.beginPath();
      ctx.arc(this.x, this.y, this.size, 0, Math.PI * 2);
      ctx.fillStyle = this.color;
      ctx.fill();
    }
  }
  
  for (let i = 0; i < particleCount; i++) {
    particles.push(new Particle());
  }
  
  function animate() {
    if (welcomePanel.style.display === "none") {
      welcomeCanvasAnimationId = null;
      return;
    }
    
    ctx.clearRect(0, 0, width, height);
    
    particles.forEach(p => {
      p.update();
      p.draw();
    });
    
    // Connect particles with faint lines
    ctx.strokeStyle = document.body.classList.contains("dark-theme")
      ? "rgba(155, 89, 182, 0.04)"
      : "rgba(192, 57, 43, 0.02)";
    ctx.lineWidth = 1;
    for (let i = 0; i < particles.length; i++) {
      for (let j = i + 1; j < particles.length; j++) {
        const dx = particles[i].x - particles[j].x;
        const dy = particles[i].y - particles[j].y;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist < 100) {
          ctx.beginPath();
          ctx.moveTo(particles[i].x, particles[i].y);
          ctx.lineTo(particles[j].x, particles[j].y);
          ctx.stroke();
        }
      }
    }
    
    welcomeCanvasAnimationId = requestAnimationFrame(animate);
  }
  
  animate();
}

// ── API Key Configuration Logic ─────────────────────────
function initApiKeyConfig() {
  const savedToken = localStorage.getItem("hf_token");
  
  // Show modal on startup if key is missing
  if (!savedToken) {
    if (apiKeyModal) apiKeyModal.style.display = "flex";
  }
  
  if (saveApiKeyBtn && apiKeyInput) {
    saveApiKeyBtn.addEventListener("click", () => {
      playSoftClick();
      const val = apiKeyInput.value.trim();
      if (!val) {
        alert("Please enter a valid Hugging Face Access Token!");
        return;
      }
      localStorage.setItem("hf_token", val);
      if (apiKeyModal) apiKeyModal.style.display = "none";
      // Clear input field for security
      apiKeyInput.value = "";
    });
    
    // Support enter key on input
    apiKeyInput.addEventListener("keydown", e => {
      if (e.key === "Enter") {
        saveApiKeyBtn.click();
      }
    });
  }
  
  if (keyConfigBtn) {
    keyConfigBtn.addEventListener("click", () => {
      playSoftClick();
      if (apiKeyInput) {
        apiKeyInput.value = localStorage.getItem("hf_token") || "";
      }
      if (apiKeyModal) {
        apiKeyModal.style.display = "flex";
        if (apiKeyInput) apiKeyInput.focus();
      }
    });
  }
}

// Run initial load sequence asynchronously
(async () => {
  initTheme();
  initChatAttachments();
  initApiKeyConfig();
  await loadPersonas();
  await loadSessionsList(true);
  initWelcomeCanvas();
})();
