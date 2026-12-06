const customers = [
  {
    id: "cust-1",
    name: "Demo Sharma One",
    area: "Demo Area One",
    balance: 1000,
    credit_limit: 1500,
  },
  {
    id: "cust-2",
    name: "Demo Sharma Two",
    area: "Demo Area Two",
    balance: 1400,
    credit_limit: 1500,
  },
  {
    id: "cust-3",
    name: "Demo Customer Three",
    area: "Demo Area Three",
    balance: 200,
    credit_limit: 1200,
  },
  {
    id: "cust-4",
    name: "Demo Customer Four",
    area: "Demo Area Four",
    balance: 0,
    credit_limit: 1000,
  },
];

const inventory = [
  {
    item: "cheeni",
    unit: "kg",
    price: 50,
    stock: 10,
    reorder_threshold: 5,
    reorder_quantity: 20,
  },
  {
    item: "atta",
    unit: "kg",
    price: 40,
    stock: 8,
    reorder_threshold: 4,
    reorder_quantity: 15,
  },
  {
    item: "chai_patti",
    unit: "packet",
    price: 120,
    stock: 20,
    reorder_threshold: 8,
    reorder_quantity: 12,
  },
  {
    item: "tel",
    unit: "litre",
    price: 150,
    stock: 10,
    reorder_threshold: 4,
    reorder_quantity: 8,
  },
];

const pendingEntries = new Map();
const approvals = new Map();
const committedEntries = [];
const reorderDrafts = [];
let nextPendingId = 1;
let nextApprovalId = 1;
let nextEntryId = 1;
let nextReorderId = 1;

const clone = (value) => structuredClone(value);
const findCustomer = (id) => customers.find((customer) => customer.id === id);
const findInventoryItem = (item) => inventory.find((record) => record.item === item);
const inventoryItemAliases = {
  cheeni: ["cheeni", "chini", "चीनी", "sugar"],
  atta: ["atta", "aata", "आटा", "flour"],
  chai_patti: ["chai patti", "chai_patti", "चाय पत्ती", "tea leaves"],
  tel: ["tel", "तेल", "oil"],
};

function normalizeInventoryItemName(value) {
  return value.normalize("NFKC").trim().toLowerCase().replace(/[\s_]+/g, " ");
}

function resolveInventoryItem(value) {
  if (typeof value !== "string") return { error: "Unknown inventory item." };

  const normalizedName = normalizeInventoryItemName(value);
  const matches = Object.entries(inventoryItemAliases)
    .filter(([, aliases]) => aliases.some((alias) => normalizeInventoryItemName(alias) === normalizedName))
    .map(([canonicalName]) => canonicalName);

  if (matches.length > 1) return { error: "Ambiguous inventory item." };
  if (matches.length === 0) return { error: "Unknown inventory item." };
  const product = findInventoryItem(matches[0]);
  return product ? { product } : { error: "Unknown inventory item." };
}

function normalizedTokens(value) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((token) => token && token !== "ji" && token !== "bhaiya");
}

function editDistanceAtMostOne(left, right) {
  if (left === right) return true;
  if (Math.abs(left.length - right.length) > 1 || Math.min(left.length, right.length) < 4) {
    return false;
  }

  let leftIndex = 0;
  let rightIndex = 0;
  let differences = 0;
  while (leftIndex < left.length && rightIndex < right.length) {
    if (left[leftIndex] === right[rightIndex]) {
      leftIndex += 1;
      rightIndex += 1;
      continue;
    }
    differences += 1;
    if (differences > 1) return false;
    if (left.length > right.length) leftIndex += 1;
    else if (right.length > left.length) rightIndex += 1;
    else {
      leftIndex += 1;
      rightIndex += 1;
    }
  }
  return differences + (leftIndex < left.length || rightIndex < right.length ? 1 : 0) <= 1;
}

