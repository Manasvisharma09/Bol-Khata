import assert from "node:assert/strict";
import {
  cancel_pending,
  confirm_entry,
  decideApproval,
  find_customer,
  getState,
  propose_entry,
  undo_last,
} from "./store.js";
import { isAuthorizedOwner } from "./security.js";
import { classifyLiveDiagnostic, sanitizeLogText } from "./live-logging.js";

assert.equal(isAuthorizedOwner(undefined, "expected-secret"), false);
assert.equal(isAuthorizedOwner("wrong-secret", "expected-secret"), false);
assert.equal(isAuthorizedOwner("expected-secret", "expected-secret"), true);
assert.equal(isAuthorizedOwner("expected-secret", ""), false);
assert.equal(sanitizeLogText("key=secret owner_token=secret", ["secret"]), "key=[REDACTED] owner_token=[REDACTED]");
assert.equal(sanitizeLogText("apiKey: hidden-token"), "apiKey=[REDACTED]");
assert.deepEqual(classifyLiveDiagnostic("RESOURCE_EXHAUSTED quota exceeded"), {
  quota: true,
  timeout: false,
});
assert.deepEqual(classifyLiveDiagnostic("Deadline exceeded while connecting"), {
  quota: false,
  timeout: true,
});

const inventoryAliases = [
  ["cheeni", "cheeni"],
  ["chini", "cheeni"],
  ["चीनी", "cheeni"],
  ["sugar", "cheeni"],
  ["atta", "atta"],
  ["aata", "atta"],
  ["आटा", "atta"],
  ["flour", "atta"],
  ["chai patti", "chai_patti"],
  ["chai_patti", "chai_patti"],
  ["चाय पत्ती", "chai_patti"],
  ["tea leaves", "chai_patti"],
  ["tel", "tel"],
  ["तेल", "tel"],
  ["oil", "tel"],
];
const inventoryPrices = { cheeni: 50, atta: 40, chai_patti: 120, tel: 150 };
for (const [item, canonicalItem] of inventoryAliases) {
  const proposal = propose_entry({
    customer_id: "cust-4",
    entry_type: "udhaar",
    item,
    quantity: 1,
  });
  assert.ok(proposal.pending_id, `${item} should resolve to ${canonicalItem}`);
  const pending = getState().pending_entries.find((entry) => entry.pending_id === proposal.pending_id);
  assert.equal(pending.item, canonicalItem);
  assert.equal(pending.amount, inventoryPrices[canonicalItem]);
  assert.equal(cancel_pending({ pending_id: proposal.pending_id }).status, "cancelled");
}

const retainedProposal = propose_entry({
  customer_id: "cust-4",
  entry_type: "udhaar",
  item: "tel",
  quantity: 1,
});
assert.equal(propose_entry({
  customer_id: "cust-4",
  entry_type: "udhaar",
  item: "sugarcane",
  quantity: 1,
}).error, "Unknown inventory item.");
assert.ok(getState().pending_entries.some((entry) => entry.pending_id === retainedProposal.pending_id));
assert.equal(cancel_pending({ pending_id: retainedProposal.pending_id }).status, "cancelled");

const ambiguousSharma = find_customer({ name: "Sharma" });
assert.equal(ambiguousSharma.matches.length, 2);
assert.match(ambiguousSharma.note, /Several customers/);
assert.notEqual(ambiguousSharma.matches[0].area, ambiguousSharma.matches[1].area);

const originalProposal = propose_entry({
  customer_id: "cust-1",
  entry_type: "udhaar",
  item: "atta",
  quantity: 1,
  amount: 0.01,
});
const correctedProposal = propose_entry({
  customer_id: "cust-1",
  entry_type: "udhaar",
  item: "cheeni",
  quantity: 6,
  amount: 1,
});
assert.notEqual(originalProposal.pending_id, correctedProposal.pending_id);
assert.match(correctedProposal.read_back, /₹300/);
assert.equal(confirm_entry({ pending_id: originalProposal.pending_id }).error, "Pending entry not found.");
assert.equal(getState().inventory.find((item) => item.item === "cheeni").stock, 10);

const correctionCommit = confirm_entry({ pending_id: correctedProposal.pending_id });
assert.equal(correctionCommit.status, "committed");
assert.equal(correctionCommit.entry.amount, 300);
assert.equal(correctionCommit.reorder_drafts[0].item, "cheeni");
assert.equal(getState().inventory.find((item) => item.item === "cheeni").stock, 4);

const paymentProposal = propose_entry({
  customer_id: "cust-1",
  entry_type: "payment",
  amount: 100,
});
assert.equal(confirm_entry({ pending_id: paymentProposal.pending_id }).status, "committed");
const repeatedProposal = propose_entry({
  customer_id: "cust-1",
  entry_type: "payment",
  amount: 100,
});
assert.equal(repeatedProposal.policy_flags.possible_duplicate, true);
assert.equal(cancel_pending({ pending_id: repeatedProposal.pending_id }).status, "cancelled");

const overLimitProposal = propose_entry({
  customer_id: "cust-2",
  entry_type: "udhaar",
  item: "cheeni",
  quantity: 3,
});
assert.equal(overLimitProposal.policy_flags.over_credit_limit, true);
const approvalRequest = confirm_entry({ pending_id: overLimitProposal.pending_id });
assert.equal(approvalRequest.status, "approval_required");
assert.equal(getState().customers.find((customer) => customer.id === "cust-2").balance, 1400);
const approved = decideApproval(approvalRequest.approval_id, true);
assert.equal(approved.status, "approved");
assert.equal(getState().customers.find((customer) => customer.id === "cust-2").balance, 1550);

const undone = undo_last();
assert.equal(undone.status, "undone");
assert.equal(getState().customers.find((customer) => customer.id === "cust-2").balance, 1400);
assert.equal(getState().inventory.find((item) => item.item === "cheeni").stock, 4);

assert.equal(undo_last().status, "undone");
assert.equal(getState().customers.find((customer) => customer.id === "cust-1").balance, 1300);
const correctedUndo = undo_last();
assert.equal(correctedUndo.status, "undone");
assert.equal(getState().customers.find((customer) => customer.id === "cust-1").balance, 1000);
assert.equal(getState().inventory.find((item) => item.item === "cheeni").stock, 10);
assert.equal(getState().reorder_drafts.length, 0);

console.log("All Bol Khata tests passed.");
