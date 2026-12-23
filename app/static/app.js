(() => {
  "use strict";

  const API = Object.freeze({
    metrics: "/api/v1/metrics",
    calls: "/api/v1/calls",
    simulate: "/api/v1/simulate",
  });

  const POLL_INTERVAL_MS = 20_000;
  const REQUEST_TIMEOUT_MS = 12_000;
  const MAX_CALL_ROWS = 8;
  const MAX_HANDOFF_ROWS = 4;
  const dashboardApiKey = new URLSearchParams(window.location.search).get("key")?.trim() || "local-demo-key";
  const SpeechRecognitionAPI = window.SpeechRecognition || window.webkitSpeechRecognition;

  const elements = {
    totalCalls: document.getElementById("totalCalls"),
    activeCalls: document.getElementById("activeCalls"),
    containmentRate: document.getElementById("containmentRate"),
    containmentBar: document.getElementById("containmentBar"),
    averageTurns: document.getElementById("averageTurns"),
    handoffCount: document.getElementById("handoffCount"),
    appointmentCount: document.getElementById("appointmentCount"),
    handoffTrend: document.getElementById("handoffTrend"),
    callsTableBody: document.getElementById("callsTableBody"),
    callsEmpty: document.getElementById("callsEmpty"),
    handoffList: document.getElementById("handoffList"),
    handoffBadge: document.getElementById("handoffBadge"),
    connectionStatus: document.getElementById("connectionStatus"),
    refreshButton: document.getElementById("refreshButton"),
    lastSynced: document.getElementById("lastSynced"),
    form: document.getElementById("simulatorForm"),
    agentSignal: document.getElementById("agentSignal"),
    voiceButtonLabel: document.getElementById("voiceButtonLabel"),
    typeInstead: document.getElementById("typeInstead"),
    resultStatus: document.getElementById("resultStatus"),
    resultTitle: document.getElementById("resultTitle"),
    resultSummary: document.getElementById("resultSummary"),
    resultDetails: document.getElementById("resultDetails"),
    copyReference: document.getElementById("copyReference"),
    turnSuggestions: document.getElementById("turnSuggestions"),
    messageInput: document.getElementById("messageInput"),
    sendButton: document.getElementById("sendButton"),
    voiceButton: document.getElementById("voiceButton"),
    composerMic: document.getElementById("composerMic"),
    conversationOptions: document.getElementById("conversationOptions"),
    copyConversation: document.getElementById("copyConversation"),
    voiceOutputToggle: document.getElementById("voiceOutputToggle"),
    voiceOutputLabel: document.getElementById("voiceOutputLabel"),
    voiceStatus: document.getElementById("voiceStatus"),
    transcript: document.getElementById("transcript"),
    turnMetadata: document.getElementById("turnMetadata"),
    resetConversation: document.getElementById("resetConversation"),
    toast: document.getElementById("toast"),
  };

  const state = {
    calls: [],
    sessionId: "",
    intent: "",
    pendingMessage: "",
    handoffContext: [],
    isRefreshing: false,
    isSending: false,
    isListening: false,
    isSpeaking: false,
    voiceRepliesEnabled: true,
    recognition: null,
    utterance: null,
    pendingVoiceTranscript: "",
    cancelRecognition: false,
    recognitionError: false,
    toastTimer: null,
  };

  const numberFormatter = new Intl.NumberFormat("en-PK", { maximumFractionDigits: 1 });
  const timeFormatter = new Intl.DateTimeFormat("en-PK", {
    hour: "2-digit",
    minute: "2-digit",
  });

  function asText(value, fallback = "—") {
    if (value === null || value === undefined || value === "") return fallback;
    return String(value);
  }

  function asFiniteNumber(value, fallback = 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  }

  function formatNumber(value) {
    return numberFormatter.format(asFiniteNumber(value));
  }

  function normalizePercentage(value) {
    let percentage = asFiniteNumber(value);
    if (percentage > 0 && percentage <= 1) percentage *= 100;
    return Math.min(100, Math.max(0, percentage));
  }

  function formatPercentage(value) {
    const percentage = normalizePercentage(value);
    const digits = Number.isInteger(percentage) ? 0 : 1;
    return `${percentage.toFixed(digits)}%`;
  }

  function parseDate(value) {
    if (!value) return null;
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  function formatRelativeDate(value) {
    const parsed = parseDate(value);
    if (!parsed) return "—";
    const difference = Date.now() - parsed.getTime();
    if (difference >= 0 && difference < 60_000) return "Just now";
    if (difference >= 0 && difference < 3_600_000) {
      return `${Math.max(1, Math.floor(difference / 60_000))}m ago`;
    }
    if (difference >= 0 && difference < 86_400_000) {
      return `${Math.floor(difference / 3_600_000)}h ago`;
    }
    return `${parsed.toLocaleDateString("en-PK", { day: "numeric", month: "short" })} · ${timeFormatter.format(parsed)}`;
  }

  function readableLabel(value, fallback = "General enquiry") {
    const text = asText(value, fallback).replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
    return text || fallback;
  }

  function maskCaller(value) {
    const caller = asText(value, "Anonymous caller").trim();
    if (!caller || caller === "Anonymous caller") return "Anonymous caller";
    const digits = caller.replace(/\D/g, "");
    if (digits.length < 7) return caller;
    const prefix = caller.startsWith("+") ? "+" : "";
    return `${prefix}${digits.slice(0, Math.min(3, digits.length - 4))} ••• ${digits.slice(-4)}`;
  }

  function setText(element, value) {
    if (element) element.textContent = asText(value);
  }

  function clearElement(element) {
    while (element.firstChild) element.removeChild(element.firstChild);
  }

  function makeElement(tagName, className, textValue) {
    const element = document.createElement(tagName);
    if (className) element.className = className;
    if (textValue !== undefined) element.textContent = asText(textValue, "");
    return element;
  }

  async function fetchJson(url, options = {}) {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        ...options,
        headers: {
          Accept: "application/json",
          "X-API-Key": dashboardApiKey,
          ...(options.body ? { "Content-Type": "application/json" } : {}),
          ...(options.headers || {}),
        },
        signal: controller.signal,
      });

      let payload = null;
      const contentType = response.headers.get("content-type") || "";
      if (contentType.includes("application/json")) {
        payload = await response.json();
      } else {
        const text = await response.text();
        payload = text ? { detail: text } : {};
      }

      if (!response.ok) {
        const message = payload?.detail || payload?.message || payload?.error || `Request failed (${response.status})`;
        throw new Error(asText(message, "Request failed"));
      }
      return payload || {};
    } catch (error) {
      if (error?.name === "AbortError") throw new Error("The server took too long to respond.");
      throw error;
    } finally {
      window.clearTimeout(timeout);
    }
  }

  function setConnection(status, label) {
    elements.connectionStatus.classList.remove("connecting", "offline");
    if (status !== "online") elements.connectionStatus.classList.add(status);
    const labelElement = elements.connectionStatus.querySelector("span");
    setText(labelElement, label);
  }

  function renderMetrics(payload = {}) {
    const metrics = payload?.data && typeof payload.data === "object" ? payload.data : payload;
    const totalCalls = metrics.total_calls ?? metrics.calls ?? state.calls.length;
    const activeCalls = metrics.active_calls ?? metrics.active ?? 0;
    const handoffs = metrics.handoffs ?? metrics.human_handoffs ?? 0;
    const appointments = metrics.appointments ?? metrics.appointments_booked ?? 0;
    const averageTurns = metrics.average_turns ?? metrics.avg_turns ?? 0;
    const containment = normalizePercentage(metrics.containment_rate ?? metrics.automation_rate ?? 0);

    setText(elements.totalCalls, formatNumber(totalCalls));
    setText(elements.activeCalls, formatNumber(activeCalls));
    setText(elements.containmentRate, formatPercentage(containment));
    elements.containmentBar.style.width = `${containment}%`;
    setText(elements.averageTurns, formatNumber(averageTurns));
    setText(elements.handoffCount, formatNumber(handoffs));
    setText(elements.appointmentCount, formatNumber(appointments));
    setText(elements.handoffTrend, asFiniteNumber(handoffs) > 0 ? "Needs review" : "All clear");

    [
      elements.totalCalls,
      elements.containmentRate,
      elements.averageTurns,
      elements.handoffCount,
    ].forEach((element) => element.classList.remove("skeleton-text"));
  }

  function normalizeCalls(payload) {
    if (Array.isArray(payload)) return payload;
    if (Array.isArray(payload?.items)) return payload.items;
    if (Array.isArray(payload?.calls)) return payload.calls;
    if (Array.isArray(payload?.data?.items)) return payload.data.items;
    if (Array.isArray(payload?.data?.calls)) return payload.data.calls;
    return [];
  }

  function outcomeClass(call) {
    const value = `${call?.outcome || ""} ${call?.status || ""}`.toLowerCase();
    if (/handoff|escalat|transfer|queued/.test(value) || call?.handoff_reason) return "handoff";
    if (/fail|error|abandon|missed/.test(value)) return "failed";
    if (/complet|resolved|booked|success|contained/.test(value)) return "success";
    return "";
  }

  function callRequiresHandoff(call) {
    if (!call || typeof call !== "object") return false;
    if (call.handoff === true || call.handoff_required === true || call.handoff_reason) return true;
    const stateText = `${call.status || ""} ${call.outcome || ""}`.toLowerCase();
    return /handoff|escalat|transfer|queued|human/.test(stateText);
  }

  function createCallsRow(call) {
    const row = document.createElement("tr");

    const callerCell = document.createElement("td");
    const callerWrap = makeElement("div", "caller-cell");
    callerWrap.appendChild(makeElement("strong", "", maskCaller(call.caller || call.from)));
    callerWrap.appendChild(makeElement("span", "", call.call_sid || call.session_id || "web-session"));
    callerCell.appendChild(callerWrap);

    const intentCell = document.createElement("td");
    intentCell.appendChild(makeElement("span", "intent-pill", readableLabel(call.intent)));

    const outcomeCell = document.createElement("td");
    const outcome = readableLabel(call.outcome || call.status, "In progress");
    const outcomePill = makeElement("span", `outcome-pill ${outcomeClass(call)}`.trim());
    outcomePill.appendChild(makeElement("i"));
    outcomePill.appendChild(document.createTextNode(outcome));
    outcomeCell.appendChild(outcomePill);

    const turnsCell = makeElement("td", "", formatNumber(call.turn_count ?? call.turns ?? 0));
    const startedCell = makeElement("td", "", formatRelativeDate(call.started_at || call.created_at));
    if (call.summary) startedCell.title = asText(call.summary, "");

    row.append(callerCell, intentCell, outcomeCell, turnsCell, startedCell);
    return row;
  }

  function renderCalls(payload) {
    const calls = normalizeCalls(payload)
      .slice()
      .sort((a, b) => {
        const aDate = parseDate(a.started_at || a.created_at)?.getTime() || 0;
        const bDate = parseDate(b.started_at || b.created_at)?.getTime() || 0;
        return bDate - aDate;
      });
    state.calls = calls;
    clearElement(elements.callsTableBody);

    const table = elements.callsTableBody.closest("table");
    if (!calls.length) {
      table.classList.add("hidden");
      elements.callsEmpty.classList.remove("hidden");
      renderHandoffs([]);
      return;
    }

    table.classList.remove("hidden");
    elements.callsEmpty.classList.add("hidden");
    const fragment = document.createDocumentFragment();
    calls.slice(0, MAX_CALL_ROWS).forEach((call) => fragment.appendChild(createCallsRow(call)));
    elements.callsTableBody.appendChild(fragment);
    renderHandoffs(calls);
  }

  function handoffReason(call) {
    return readableLabel(call.handoff_reason || call.summary || call.intent, "Human assistance requested");
  }

  function callerInitials(value) {
    const caller = asText(value, "AI").replace(/\D/g, "");
    return caller.length >= 2 ? caller.slice(-2) : "AI";
  }

  function renderHandoffs(calls) {
    const handoffs = calls.filter(callRequiresHandoff).slice(0, MAX_HANDOFF_ROWS);
    clearElement(elements.handoffList);
    setText(elements.handoffBadge, handoffs.length);

    if (!handoffs.length) {
      const clearCard = makeElement("div", "handoff-clear");
      const content = document.createElement("div");
      const icon = makeElement("span");
      icon.setAttribute("aria-hidden", "true");
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 24 24");
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", "M9.5 16.2 5.3 12l-1.4 1.4 5.6 5.6L21 7.5l-1.4-1.4-10.1 10.1Z");
      svg.appendChild(path);
      icon.appendChild(svg);
      content.appendChild(icon);
      content.appendChild(makeElement("strong", "", "Queue is clear"));
      content.appendChild(makeElement("p", "", "No callers are waiting for a human agent."));
      clearCard.appendChild(content);
      elements.handoffList.appendChild(clearCard);
      return;
    }

    const fragment = document.createDocumentFragment();
    handoffs.forEach((call) => {
      const item = makeElement("div", "handoff-item");
      item.appendChild(makeElement("span", "handoff-avatar", callerInitials(call.caller)));

      const copy = makeElement("div", "handoff-copy");
      copy.appendChild(makeElement("strong", "", maskCaller(call.caller)));
      const reason = makeElement("span", "", handoffReason(call));
      reason.title = handoffReason(call);
      copy.appendChild(reason);
      item.appendChild(copy);

      item.appendChild(makeElement("span", "handoff-status", readableLabel(call.status, "Queued")));
      fragment.appendChild(item);
    });
    elements.handoffList.appendChild(fragment);
  }

  function showToast(message, type = "info") {
    window.clearTimeout(state.toastTimer);
    setText(elements.toast, message);
    elements.toast.classList.toggle("error", type === "error");
    elements.toast.classList.add("visible");
    state.toastTimer = window.setTimeout(() => elements.toast.classList.remove("visible"), 3600);
  }

  async function refreshDashboard({ quiet = false } = {}) {
    if (state.isRefreshing) return;
    state.isRefreshing = true;
    elements.refreshButton.classList.add("loading");
    setConnection("connecting", "Syncing");

    const [metricsResult, callsResult] = await Promise.allSettled([
      fetchJson(API.metrics),
      fetchJson(API.calls),
    ]);

    if (callsResult.status === "fulfilled") renderCalls(callsResult.value);
    if (metricsResult.status === "fulfilled") renderMetrics(metricsResult.value);

    const successful = [metricsResult, callsResult].filter((result) => result.status === "fulfilled").length;
    if (successful === 2) {
      setConnection("online", "API connected");
      setText(elements.lastSynced, timeFormatter.format(new Date()));
      if (!quiet) showToast("Dashboard is up to date.");
    } else if (successful === 1) {
      setConnection("connecting", "Partial data");
      setText(elements.lastSynced, timeFormatter.format(new Date()));
      if (!quiet) showToast("Some dashboard data could not be loaded.", "error");
    } else {
      setConnection("offline", "API unavailable");
      if (!quiet) showToast("Could not connect to the CallFlow API.", "error");
    }

    state.isRefreshing = false;
    elements.refreshButton.classList.remove("loading");
  }

  function currentTimeLabel() {
    return timeFormatter.format(new Date());
  }

  function appendMessage(role, message, { error = false } = {}) {
    const wrapper = makeElement("div", `message ${role === "user" ? "user-message" : "agent-message"}${error ? " error-message" : ""}`);
    wrapper.appendChild(makeElement("span", "message-author", role === "user" ? "You · Caller" : "Max"));
    wrapper.appendChild(makeElement("div", "message-bubble", message));
    wrapper.appendChild(makeElement("time", "", currentTimeLabel()));
    elements.transcript.appendChild(wrapper);
    elements.transcript.scrollTop = elements.transcript.scrollHeight;
    return wrapper;
  }

  function appendTypingIndicator() {
    const wrapper = makeElement("div", "message agent-message typing-message");
    wrapper.appendChild(makeElement("span", "message-author", "Max is thinking"));
    const bubble = makeElement("div", "message-bubble typing-bubble");
    bubble.setAttribute("aria-label", "Agent is preparing a response");
    bubble.append(makeElement("i"), makeElement("i"), makeElement("i"));
    wrapper.appendChild(bubble);
    elements.transcript.appendChild(wrapper);
    elements.transcript.scrollTop = elements.transcript.scrollHeight;
    return wrapper;
  }

  function renderSessionResult({ state: resultState, status, title, summary, details = [], reference = "" }) {
    elements.turnMetadata.dataset.result = resultState;
    setText(elements.resultStatus, status);
    elements.resultStatus.hidden = !status;
    setText(elements.resultTitle, title);
    setText(elements.resultSummary, summary);
    const rows = details.filter(([, value]) => value !== undefined && value !== null && value !== "");
    elements.resultDetails.replaceChildren(...rows.map(([label, value]) => {
      const row = document.createElement("div");
      row.append(makeElement("dt", "", label), makeElement("dd", "", value));
      return row;
    }));
    elements.resultDetails.hidden = rows.length === 0;
    elements.copyReference.hidden = !reference;
    elements.copyReference.value = reference;
  }

  function renderTurnMetadata(payload = {}) {
    if (!payload.action && !payload.handoff && !payload.error) {
      renderSessionResult({ state: "idle", status: "", title: "Your result will appear here",
        summary: "See your booking reference, ticket details, or handoff summary here." });
      return;
    }

    if (payload.error) {
      renderSessionResult({ state: "attention", status: "", title: "Couldn’t send your message", summary: "Try sending it again." });
      return;
    }

    const tool = payload.tool_result || {};
    const data = tool.data || {};
    const booking = data.booking || {};
    const ticket = data.ticket || {};
    const intent = payload.intent || state.intent;
    const handoff = payload.handoff || payload.handoff_reason;

    if (handoff) {
      const reason = readableLabel(payload.handoff_reason, "Human assistance requested");
      const summary = [...state.handoffContext, state.pendingMessage].filter(Boolean).slice(-3).join(" · ");
      renderSessionResult({ state: "attention", status: "Prepared", title: "Handoff summary",
        summary: summary || payload.summary || reason,
        details: [["Reason", reason], ["Intent", readableLabel(intent, "Human handoff")],
          ["If unavailable", "Callback ticket"]] });
      return;
    }

    const bookingRef = tool.appointment_id || booking.booking_ref;
    if (bookingRef && tool.success !== false) {
      renderSessionResult({ state: "complete", status: "Confirmed", title: "Consultation booked",
        summary: "Max recorded the selected time.", reference: bookingRef,
        details: [["Reference", bookingRef], ["Slot", tool.slot || booking.display || booking.start_at],
          ["Topic", tool.topic || booking.service]] });
      return;
    }

    const ticketRef = tool.ticket_id || ticket.ticket_ref;
    if (ticketRef && tool.success !== false) {
      renderSessionResult({ state: "complete", status: "Open", title: `Ticket ${ticketRef} opened`,
        summary: tool.issue || ticket.summary || "Support ticket created.", reference: ticketRef,
        details: [["Priority", readableLabel(tool.priority || ticket.priority, "")],
          ["Status", "Open"], ["Notes added", tool.note_count]] });
      return;
    }

    if (tool.reference && tool.status === "found") {
      renderSessionResult({ state: "complete", status: "Found", title: "Reference found",
        summary: payload.summary || "Max found that reference.",
        details: [["Reference", tool.reference], ["Booking", readableLabel(tool.appointment, "")]] });
      return;
    }

    const complete = payload.status === "completed";
    const needsInput = data.requires_input?.length || tool.status === "collecting_details";
    const failed = tool.success === false && !needsInput;
    renderSessionResult({ state: complete ? "complete" : failed ? "attention" : "progress",
      status: "",
      title: complete ? "Request answered" : failed ? "Action needs attention" : "In progress",
      summary: payload.summary || tool.message || "Reply to Max to continue." });
  }

  function renderSuggestions(items = []) {
    elements.turnSuggestions.replaceChildren(...items.map((label) => {
      const button = makeElement("button", "", label);
      button.type = "button";
      button.addEventListener("click", () => {
        elements.messageInput.value = label;
        elements.form.requestSubmit();
      });
      return button;
    }));
    elements.turnSuggestions.hidden = items.length === 0;
  }

  function resizeMessageInput() {
    elements.messageInput.style.height = "auto";
    elements.messageInput.style.height = `${Math.min(elements.messageInput.scrollHeight, 116)}px`;
  }

  function voiceLanguage() {
    const language = navigator.language || document.documentElement.lang || "en-US";
    return language.toLowerCase() === "en" ? "en-US" : language;
  }

  function setVoiceStatus(label, status = "ready") {
    if (!elements.voiceStatus) return;
    setText(elements.voiceStatus, label);
    elements.voiceStatus.dataset.state = status;
    elements.agentSignal.dataset.state = status;
  }

  function setListening(isListening) {
    state.isListening = isListening;
    for (const button of [elements.voiceButton, elements.composerMic]) {
      button.classList.toggle("listening", isListening);
      button.setAttribute("aria-pressed", String(isListening));
      button.setAttribute("aria-label", isListening ? "Stop voice input" : "Start voice input");
      button.title = isListening ? "Stop listening" : "Speak to Max";
    }
    setText(elements.voiceButtonLabel, isListening ? "Stop listening" : "Start talking");
    if (isListening) setVoiceStatus("Listening…", "listening");
  }

  function updateVoiceOutputControl() {
    const enabled = state.voiceRepliesEnabled;
    elements.voiceOutputToggle.setAttribute("aria-pressed", String(enabled));
    elements.voiceOutputToggle.title = enabled ? "Turn spoken replies off" : "Turn spoken replies on";
    setText(elements.voiceOutputLabel, enabled ? "Sound on" : "Sound off");
  }

  function stopSpeaking({ announce = false } = {}) {
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    state.isSpeaking = false;
    state.utterance = null;
    if (announce && !state.isListening) {
      setVoiceStatus(state.recognition ? "Ready to talk" : "Mic unavailable · type instead", state.recognition ? "ready" : "unavailable");
    }
  }

  function preferredVoice(language) {
    if (!("speechSynthesis" in window)) return null;
    const voices = window.speechSynthesis.getVoices();
    const exact = voices.find((voice) => voice.lang.toLowerCase() === language.toLowerCase());
    if (exact) return exact;
    const languageFamily = language.split("-")[0].toLowerCase();
    return voices.find((voice) => voice.lang.toLowerCase().startsWith(`${languageFamily}-`)) || null;
  }

  function speakReply(message) {
    const text = asText(message, "").trim();
    if (!text || !state.voiceRepliesEnabled || !("speechSynthesis" in window) || !("SpeechSynthesisUtterance" in window)) {
      if (!state.isListening) setVoiceStatus(state.recognition ? "Ready to talk" : "Mic unavailable · type instead", state.recognition ? "ready" : "unavailable");
      return;
    }

    stopSpeaking();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = voiceLanguage();
    utterance.rate = 1;
    utterance.pitch = 1;
    const selectedVoice = preferredVoice(utterance.lang);
    if (selectedVoice) utterance.voice = selectedVoice;

    state.utterance = utterance;
    state.isSpeaking = true;
    setVoiceStatus("Speaking…", "speaking");

    utterance.onend = () => {
      if (state.utterance !== utterance) return;
      state.utterance = null;
      state.isSpeaking = false;
      if (!state.isListening) setVoiceStatus(state.recognition ? "Ready to talk" : "Mic unavailable · type instead", state.recognition ? "ready" : "unavailable");
    };
    utterance.onerror = () => {
      if (state.utterance !== utterance) return;
      state.utterance = null;
      state.isSpeaking = false;
      if (!state.isListening) setVoiceStatus("Spoken reply unavailable · text is ready", "unavailable");
    };
    window.speechSynthesis.speak(utterance);
  }

  function toggleVoiceOutput() {
    if (elements.voiceOutputToggle.disabled) return;
    state.voiceRepliesEnabled = !state.voiceRepliesEnabled;
    updateVoiceOutputControl();
    if (!state.voiceRepliesEnabled) {
      stopSpeaking({ announce: true });
      showToast("Sound is off. You can still type.");
    } else {
      setVoiceStatus(state.recognition ? "Ready to talk" : "Mic unavailable · type instead", state.recognition ? "ready" : "unavailable");
      showToast("Sound is on.");
    }
  }

  function toggleVoiceInput() {
    if (!state.recognition) return;
    if (state.isListening) {
      state.recognition.stop();
      return;
    }
    if (state.isSending) {
      showToast("Max is still preparing the previous response.");
      return;
    }

    stopSpeaking();
    state.pendingVoiceTranscript = "";
    state.cancelRecognition = false;
    state.recognitionError = false;
    state.recognition.lang = voiceLanguage();
    try {
      state.recognition.start();
    } catch (_error) {
      setVoiceStatus("Mic is busy · try again", "unavailable");
    }
  }

  function initializeVoiceDemo() {
    const speechOutputSupported = "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;
    state.voiceRepliesEnabled = speechOutputSupported;
    elements.voiceOutputToggle.disabled = !speechOutputSupported;
    updateVoiceOutputControl();
    elements.voiceOutputToggle.addEventListener("click", toggleVoiceOutput);

    if (!SpeechRecognitionAPI) {
      elements.voiceButton.disabled = true;
      elements.composerMic.disabled = true;
      setVoiceStatus("Mic unavailable · type instead", "unavailable");
      return;
    }

    const recognition = new SpeechRecognitionAPI();
    recognition.lang = voiceLanguage();
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    state.recognition = recognition;
    elements.voiceButton.disabled = false;
    setVoiceStatus("Ready to talk", "ready");

    recognition.onstart = () => setListening(true);
    recognition.onresult = (event) => {
      let transcript = "";
      for (let index = 0; index < event.results.length; index += 1) {
        transcript += event.results[index][0]?.transcript || "";
      }
      state.pendingVoiceTranscript = transcript.trim();
      elements.messageInput.value = state.pendingVoiceTranscript;
      resizeMessageInput();
    };
    recognition.onerror = (event) => {
      const reason = event.error || "unknown";
      state.recognitionError = true;
      if (reason === "aborted" && state.cancelRecognition) return;
      state.pendingVoiceTranscript = "";
      if (reason === "not-allowed" || reason === "service-not-allowed") {
        setVoiceStatus("Mic permission blocked · type instead", "unavailable");
        showToast("Allow microphone access in the browser to use voice input.", "error");
      } else if (reason === "no-speech") {
        setVoiceStatus("No speech detected · try again", "unavailable");
      } else {
        setVoiceStatus("Voice input unavailable · type instead", "unavailable");
        showToast("Voice input stopped. You can continue with text.", "error");
      }
    };
    recognition.onend = () => {
      setListening(false);
      const transcript = state.pendingVoiceTranscript.trim();
      state.pendingVoiceTranscript = "";
      if (state.cancelRecognition) {
        state.cancelRecognition = false;
        state.recognitionError = false;
        setVoiceStatus("Ready to talk", "ready");
        return;
      }
      if (transcript && !state.isSending) {
        elements.messageInput.value = transcript;
        resizeMessageInput();
        elements.form.requestSubmit();
      } else if (!state.recognitionError) {
        setVoiceStatus("Ready to talk", "ready");
      }
      state.recognitionError = false;
    };

    elements.voiceButton.addEventListener("click", toggleVoiceInput);
    elements.composerMic.addEventListener("click", toggleVoiceInput);
  }

  function setSending(isSending) {
    state.isSending = isSending;
    elements.sendButton.disabled = isSending;
    elements.messageInput.disabled = isSending;
    elements.voiceButton.disabled = isSending || !state.recognition;
    elements.composerMic.disabled = isSending || !state.recognition;
    elements.resetConversation.disabled = isSending;
    elements.copyConversation.disabled = isSending || !state.sessionId;
    document.querySelectorAll("[data-scenario]").forEach((button) => { button.disabled = isSending; });
    elements.sendButton.querySelector("span").textContent = isSending ? "Sending" : "Send";
    if (isSending) {
      setVoiceStatus("Replying…", "thinking");
    } else if (!state.isSpeaking && !state.isListening) {
      setVoiceStatus(state.recognition ? "Ready to talk" : "Mic unavailable · type instead", state.recognition ? "ready" : "unavailable");
    }
  }

  async function submitSimulation(event) {
    event.preventDefault();
    if (state.isSending) return;

    const text = elements.messageInput.value.trim();
    if (!text) {
      elements.messageInput.focus();
      return;
    }

    const restoreFocus = document.activeElement === elements.messageInput || document.activeElement === elements.sendButton;
    const request = { session_id: state.sessionId || undefined, text };
    state.pendingMessage = text;

    stopSpeaking();
    appendMessage("user", text);
    elements.messageInput.value = "";
    resizeMessageInput();
    renderSuggestions();
    renderSessionResult({ state: "progress", status: "", title: "Waiting for Max", summary: "" });
    setSending(true);
    const typingIndicator = appendTypingIndicator();

    try {
      const payload = await fetchJson(API.simulate, {
        method: "POST",
        body: JSON.stringify(request),
      });
      typingIndicator.remove();

      const responseText = payload.reply || payload.agent_response || payload.response || payload.message || "I’m ready for your next question.";
      appendMessage("agent", asText(responseText, "I’m ready for your next question."));
      speakReply(responseText);
      if (payload.session_id) state.sessionId = asText(payload.session_id, "");
      if (payload.intent && !payload.handoff) state.intent = payload.intent;
      renderTurnMetadata(payload);
      renderSuggestions(payload.suggested_replies);
      if (!payload.handoff) state.handoffContext = [...state.handoffContext.slice(-1), text];

      window.setTimeout(() => refreshDashboard({ quiet: true }), 500);
    } catch (error) {
      typingIndicator.remove();
      appendMessage("agent", error?.message || "The simulator could not reach the voice agent.", { error: true });
      renderTurnMetadata({ error: true });
      elements.messageInput.value = text;
      resizeMessageInput();
      showToast(error?.message || "Simulator request failed.", "error");
    } finally {
      setSending(false);
      if (restoreFocus) elements.messageInput.focus({ preventScroll: true });
    }
  }

  function resetConversation({ focus = true, notify = true } = {}) {
    if (state.isSending) return;
    if (state.isListening && state.recognition) {
      state.cancelRecognition = true;
      state.pendingVoiceTranscript = "";
      state.recognition.abort();
    }
    stopSpeaking();
    clearElement(elements.transcript);
    appendMessage("agent", "Hi, I’m Max. What can I help you with?");
    state.sessionId = "";
    elements.copyConversation.disabled = true;
    state.intent = "";
    state.pendingMessage = "";
    state.handoffContext = [];
    document.querySelectorAll("[data-scenario]").forEach((button) => {
      button.setAttribute("aria-pressed", "false");
    });
    elements.messageInput.value = "";
    renderTurnMetadata();
    renderSuggestions();
    resizeMessageInput();
    if (focus) elements.messageInput.focus();
    setVoiceStatus(state.recognition ? "Ready to talk" : "Mic unavailable · type instead", state.recognition ? "ready" : "unavailable");
    if (notify) showToast("Conversation reset.");
  }

  async function copyConversation() {
    const turns = elements.transcript.querySelectorAll(".message:not(.typing-message):not(.error-message)");
    const transcript = Array.from(turns, (turn) => {
      const author = turn.querySelector(".message-author").textContent;
      const message = turn.querySelector(".message-bubble").textContent;
      return author + ": " + message;
    }).join("\n\n");

    await copyToClipboard(transcript, "Conversation copied.");
  }

  async function copyToClipboard(text, successMessage) {
    try {
      await navigator.clipboard.writeText(text);
      showToast(successMessage);
    } catch {
      showToast("Clipboard access is unavailable. Select the text to copy it.", "error");
    }
  }

  function initializeSimulator() {
    elements.copyReference.addEventListener("click", () => {
      if (elements.copyReference.value) copyToClipboard(elements.copyReference.value, "Reference copied.");
    });
    elements.copyConversation.addEventListener("click", copyConversation);
    document.addEventListener("click", (event) => {
      if (!elements.conversationOptions.contains(event.target)) elements.conversationOptions.open = false;
    });
    elements.conversationOptions.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || !elements.conversationOptions.open) return;
      elements.conversationOptions.open = false;
      elements.conversationOptions.querySelector("summary").focus();
    });
    elements.form.addEventListener("submit", submitSimulation);
    elements.resetConversation.addEventListener("click", () => resetConversation());
    elements.typeInstead.addEventListener("click", (event) => {
      if (state.isSending) return;
      event.preventDefault();
      elements.messageInput.focus();
    });
    initializeVoiceDemo();
    elements.messageInput.addEventListener("input", resizeMessageInput);
    elements.messageInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        elements.form.requestSubmit();
      }
    });

    const scenarios = document.querySelectorAll("[data-scenario]");
    scenarios.forEach((button) => {
      button.setAttribute("aria-pressed", "false");
      button.addEventListener("click", () => {
        if (state.isSending) return;
        resetConversation({ focus: false, notify: false });
        button.setAttribute("aria-pressed", "true");
        elements.messageInput.value = button.dataset.prompt;
        elements.form.requestSubmit();
      });
    });
  }

  function initialize() {
    initializeSimulator();
    elements.refreshButton.addEventListener("click", () => refreshDashboard());
    window.addEventListener("online", () => refreshDashboard({ quiet: true }));
    window.addEventListener("offline", () => setConnection("offline", "Browser offline"));

    refreshDashboard({ quiet: true });
    window.setInterval(() => {
      if (!document.hidden && navigator.onLine) refreshDashboard({ quiet: true });
    }, POLL_INTERVAL_MS);
  }

  initialize();
})();