export function find_customer({ name = "" } = {}) {
  const queryTokens = normalizedTokens(String(name));
  const matches = customers.filter((customer) => {
    const customerTokens = normalizedTokens(`${customer.name} ${customer.area}`);
    return queryTokens.length > 0 && queryTokens.every((queryToken) =>
      customerTokens.some((customerToken) =>
        customerToken.startsWith(queryToken) ||
        queryToken.startsWith(customerToken) ||
        editDistanceAtMostOne(queryToken, customerToken),
      ),
    );
  });

  let note = null;
  if (matches.length === 0) note = "No matching customer found.";
  else if (matches.length > 1) note = "Several customers match; use the area to choose one.";
  return { matches: clone(matches), note };
}

function sameEntry(left, right) {
  return left.customer_id === right.customer_id &&
    left.entry_type === right.entry_type &&
    left.item === right.item &&
    left.quantity === right.quantity &&
    left.amount === right.amount;
}

function readBack(entry, customer) {
  const amount = new Intl.NumberFormat("en-IN", {
    maximumFractionDigits: 2,
  }).format(entry.amount);
  if (entry.entry_type === "payment") {
    return `${customer.name} se ₹${amount} payment darj karna hai?`;
  }
  const product = findInventoryItem(entry.item);
  return `${customer.name} ke naam ${entry.quantity} ${product.unit} ${entry.item} ka ₹${amount} udhaar darj karna hai?`;
}

export function propose_entry({
  customer_id,
  entry_type,
  item,
  quantity,
  amount,
} = {}) {
  const customer = findCustomer(customer_id);
  if (!customer) return { error: "Unknown customer_id." };

  if (entry_type !== "udhaar" && entry_type !== "payment") {
    return { error: 'entry_type must be "udhaar" or "payment".' };
  }

  let entryAmount;
  let entryItem = null;
  let entryQuantity = null;
  if (entry_type === "udhaar") {
    const resolution = resolveInventoryItem(item);
    if (resolution.error) return { error: resolution.error };
    const { product } = resolution;
    if (!Number.isFinite(quantity) || quantity <= 0) {
      return { error: "quantity must be a positive number." };
    }
    if (quantity > product.stock) return { error: "Insufficient stock for this proposal." };
    entryAmount = Math.round(product.price * quantity * 100) / 100;
    entryItem = product.item;
    entryQuantity = quantity;
  } else {
    if (!Number.isFinite(amount) || amount <= 0) {
      return { error: "amount must be a positive number for a payment." };
    }
    entryAmount = Math.round(amount * 100) / 100;
  }

  for (const [pendingId, pending] of pendingEntries) {
    if (pending.customer_id === customer_id) pendingEntries.delete(pendingId);
  }

  const proposed = {
    customer_id,
    entry_type,
    item: entryItem,
    quantity: entryQuantity,
    amount: entryAmount,
  };
  const now = Date.now();
  const possibleDuplicate = committedEntries.some((entry) =>
    now - entry.created_at_ms <= 2 * 60 * 1000 && sameEntry(entry, proposed),
  );
  const pendingId = `pending-${nextPendingId++}`;
  const pending = {
    pending_id: pendingId,
    ...proposed,
    created_at_ms: now,
    approval_id: null,
  };
  pendingEntries.set(pendingId, pending);

  return {
    pending_id: pendingId,
    read_back: readBack(pending, customer),
    policy_flags: {
      over_credit_limit:
        entry_type === "udhaar" && customer.balance + entryAmount > customer.credit_limit,
      possible_duplicate: possibleDuplicate,
    },
  };
}

