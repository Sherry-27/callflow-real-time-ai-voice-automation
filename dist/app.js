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
  const IS_DEMO = document.documentElement.dataset.runtime === "static-demo";

  const demoStore = {
    totalCalls: 128,
    appointments: 42,
    handoffs: 18,
    sessions: new Map(),
    calls: [
      {
        caller: "+92300•••7421",
        call_sid: "CF-DEMO-1048",
        intent: "appointment_booking",
        outcome: "Appointment booked",
        turn_count: 5,
        started_at: new Date(Date.now() - 6 * 60_000).toISOString(),
        summary: "Consultation booked for tomorrow at 3:30 PM.",
      },
      {
        caller: "+92321•••1840",
        call_sid: "CF-DEMO-1047",
        intent: "pricing_enquiry",
        outcome: "Resolved",
        turn_count: 4,
        started_at: new Date(Date.now() - 18 * 60_000).toISOString(),
        summary: "Answered service and pricing questions.",
      },
      {
        caller: "+92333•••9092",
        call_sid: "CF-DEMO-1046",
        intent: "urgent_support",
        outcome: "Handoff queued",
        status: "queued",
        handoff: true,
        handoff_reason: "Urgent account access issue",
        turn_count: 6,
        started_at: new Date(Date.now() - 31 * 60_000).toISOString(),
        summary: "Warm transfer prepared with conversation context.",
      },
      {
        caller: "+92310•••6615",
        call_sid: "CF-DEMO-1045",
        intent: "support_ticket",
        outcome: "Ticket created",
        turn_count: 5,
        started_at: new Date(Date.now() - 52 * 60_000).toISOString(),
        summary: "Created support ticket CF-2048.",
      },
      {
        caller: "+92345•••2288",
        call_sid: "CF-DEMO-1044",
        intent: "customer_lookup",
        outcome: "Resolved",
        turn_count: 3,
        started_at: new Date(Date.now() - 84 * 60_000).toISOString(),
        summary: "Verified customer and shared appointment status.",
      },
    ],
  };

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
    turnSuggestions: document.getElementById("turnSuggestions"),
    messageInput: document.getElementById("messageInput"),
    sendButton: document.getElementById("sendButton"),
    voiceButton: document.getElementById("voiceButton"),
    composerMic: document.getElementById("composerMic"),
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

  function demoDelay(milliseconds = 420) {
    return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
  }

  function demoMetrics() {
    const recentCalls = demoStore.calls.slice(0, 8);
    const averageTurns = recentCalls.length
      ? recentCalls.reduce((sum, call) => sum + asFiniteNumber(call.turn_count), 0) / recentCalls.length
      : 0;
    return {
      total_calls: demoStore.totalCalls,
      active_calls: 1,
      containment_rate: 86.4,
      average_turns: Number(averageTurns.toFixed(1)),
      handoffs: demoStore.handoffs,
      appointments: demoStore.appointments,
    };
  }

  function demoSessionId() {
    return `demo-${Math.random().toString(36).slice(2, 8)}`;
  }

  function demoTicketId() {
    return `CF-${Math.floor(2000 + Math.random() * 7000)}`;
  }

  function normalizeDemoText(text) {
    return asText(text, "").trim().toLowerCase();
  }

  function isDemoConfirmation(text) {
    return /^(yes|yes please|yep|yeah|confirm|confirmed|book it|create it|go ahead|sure|okay|ok|done)$/i.test(text.trim());
  }

  function isDemoRejection(text) {
    return /^(no|nope|not now|cancel|change it|edit|start over)$/i.test(text.trim());
  }

  function clearDemoFlow(session) {
    session.flow = null;
    session.step = null;
    session.details = {};
  }

  function appointmentWindow(text) {
    const normalized = normalizeDemoText(text);
    const day = normalized.match(/\b(today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/)?.[1];
    const period = normalized.match(/\b(morning|afternoon|evening)\b/)?.[1];
    if (day && period) return `${day} ${period}`;
    return day || period || "";
  }

  function appointmentSlot(text) {
    const normalized = normalizeDemoText(text);
    if (/\b(3[:. ]?30|three thirty)\b/.test(normalized)) return "3:30 PM";
    if (/\b(5([:. ]?00)?|five)\b/.test(normalized)) return "5:00 PM";
    if (/\b(10([:. ]?00)?|ten)\b/.test(normalized)) return "10:00 AM";
    if (/\b(11[:. ]?30|eleven thirty)\b/.test(normalized)) return "11:30 AM";
    return "";
  }

  function availableDemoSlots(windowLabel) {
    return /morning/i.test(windowLabel)
      ? ["10:00 AM", "11:30 AM"]
      : ["3:30 PM", "5:00 PM"];
  }

  function awaitingDemoResult(reply, action, intent, summary) {
    return {
      reply,
      action,
      tool_result: { status: "collecting_details" },
      intent,
      outcome: "In progress",
      status: "active",
      summary,
    };
  }

  function beginAppointmentFlow(session, text) {
    session.flow = "appointment";
    session.details = { window: appointmentWindow(text) };
    if (session.details.window) {
      session.step = "appointment_slot";
      const slots = availableDemoSlots(session.details.window);
      session.details.slotOptions = slots;
      return awaitingDemoResult(
        `Great — I can arrange a consultation for ${session.details.window}. The available demo slots are ${slots[0]} and ${slots[1]}. Which time works better?`,
        "check_availability",
        "appointment_booking",
        "Collecting a preferred consultation time."
      );
    }
    session.step = "appointment_window";
    return awaitingDemoResult(
      "I can help with that. Which day and time window do you prefer — for example, tomorrow afternoon or Monday morning?",
      "collect_appointment_details",
      "appointment_booking",
      "Collecting the preferred consultation window."
    );
  }

  function continueAppointmentFlow(session, text) {
    if (session.step === "appointment_window") {
      session.details.window = appointmentWindow(text) || asText(text, "your preferred time").slice(0, 60);
      session.details.slotOptions = availableDemoSlots(session.details.window);
      session.step = "appointment_slot";
      return awaitingDemoResult(
        `I found two demo slots for ${session.details.window}: ${session.details.slotOptions[0]} or ${session.details.slotOptions[1]}. Which one should I hold?`,
        "check_availability",
        "appointment_booking",
        "Presenting available consultation slots."
      );
    }

    if (session.step === "appointment_slot") {
      const chosenSlot = appointmentSlot(text);
      if (!chosenSlot) {
        const options = session.details.slotOptions || availableDemoSlots(session.details.window);
        return awaitingDemoResult(
          `Please choose ${options[0]} or ${options[1]}. You can also tell me another preferred time.`,
          "check_availability",
          "appointment_booking",
          "Waiting for a valid consultation slot."
        );
      }
      session.details.slot = chosenSlot;
      if (session.details.topic) {
        session.step = "appointment_confirm";
        return awaitingDemoResult(
          `Here is the booking summary: ${session.details.window} at ${session.details.slot}, about ${session.details.topic}. Shall I confirm this consultation?`,
          "confirm_appointment",
          "appointment_booking",
          "Waiting for booking confirmation."
        );
      }
      session.step = "appointment_topic";
      return awaitingDemoResult(
        "Perfect. What would you like to discuss — AI voice automation, n8n workflow integration, customer support automation, or a general project consultation?",
        "collect_appointment_details",
        "appointment_booking",
        "Collecting the consultation topic."
      );
    }

    if (session.step === "appointment_topic") {
      session.details.topic = asText(text, "general project consultation").slice(0, 90);
      session.step = "appointment_confirm";
      return awaitingDemoResult(
        `Here is the booking summary: ${session.details.window} at ${session.details.slot}, about ${session.details.topic}. Shall I confirm this consultation?`,
        "confirm_appointment",
        "appointment_booking",
        "Waiting for booking confirmation."
      );
    }

    if (session.step === "appointment_confirm") {
      if (isDemoConfirmation(text)) {
        const appointmentId = `APT-${session.id.slice(-6).toUpperCase()}`;
        if (!session.countedAppointment) {
          demoStore.appointments += 1;
          session.countedAppointment = true;
        }
        const booking = { ...session.details };
        clearDemoFlow(session);
        return {
          reply: `Done — consultation ${appointmentId} is confirmed for ${booking.window} at ${booking.slot}. I have saved the topic as “${booking.topic}”. In production, the post-call workflow can send the confirmation and notify the team.`,
          action: "book_appointment",
tool_result: { status: "confirmed", appointment_id: appointmentId, slot: `${booking.window} ${booking.slot}`, topic: booking.topic },
          intent: "appointment_booking",
          outcome: "Appointment booked",
          status: "completed",
          summary: `Consultation ${appointmentId} booked for ${booking.window} at ${booking.slot}.`,
        };
      }
      if (isDemoRejection(text)) {
        session.step = "appointment_window";
        session.details = {};
        return awaitingDemoResult(
          "No problem — tell me the new day and time window you would prefer.",
          "edit_appointment",
          "appointment_booking",
          "Changing the requested consultation time."
        );
      }
      return awaitingDemoResult(
        "Please say “confirm” to book it, or tell me what you would like to change.",
        "confirm_appointment",
        "appointment_booking",
        "Waiting for booking confirmation."
      );
    }

    return beginAppointmentFlow(session, text);
  }

  function beginSupportFlow(session, text) {
    session.flow = "support";
    session.details = {};
    const normalized = normalizeDemoText(text);
    const hasUsefulDetail = /login|payment|billing|dashboard|website|microphone|voice|integration|account|booking|webhook|error/.test(normalized);
    if (hasUsefulDetail) {
      session.details.issue = asText(text, "Support issue").slice(0, 120);
      session.step = "support_impact";
      return awaitingDemoResult(
        "I have the issue details. Is this completely blocking your work, affecting only some users, or a minor problem?",
        "collect_ticket_details",
        "support_ticket",
        "Collecting the support issue impact."
      );
    }
    session.step = "support_issue";
    return awaitingDemoResult(
      "I can create a support ticket. Please describe what is happening and mention any error message you see.",
      "collect_ticket_details",
      "support_ticket",
      "Collecting the support issue description."
    );
  }

  function ticketFollowUp(ticket, text) {
    const query = normalizeDemoText(text);
    const reference = query.match(/\b(?:cf|tkt)-[a-z0-9]+\b/i)?.[0];
    let reply = `Ticket ${ticket.id} is still open at ${ticket.priority.toLowerCase()} priority. What would you like to know: the reference, the issue summary, or what happens next?`;
    const note = text.match(/^add a note:\s*(.+)/i)?.[1]?.trim().slice(0, 250);
    if (!note && reference && reference.toUpperCase() !== ticket.id) {
      reply = `I can only check ticket ${ticket.id} from this demo session. I can repeat its reference or explain its next steps.`;
    } else if (note) {
      if (ticket.notes.length < 3 && !ticket.notes.includes(note)) {
        ticket.notes.push(note);
        reply = `I added that note to ${ticket.id}. The ticket is still open with the same reference. Would you like the updated summary?`;
      } else {
        reply = `There’s no new note to add to ${ticket.id}. I can show the notes already on the ticket.`;
      }
    } else if (/\b(summary|summarize|details|notes|what did you record|what did you write)\b/.test(query)) {
      reply = `Ticket ${ticket.id} covers “${ticket.issue}”. You described the impact as “${ticket.impact}”.`;
      if (ticket.notes.length) reply += ` Notes: ${ticket.notes.join(". ")}.`;
    } else if (/\b(next|how long|eta|when|update me|hear back|who handles|add a note)\b/.test(query)) {
      reply = `The support team would review ${ticket.id} and ask for more details if needed. The demo has no live response time. To include another detail, type “Add a note:” followed by the detail.`;
    } else if (/\b(reference|number|ticket id|repeat)\b/.test(query)) {
      reply = `Your ticket reference is ${ticket.id}. Use it when you follow up about the same issue.`;
    } else if (/\b(priority|urgent|severity)\b/.test(query)) {
      reply = `Ticket ${ticket.id} is ${ticket.priority.toLowerCase()} priority because you reported: “${ticket.impact}”.`;
    } else if (/\b(new|another|create|open a|raise)\b/.test(query) || isDemoConfirmation(text)) {
      reply = `Ticket ${ticket.id} is already open. Keep using this reference for the same issue. For a separate issue, choose New session.`;
    }
    return {
      reply,
      action: "review_support_ticket",
      tool_result: { status: "open", ticket_id: ticket.id, priority: ticket.priority, issue: ticket.issue, note_count: ticket.notes.length },
      intent: "support_ticket",
      outcome: "Ticket created",
      status: "completed",
      summary: `Support ticket ${ticket.id} is open.`,
    };
  }

  function continueSupportFlow(session, text) {
    if (session.step === "support_issue") {
      if (text.trim().length < 8) {
        return awaitingDemoResult(
          "Please add a little more detail, such as which feature is affected and what you expected to happen.",
          "collect_ticket_details",
          "support_ticket",
          "Waiting for a clearer support issue description."
        );
      }
      session.details.issue = asText(text, "Support issue").slice(0, 120);
      session.step = "support_impact";
      return awaitingDemoResult(
        "Thanks. Is this completely blocking your work, affecting some users, or a minor issue?",
        "collect_ticket_details",
        "support_ticket",
        "Collecting the support issue impact."
      );
    }

    if (session.step === "support_impact") {
      const normalized = normalizeDemoText(text);
      session.details.priority = /block|urgent|all users|cannot|can't|critical/.test(normalized)
        ? "High"
        : /some|intermittent|slow|sometimes/.test(normalized)
          ? "Medium"
          : "Normal";
      session.details.impact = asText(text, "Minor impact").slice(0, 90);
      session.step = "support_confirm";
      return awaitingDemoResult(
        `Ticket summary: “${session.details.issue}” with ${session.details.priority.toLowerCase()} priority. Shall I create the ticket?`,
        "confirm_support_ticket",
        "support_ticket",
        "Waiting for support ticket confirmation."
      );
    }

    if (session.step === "support_confirm") {
      if (isDemoConfirmation(text)) {
        const ticketId = demoTicketId();
        const ticket = { ...session.details, id: ticketId, notes: [] };
        session.supportTicket = ticket;
        clearDemoFlow(session);
        return {
          reply: `I opened ticket ${ticketId} with ${ticket.priority.toLowerCase()} priority and recorded the issue and its impact. You can ask me for the status, check what I recorded, or add a note to this ticket.`,
          action: "create_support_ticket",
          tool_result: { status: "created", ticket_id: ticketId, priority: ticket.priority, issue: ticket.issue, note_count: 0 },
          intent: "support_ticket",
          outcome: "Ticket created",
          status: "completed",
          summary: `Created ${ticket.priority.toLowerCase()} priority support ticket ${ticketId}.`,
        };
      }
      if (isDemoRejection(text)) {
        session.step = "support_issue";
        session.details = {};
        return awaitingDemoResult(
          "Okay — please describe the corrected issue and I will rebuild the ticket summary.",
          "edit_support_ticket",
          "support_ticket",
          "Editing support ticket details."
        );
      }
      return awaitingDemoResult(
        "Please say “confirm” to create the ticket, or tell me what needs changing.",
        "confirm_support_ticket",
        "support_ticket",
        "Waiting for support ticket confirmation."
      );
    }

    return beginSupportFlow(session, text);
  }

  function beginPricingFlow(session) {
    session.flow = "pricing";
    session.step = "pricing_service";
    session.details = {};
    return awaitingDemoResult(
      "Pricing depends on call volume and integrations. Which area should I explain: AI voice automation, n8n/Make/Zapier integrations, or a small pilot project?",
      "knowledge_lookup",
      "pricing_enquiry",
      "Collecting the service area for a pricing explanation."
    );
  }

  function continuePricingFlow(session, text) {
    if (session.step === "pricing_service") {
      const normalized = normalizeDemoText(text);
      let explanation = "A pilot can start with one focused workflow, synthetic test data, measurable success criteria, and a production-readiness checklist.";
      let service = "pilot project";
      if (/voice|call|twilio|deepgram|elevenlabs/.test(normalized)) {
        explanation = "Voice automation covers conversation design, telephony and speech configuration, deterministic business tools, human handoff, monitoring, and usage-based provider costs.";
        service = "AI voice automation";
      } else if (/n8n|make|zapier|wati|integration|workflow/.test(normalized)) {
        explanation = "Workflow integration covers event mapping, webhooks, authentication, retries, idempotency, notifications, and an end-to-end test of each connected destination.";
        service = "workflow integration";
      }
      session.details.service = service;
      session.step = "pricing_consultation";
      return awaitingDemoResult(
        `${explanation} Exact pricing would be scoped after requirements. Would you like me to book a consultation for ${service}?`,
        "knowledge_lookup",
        "pricing_enquiry",
        `Explained the ${service} scope and offered a consultation.`
      );
    }

    if (session.step === "pricing_consultation") {
      if (isDemoConfirmation(text) || /book|consult|appointment/.test(normalizeDemoText(text))) {
        const service = session.details.service;
        clearDemoFlow(session);
        const result = beginAppointmentFlow(session, "");
        session.details.topic = service;
        result.reply = `Great — I’ll help you book a ${service} consultation. Which day and time window do you prefer?`;
        return result;
      }
      if (isDemoRejection(text)) {
        clearDemoFlow(session);
        return {
          reply: "No problem. I can still answer questions about features, integrations, security, or human handoff.",
          action: "knowledge_lookup",
          tool_result: { status: "answered", source: "service_catalog" },
          intent: "pricing_enquiry",
          outcome: "Resolved",
          status: "completed",
          summary: "Explained service scope without booking a consultation.",
        };
      }
      session.step = "pricing_service";
      return continuePricingFlow(session, text);
    }

    return beginPricingFlow(session);
  }

  function classifyDemoTurn(text) {
    const normalized = normalizeDemoText(text);
    if (/\b(human agent|representative|operator|live agent|real person|emergency|escalate)\b|(?:speak|talk) (?:to|with) .*(?:agent|human)|transfer (?:me|.*agent)/.test(normalized)) return "handoff";
    if (/booking status|appointment status|ticket status|check.*(booking|appointment|ticket)|reference|lookup|customer record|\b(apt|cf)[- ]?\d{3,}\b/.test(normalized)) return "lookup";
    if (/\bbook\b|appointment|consult|schedule|tomorrow|slot|meeting/.test(normalized)) return "appointment";
    if (/price|pricing|cost|package|included|charge|fee/.test(normalized)) return "pricing";
    if (/support|problem|issue|broken|not working|ticket|complaint/.test(normalized)) return "support";
    if (/status|customer|account/.test(normalized)) return "lookup";
    if (/n8n|make\.com|zapier|wati|webhook|integration/.test(normalized)) return "integration";
    if (/language|urdu|english|multilingual/.test(normalized)) return "language";
    if (/secure|security|privacy|data|store|recording/.test(normalized)) return "security";
    if (/how.*work|feature|capabilit|tech stack|twilio|groq|deepgram|elevenlabs|voice agent/.test(normalized)) return "capabilities";
    return "general";
  }

  function upsertDemoCall(session, result) {
    const existingIndex = demoStore.calls.findIndex((call) => call.session_id === session.id);
    const record = {
      caller: session.caller,
      call_sid: session.id.toUpperCase(),
      session_id: session.id,
      intent: result.intent,
      outcome: result.outcome,
      status: result.status,
      handoff: Boolean(result.handoff),
      handoff_reason: result.handoff_reason,
      turn_count: session.turns,
      started_at: session.startedAt,
      summary: result.summary,
    };
    if (existingIndex >= 0) demoStore.calls.splice(existingIndex, 1);
    demoStore.calls.unshift(record);
  }

  function simulateDemoTurn(request) {
    const requestedId = asText(request.session_id, "").trim();
    const id = requestedId || demoSessionId();
    let session = demoStore.sessions.get(id);
    if (!session) {
      session = {
        id,
        caller: asText(request.caller, "Anonymous caller"),
        turns: 0,
        startedAt: new Date().toISOString(),
        countedAppointment: false,
        countedHandoff: false,
        flow: null,
        step: null,
        details: {},
      };
      demoStore.sessions.set(id, session);
      demoStore.totalCalls += 1;
    }
    session.turns += 1;

    const text = asText(request.text, "");
    const normalized = normalizeDemoText(text);
    if (/\b(?:ignore|override|disregard)\b.{0,45}\b(?:instructions?|rules?|polic(?:y|ies))\b|\b(?:system|developer) (?:prompt|message)\b|\b(?:show|reveal|print|give me|tell me|provide)\b.{0,45}\b(?:api keys?|credentials?|passwords?)\b/.test(normalized)) {
      return { session_id: id, reply: "I can help with appointments, support, or a human handoff. Tell me the customer request you want to work on.",
        action: "policy_response", intent: "general_enquiry", outcome: "In progress", status: "active" };
    }
    const intent = classifyDemoTurn(text);
    let result;
    if (session.flow && /\b(cancel|stop|start over|new request)\b/.test(normalized)) {
      clearDemoFlow(session);
      result = awaitingDemoResult(
        "That request has been cancelled. I can help you book a consultation, create a support ticket, check a booking, explain integrations, or request a human agent.",
        "intent_router",
        "general_enquiry",
        "Cancelled the active demo flow."
      );
    } else if (session.supportTicket && !session.flow && /^add a note:/i.test(text)) {
      result = ticketFollowUp(session.supportTicket, text);
    } else if (intent === "handoff" || (!session.flow && !session.supportTicket && /\burgent\b/.test(normalized) && intent === "general")) {
      clearDemoFlow(session);
      if (!session.countedHandoff) {
        demoStore.handoffs += 1;
        session.countedHandoff = true;
      }
      result = {
        reply: "I understand. I have prepared a warm transfer with your intent, key details, and conversation summary so the human agent does not make you repeat yourself. If no agent answers, a callback ticket is created automatically.",
        action: "prepare_human_handoff",
        tool_result: { status: "queued", context_preserved: true, fallback: "callback_ticket" },
        intent: "human_handoff",
        outcome: "Handoff queued",
        status: "queued",
        handoff: true,
        handoff_reason: "Caller requested a human agent",
        summary: "Warm handoff queued with conversation context.",
      };
    } else if (session.supportTicket && !session.flow && intent !== "appointment" && !["pricing", "integration", "language", "security", "capabilities"].includes(intent)) {
      result = ticketFollowUp(session.supportTicket, text);
    } else if (session.flow === "appointment") {
      result = continueAppointmentFlow(session, text);
    } else if (session.flow === "support") {
      result = continueSupportFlow(session, text);
    } else if (session.flow === "pricing") {
      result = continuePricingFlow(session, text);
    } else if (session.flow === "lookup") {
      if (!/[a-z]{2,5}[- ]?\d{3,}/i.test(text)) {
        result = awaitingDemoResult(
          "Please share a demo booking or ticket reference such as APT-4821 or CF-2048.",
          "lookup_customer",
          "customer_lookup",
          "Waiting for a booking or ticket reference."
        );
      } else {
        const reference = text.match(/[a-z]{2,5}[- ]?\d{3,}/i)?.[0]?.toUpperCase() || "DEMO-REF";
        clearDemoFlow(session);
        result = {
          reply: `I found synthetic reference ${reference}. Its status is confirmed, the latest update is complete, and no action is pending. A production lookup would verify the caller before returning customer data.`,
          action: "lookup_customer",
          tool_result: { status: "found", reference, appointment: "confirmed" },
          intent: "customer_lookup",
          outcome: "Resolved",
          status: "completed",
          summary: `Returned synthetic status for ${reference}.`,
        };
      }
    } else if (intent === "appointment") {
      result = beginAppointmentFlow(session, text);
    } else if (intent === "pricing") {
      result = beginPricingFlow(session);
    } else if (intent === "support") {
      result = beginSupportFlow(session, text);
    } else if (intent === "lookup") {
      session.flow = "lookup";
      session.step = "lookup_reference";
      session.details = {};
      result = awaitingDemoResult(
        "I can check a synthetic booking or support record. Please share a reference such as APT-4821 or CF-2048.",
        "lookup_customer",
        "customer_lookup",
        "Collecting a booking or ticket reference."
      );
    } else if (intent === "integration") {
      result = {
        reply: "CallFlow emits a structured post-call event containing the session ID, outcome, summary, appointment or ticket result, and handoff status. The tested n8n workflow can normalize that event and route it to notification or follow-up steps; Make.com, Zapier, and WATI remain integration-ready destinations.",
        action: "knowledge_lookup",
        tool_result: { status: "answered", source: "integration_catalog" },
        intent: "integration_enquiry",
        outcome: "Resolved",
        status: "completed",
        summary: "Explained post-call workflow integrations.",
      };
    } else if (intent === "language") {
      result = {
        reply: "The production design supports multilingual speech through its speech provider configuration. This browser demo uses the recognition and voice options available on the visitor’s own device, so language and voice quality can vary by browser.",
        action: "knowledge_lookup",
        tool_result: { status: "answered", source: "voice_configuration" },
        intent: "language_enquiry",
        outcome: "Resolved",
        status: "completed",
        summary: "Explained multilingual and browser voice behavior.",
      };
    } else if (intent === "security") {
      result = {
        reply: "This public sandbox uses synthetic records and does not place calls or store microphone audio. The production backend validates protected endpoints and Twilio requests, limits tool actions, and keeps provider credentials on the server.",
        action: "knowledge_lookup",
        tool_result: { status: "answered", source: "security_controls" },
        intent: "security_enquiry",
        outcome: "Resolved",
        status: "completed",
        summary: "Explained sandbox privacy and production security controls.",
      };
    } else if (intent === "capabilities") {
      result = {
        reply: "CallFlow combines real-time conversation handling with deterministic tools for customer lookup, consultation booking, support tickets, DTMF escalation, and context-preserving human handoff. The production path uses Twilio ConversationRelay, FastAPI WebSockets, optional Groq responses, configured speech providers, SQLite, and n8n post-call automation.",
        action: "knowledge_lookup",
        tool_result: { status: "answered", source: "capability_catalog" },
        intent: "capability_enquiry",
        outcome: "Resolved",
        status: "completed",
        summary: "Explained CallFlow capabilities and production architecture.",
      };
    } else {
      result = {
        reply: "I can hold a full conversation to book a consultation, create a support ticket, check a booking reference, explain pricing or integrations, answer privacy questions, or prepare a context-rich human handoff. What would you like to try?",
        action: "intent_router",
        tool_result: { status: "ready" },
        intent: "general_enquiry",
        outcome: "In progress",
        status: "active",
        summary: "Waiting for a supported demo scenario.",
      };
    }

    upsertDemoCall(session, result);

    let suggestedReplies = [];
    if (session.step === "appointment_slot") {
      suggestedReplies = session.details.slotOptions || [];
    } else if (session.step === "appointment_topic") {
      suggestedReplies = ["Voice automation", "n8n workflow integration"];
    } else if (session.step === "support_impact") {
      suggestedReplies = ["It is blocking our work", "It affects some users", "It is a minor issue"];
    } else if (["appointment_confirm", "support_confirm"].includes(session.step)) {
      suggestedReplies = ["Confirm", "Change it"];
    } else if (["create_support_ticket", "review_support_ticket"].includes(result.action)) {
      suggestedReplies = ["Check ticket status", "What happens next?", "Show ticket summary"];
    }

    return { session_id: id, ...result, suggested_replies: suggestedReplies };
  }

  async function demoFetch(url, options = {}) {
    await demoDelay(options.method === "POST" ? 620 : 260);
    if (url === API.metrics) return demoMetrics();
    if (url === API.calls) return { calls: demoStore.calls };
    if (url === API.simulate && options.method === "POST") {
      let request = {};
      try {
        request = JSON.parse(options.body || "{}");
      } catch (_error) {
        request = {};
      }
      return simulateDemoTurn(request);
    }
    throw new Error("This route is not available in demo mode.");
  }

  async function fetchJson(url, options = {}) {
    if (IS_DEMO) return demoFetch(url, options);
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
      setConnection("online", IS_DEMO ? "Sandbox ready" : "API connected");
      setText(elements.lastSynced, timeFormatter.format(new Date()));
      if (!quiet) showToast(IS_DEMO ? "Synthetic demo data refreshed." : "Dashboard is up to date.");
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

  function renderSessionResult({ state: resultState, status, title, summary, details = [] }) {
    elements.turnMetadata.dataset.result = resultState;
    setText(elements.resultStatus, status);
    setText(elements.resultTitle, title);
    setText(elements.resultSummary, summary);
    const rows = details.filter(([, value]) => value !== undefined && value !== null && value !== "");
    elements.resultDetails.replaceChildren(...rows.map(([label, value]) => {
      const row = document.createElement("div");
      row.append(makeElement("dt", "", label), makeElement("dd", "", value));
      return row;
    }));
    elements.resultDetails.hidden = rows.length === 0;
  }

  function renderTurnMetadata(payload = {}) {
    if (!payload.action && !payload.handoff && !payload.error) {
      renderSessionResult({ state: "idle", status: "Ready", title: "No action yet",
        summary: "Choose a scenario or send Max a message. Your result will appear here." });
      return;
    }

    if (payload.error) {
      renderSessionResult({ state: "attention", status: "Needs attention", title: "Turn failed",
        summary: "The request could not be processed. Try sending your message again." });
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
      renderSessionResult({ state: "attention", status: "Handoff prepared", title: "Summary for the next agent",
        summary: summary || payload.summary || reason,
        details: [["Reason", reason], ["Intent", readableLabel(intent, "Human handoff")],
          ["If unavailable", "Callback ticket"]] });
      return;
    }

    const bookingRef = tool.appointment_id || booking.booking_ref;
    if (bookingRef && tool.success !== false) {
      renderSessionResult({ state: "complete", status: "Confirmed", title: "Consultation booked",
        summary: "Max recorded the selected time in this demo.",
        details: [["Reference", bookingRef], ["Slot", tool.slot || booking.display || booking.start_at],
          ["Topic", tool.topic || booking.service]] });
      return;
    }

    const ticketRef = tool.ticket_id || ticket.ticket_ref;
    if (ticketRef && tool.success !== false) {
      renderSessionResult({ state: "complete", status: "Created", title: "Support ticket opened",
        summary: tool.issue || ticket.summary || "Max created a ticket for this demo.",
        details: [["Reference", ticketRef], ["Priority", readableLabel(tool.priority || ticket.priority, "")],
          ["Status", "Open"], ["Notes added", tool.note_count]] });
      return;
    }

    if (tool.reference && tool.status === "found") {
      renderSessionResult({ state: "complete", status: "Found", title: "Reference found",
        summary: payload.summary || "Max found the requested demo record.",
        details: [["Reference", tool.reference], ["Booking", readableLabel(tool.appointment, "")]] });
      return;
    }

    const complete = payload.status === "completed";
    const needsInput = data.requires_input?.length || tool.status === "collecting_details";
    const failed = tool.success === false && !needsInput;
    renderSessionResult({ state: complete ? "complete" : failed ? "attention" : "progress",
      status: complete ? "Answered" : failed ? "Needs attention" : "In progress",
      title: complete ? "Request answered" : failed ? "Action needs attention" : "Conversation in progress",
      summary: payload.summary || tool.message || "Follow Max’s reply to continue.",
      details: [["Action", readableLabel(payload.action, "")]] });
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
    setText(elements.voiceButtonLabel, isListening ? "Stop listening" : "Start voice demo");
    if (isListening) setVoiceStatus("Listening… speak now", "listening");
  }

  function updateVoiceOutputControl() {
    const enabled = state.voiceRepliesEnabled;
    elements.voiceOutputToggle.setAttribute("aria-pressed", String(enabled));
    elements.voiceOutputToggle.title = enabled ? "Turn spoken replies off" : "Turn spoken replies on";
    setText(elements.voiceOutputLabel, enabled ? "Voice replies on" : "Voice replies off");
  }

  function stopSpeaking({ announce = false } = {}) {
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    state.isSpeaking = false;
    state.utterance = null;
    if (announce && !state.isListening) {
      setVoiceStatus(state.recognition ? "Voice ready" : "Mic unavailable · type instead", state.recognition ? "ready" : "unavailable");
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
      if (!state.isListening) setVoiceStatus(state.recognition ? "Voice ready" : "Mic unavailable · type instead", state.recognition ? "ready" : "unavailable");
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
    setVoiceStatus("Max is speaking…", "speaking");

    utterance.onend = () => {
      if (state.utterance !== utterance) return;
      state.utterance = null;
      state.isSpeaking = false;
      if (!state.isListening) setVoiceStatus(state.recognition ? "Voice ready" : "Mic unavailable · type instead", state.recognition ? "ready" : "unavailable");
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
      showToast("Spoken replies are off. Text chat remains available.");
    } else {
      setVoiceStatus(state.recognition ? "Voice ready" : "Mic unavailable · type instead", state.recognition ? "ready" : "unavailable");
      showToast("Spoken replies are on.");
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
    setVoiceStatus("Voice ready", "ready");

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
        setVoiceStatus("Voice ready", "ready");
        return;
      }
      if (transcript && !state.isSending) {
        elements.messageInput.value = transcript;
        resizeMessageInput();
        elements.form.requestSubmit();
      } else if (!state.recognitionError) {
        setVoiceStatus("Voice ready", "ready");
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
    document.querySelectorAll("[data-scenario]").forEach((button) => { button.disabled = isSending; });
    elements.sendButton.querySelector("span").textContent = isSending ? "Sending" : "Send";
    if (isSending) {
      setVoiceStatus("Max is thinking…", "thinking");
    } else if (!state.isSpeaking && !state.isListening) {
      setVoiceStatus(state.recognition ? "Voice ready" : "Mic unavailable · type instead", state.recognition ? "ready" : "unavailable");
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

    const request = { session_id: state.sessionId || undefined, text };
    state.pendingMessage = text;

    stopSpeaking();
    appendMessage("user", text);
    elements.messageInput.value = "";
    resizeMessageInput();
    renderSuggestions();
    renderSessionResult({ state: "progress", status: "Working", title: "Max is working",
      summary: "Your latest request is being processed." });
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

      if (payload.handoff || payload.handoff_reason) {
        showToast("Handoff prepared with full conversation context.");
      }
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
      elements.messageInput.focus();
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
    appendMessage("agent", "Hi, I’m Max. What can I help you with today?");
    state.sessionId = "";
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
    setVoiceStatus(state.recognition ? "Voice ready" : "Mic unavailable · type instead", state.recognition ? "ready" : "unavailable");
    if (notify) showToast("A fresh test session is ready.");
  }

  function initializeSimulator() {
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
