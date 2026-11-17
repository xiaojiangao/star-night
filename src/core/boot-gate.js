const gates = new WeakMap();

/**
 * B4.4 process-local execution gate. It is intentionally independent from the
 * database: a migration failure or an unwritable boot_recovery_status must
 * never leave execution open by default.
 */
export function ensureBootGate(db) {
  let gate = gates.get(db);
  if (!gate) {
    gate = { open: false };
    gates.set(db, gate);
  }
  return gate;
}

export function setBootGate(db, open) {
  ensureBootGate(db).open = Boolean(open);
}

export function isBootGateOpen(db) {
  const gate = gates.get(db);
  // Legacy/no-startup-recovery connections are not registered as production
  // boot-gated projects; explicit boot recovery always registers a closed gate.
  return gate ? gate.open : true;
}

export function clearBootGate(db) {
  gates.delete(db);
}