function commitPending(pending) {
  const customer = findCustomer(pending.customer_id);
  const product = pending.item ? findInventoryItem(pending.item) : null;
  if (product && pending.quantity > product.stock) {
    return { error: "Insufficient stock to commit this entry." };
  }

  const balanceBefore = customer.balance;
  const stockBefore = product?.stock;
  if (pending.entry_type === "udhaar") {
    customer.balance += pending.amount;
    product.stock -= pending.quantity;
  } else {
    customer.balance -= pending.amount;
  }

  const entry = {
    id: `entry-${nextEntryId++}`,
    customer_id: pending.customer_id,
    entry_type: pending.entry_type,
    item: pending.item,
    quantity: pending.quantity,
    amount: pending.amount,
    created_at: new Date().toISOString(),
    created_at_ms: Date.now(),
    balance_before: balanceBefore,
    stock_before: stockBefore,
    reorder_ids: [],
  };

  if (product && product.stock < product.reorder_threshold) {
    const reorder = {
      draft_id: `reorder-${nextReorderId++}`,
      item: product.item,
      quantity: product.reorder_quantity,
      status: "draft",
      created_at: entry.created_at,
    };
    reorderDrafts.push(reorder);
    entry.reorder_ids.push(reorder.draft_id);
  }

  committedEntries.push(entry);
  return {
    status: "committed",
    entry: clone(entry),
    reorder_drafts: clone(reorderDrafts.filter((draft) => entry.reorder_ids.includes(draft.draft_id))),
  };
}

export function confirm_entry({ pending_id } = {}) {
  const pending = pendingEntries.get(pending_id);
  if (!pending) return { error: "Pending entry not found." };
  if (pending.approval_id) {
    return {
      status: "approval_required",
      approval_id: pending.approval_id,
    };
  }

  const customer = findCustomer(pending.customer_id);
  if (pending.entry_type === "udhaar" &&
      customer.balance + pending.amount > customer.credit_limit) {
    const approvalId = `approval-${nextApprovalId++}`;
    pending.approval_id = approvalId;
    approvals.set(approvalId, {
      approval_id: approvalId,
      pending_id,
      customer_id: pending.customer_id,
      amount: pending.amount,
      status: "pending",
      created_at: new Date().toISOString(),
    });
    return { status: "approval_required", approval_id: approvalId };
  }

  const result = commitPending(pending);
  if (!result.error) pendingEntries.delete(pending_id);
  return result;
}

export function cancel_pending({ pending_id } = {}) {
  const pending = pendingEntries.get(pending_id);
  if (!pending) return { error: "Pending entry not found." };
  if (pending.approval_id) {
    const approval = approvals.get(pending.approval_id);
    if (approval?.status === "pending") approval.status = "cancelled";
  }
  pendingEntries.delete(pending_id);
  return { status: "cancelled", pending_id };
}

export function undo_last() {
  const entry = committedEntries[committedEntries.length - 1];
  if (!entry) return { error: "There is no committed entry to undo." };
  if (Date.now() - entry.created_at_ms > 5 * 60 * 1000) {
    return { error: "The 5-minute undo window has expired." };
  }

  const customer = findCustomer(entry.customer_id);
  customer.balance = entry.balance_before;
  if (entry.item) {
    findInventoryItem(entry.item).stock = entry.stock_before;
  }
  for (let index = reorderDrafts.length - 1; index >= 0; index -= 1) {
    if (entry.reorder_ids.includes(reorderDrafts[index].draft_id)) reorderDrafts.splice(index, 1);
  }
  committedEntries.pop();
  return { status: "undone", entry: clone(entry) };
}

export function decideApproval(approval_id, approve) {
  const approval = approvals.get(approval_id);
  if (!approval || approval.status !== "pending") {
    return { error: "Pending approval not found." };
  }
  if (typeof approve !== "boolean") {
    return { error: "approve must be a boolean." };
  }

  const pending = pendingEntries.get(approval.pending_id);
  if (!pending) return { error: "Approval's pending entry no longer exists." };
  if (!approve) {
    approval.status = "rejected";
    pendingEntries.delete(approval.pending_id);
    return { status: "rejected", approval_id };
  }

  const result = commitPending(pending);
  if (result.error) return result;
  approval.status = "approved";
  pendingEntries.delete(approval.pending_id);
  return { ...result, approval_id, status: "approved" };
}

export function getState() {
  return clone({
    customers,
    inventory,
    pending_entries: [...pendingEntries.values()],
    approvals: [...approvals.values()],
    committed_entries: committedEntries,
    reorder_drafts: reorderDrafts,
  });
}
