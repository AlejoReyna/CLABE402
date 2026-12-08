/* Some embedded or private browsers block localStorage (it throws). Fall back to memory so the chat still works;
 * history then lasts only while the tab is open. */
try {
  const probe = "rfl.probe";
  localStorage.setItem(probe, "1");
  localStorage.removeItem(probe);
} catch {
  const data = new Map<string, string>();
  const memory: Storage = {
    get length() { return data.size; },
    clear: () => data.clear(),
    getItem: (key) => data.get(key) ?? null,
    key: (index) => [...data.keys()][index] ?? null,
    removeItem: (key) => void data.delete(key),
    setItem: (key, value) => void data.set(key, String(value)),
  };
  try { Object.defineProperty(window, "localStorage", { value: memory, configurable: true }); } catch { /* nothing else to do */ }
}
