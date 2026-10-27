import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(testDirectory, "..", "dist", "app.js"), "utf8");
const engineStart = source.indexOf("  function demoTicketId()");
const engineEnd = source.indexOf("  async function demoFetch", engineStart);

assert.notEqual(engineStart, -1, "demo engine start should exist");
assert.notEqual(engineEnd, -1, "demo engine end should exist");

const context = {
  Math,
  Date,
  demoStore: {
    totalCalls: 0,
    appointments: 0,
    handoffs: 0,
    sessions: new Map(),
    calls: [],
  },
  asText(value, fallback = "") {
    if (value === null || value === undefined) return fallback;
    const text = String(value);
    return text || fallback;
  },
};

vm.createContext(context);
vm.runInContext(
  `${source.slice(engineStart, engineEnd)}\nthis.simulateDemoTurn = simulateDemoTurn;`,
  context
);

const turn = (sessionId, text) => context.simulateDemoTurn({ session_id: sessionId, caller: "Demo caller", text });

const appointmentOne = turn("appointment-test", "I want to book a consultation for tomorrow afternoon.");
assert.match(appointmentOne.reply, /available demo slots/i);
const appointmentTwo = turn("appointment-test", "3:30");
assert.match(appointmentTwo.reply, /what would you like to discuss/i);
const appointmentThree = turn("appointment-test", "AI voice automation");
assert.match(appointmentThree.reply, /booking summary/i);
const appointmentFour = turn("appointment-test", "confirm");
assert.equal(appointmentFour.outcome, "Appointment booked");
assert.equal(context.demoStore.appointments, 1);

const ticketOne = turn("ticket-test", "Create a support ticket because the dashboard login is not working.");
assert.match(ticketOne.reply, /blocking your work/i);
const ticketTwo = turn("ticket-test", "It is completely blocking our work.");
assert.match(ticketTwo.reply, /high priority/i);
const ticketThree = turn("ticket-test", "confirm");
assert.equal(ticketThree.outcome, "Ticket created");
assert.equal(ticketThree.tool_result.priority, "High");

const lookupOne = turn("lookup-test", "Can you check my booking status?");
assert.match(lookupOne.reply, /share a reference/i);
const lookupTwo = turn("lookup-test", "APT-4821");
assert.match(lookupTwo.reply, /synthetic reference APT-4821/i);

const integration = turn("integration-test", "How does the n8n webhook integration work?");
assert.equal(integration.intent, "integration_enquiry");
assert.match(integration.reply, /structured post-call event/i);

const pricingOne = turn("pricing-test", "Can you explain pricing?");
assert.match(pricingOne.reply, /which area should I explain/i);
const pricingTwo = turn("pricing-test", "AI voice automation");
assert.match(pricingTwo.reply, /would you like me to book a consultation/i);
const pricingThree = turn("pricing-test", "yes");
assert.match(pricingThree.reply, /which day and time window/i);

console.log("Guided demo conversations passed.");
