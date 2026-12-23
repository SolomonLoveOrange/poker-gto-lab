// Saving: per-user cloud storage when the host page provides one (window.claude), otherwise this browser's localStorage.
const LS = 'gtolab:';
export const local = {
  get(k, d) { try { const v = localStorage.getItem(LS + k); return v ? JSON.parse(v) : d; } catch { return d; } },
  // false when nothing was saved: storage is full or unavailable
  set(k, v) { try { localStorage.setItem(LS + k, JSON.stringify(v)); return true; } catch { return false; } },
  remove(k) { try { localStorage.removeItem(LS + k); } catch { /* storage unavailable */ } },
  keys(prefix) { try { return Object.keys(localStorage).filter(k => k.startsWith(LS + prefix)).map(k => k.slice(LS.length)); } catch { return []; } },
};

let ctxP = null;
function ctx() {
  ctxP ??= (async () => {
    try {
      if (!window.claude?.use) return null;
      const timeout = new Promise(r => setTimeout(() => r(null), 8000));
      const got = await Promise.race([Promise.all([window.claude.use('db'), window.claude.use('user')]), timeout]);
      if (!got) return null;
      const [db, user] = got;
      if (!db || !user) return null;
      const id = await user.id();
      if (!id) return null;
      const prefs = db.doc('data/users/' + id + '/prefs');
      return { db, prefs, spots: prefs.collection('spots') };
    } catch { return null; }
  })();
  return ctxP;
}
export async function cloudAvailable() { return !!(await ctx()); }

// ---- preferences (open charts) ----
export async function loadPrefs() {
  const c = await ctx();
  if (!c) return null;
  try {
    const snap = await c.prefs.get();
    return snap.exists ? { ...snap.data() } : {};
  } catch { return null; }
}
let prefsQueue = Promise.resolve(), prefsPending = null;
export function savePrefs(data) {
  prefsPending = data;
  prefsQueue = prefsQueue.then(async () => {
    if (!prefsPending) return;
    const d = prefsPending; prefsPending = null;
    const c = await ctx();
    if (!c) return;
    try { await c.prefs.set(d); } catch { /* kept in this browser */ }
  });
  return prefsQueue;
}

// ---- saved solver spots ----
export async function listSpots() {
  const c = await ctx();
  if (!c) return { where: 'browser', spots: local.get('spots', []) };
  try {
    const snap = await c.spots.orderBy('created', 'desc').limit(200).get();
    return { where: 'cloud', spots: snap.docs.map(d => ({ id: d.id, ...d.data() })) };
  } catch { return { where: 'browser', spots: local.get('spots', []) }; }
}
export async function addSpot(spot) {
  const rec = { ...spot, created: Date.now() };
  const c = await ctx();
  if (c) {
    try { const ref = c.spots.doc(); await ref.set(rec); return { id: ref.id, ...rec }; }
    catch (e) { if (e?.code === 'quota_exceeded') throw new Error('Your saved spots are full. Delete a few first.'); }
  }
  const id = 's' + Date.now().toString(36);
  local.set('spots', [{ id, ...rec }, ...local.get('spots', [])].slice(0, 200));
  return { id, ...rec };
}
export async function deleteSpot(id) {
  const c = await ctx();
  if (c) { try { await c.spots.doc(id).delete(); } catch { /* fall through */ } }
  local.set('spots', local.get('spots', []).filter(s => s.id !== id));
}
