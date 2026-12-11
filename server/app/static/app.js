// Potwierdzenia, przeciąganie plików i pasek postępu wysyłki (bez skryptów inline — CSP).
document.querySelectorAll("form[data-confirm]").forEach((form) => {
  form.addEventListener("submit", (e) => {
    if (!confirm(form.dataset.confirm)) e.preventDefault();
  });
});

// Wysyłka plików i całych folderów (struktura katalogów zostaje zachowana)
const SKIP = new Set([".ds_store", "thumbs.db", "desktop.ini"]);

function readAllEntries(reader) {
  return new Promise((resolve) => {
    const out = [];
    const next = () => reader.readEntries((batch) => {
      if (!batch.length) return resolve(out);
      out.push(...batch); next();
    }, () => resolve(out));
    next();
  });
}

async function walkEntry(entry, dir, out) {
  if (entry.isFile) {
    const file = await new Promise((res) => entry.file(res, () => res(null)));
    if (file && !SKIP.has(file.name.toLowerCase())) out.push({ file, dir });
  } else if (entry.isDirectory) {
    const sub = dir ? `${dir}/${entry.name}` : entry.name;
    for (const child of await readAllEntries(entry.createReader())) await walkEntry(child, sub, out);
  }
}

document.querySelectorAll("form[data-upload]").forEach((form) => {
  const drop = form.querySelector(".drop");
  const input = drop.querySelector("input[type=file]");
  const folderInput = form.querySelector("[data-folder-input]");
  const label = drop.querySelector("span");
  const summary = form.querySelector("[data-pick-summary]");
  const bar = form.querySelector("progress");
  const button = form.querySelector("button.primary") || form.querySelector("button");
  const buttonText = button.textContent;
  let picked = [];

  const describe = () => {
    const dirs = new Set(picked.filter((p) => p.dir).map((p) => p.dir.split("/")[0]));
    const size = picked.reduce((n, p) => n + p.file.size, 0);
    const mb = size > 1073741824 ? `${(size / 1073741824).toFixed(1)} GB` : `${(size / 1048576).toFixed(1)} MB`;
    const text = !picked.length ? "" : picked.length === 1 && !dirs.size ? picked[0].file.name
      : `Wybrano ${picked.length} plików${dirs.size ? ` z ${dirs.size} ${dirs.size === 1 ? "folderu" : "folderów"}` : ""} · ${mb}`;
    label.textContent = text || "Przeciągnij pliki lub całe foldery albo kliknij, aby wybrać pliki";
    if (summary) summary.textContent = text;
    input.required = !picked.length;
  };
  const setPicked = (list) => { picked = list.filter((p) => !SKIP.has(p.file.name.toLowerCase())); describe(); };

  input.addEventListener("change", () => setPicked(Array.from(input.files).map((file) => ({ file, dir: "" }))));
  if (folderInput) folderInput.addEventListener("change", () => setPicked(Array.from(folderInput.files).map((file) => {
    const parts = (file.webkitRelativePath || file.name).split("/");
    parts.pop();
    return { file, dir: parts.join("/") };
  })));
  ["dragenter", "dragover"].forEach((ev) =>
    drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("over"); }));
  ["dragleave", "drop"].forEach((ev) =>
    drop.addEventListener(ev, () => drop.classList.remove("over")));
  drop.addEventListener("drop", async (e) => {
    e.preventDefault();
    const items = Array.from(e.dataTransfer.items || []);
    if (items.length && items[0].webkitGetAsEntry) {
      label.textContent = "Odczytuję foldery…";
      const entries = items.map((i) => i.webkitGetAsEntry()).filter(Boolean);
      const out = [];
      for (const entry of entries) await walkEntry(entry, "", out);
      setPicked(out);
    } else {
      // starsze przeglądarki: same pliki (foldery mają rozmiar 0 i pusty typ — pomijamy)
      setPicked(Array.from(e.dataTransfer.files).filter((f) => f.size > 0 || f.type).map((file) => ({ file, dir: "" })));
    }
  });

  form.addEventListener("submit", async (e) => {
    if (!window.fetch || !window.Blob) return;
    if (!picked.length && input.files.length) setPicked(Array.from(input.files).map((file) => ({ file, dir: "" })));
    if (!picked.length) { e.preventDefault(); alert("Wybierz pliki albo folder."); return; }
    e.preventDefault();
    if (form.dataset.dest) { await bigUpload(form, picked, button, buttonText, bar); return; }
    const csrf = form.querySelector("input[name=csrf]").value;
    const total = picked.reduce((n, p) => n + p.file.size, 0) || 1;
    let done = 0;
    bar.hidden = false;
    button.disabled = true;
    const show = (i, extra) => {
      bar.value = Math.floor((done / total) * 100);
      button.textContent = `Wysyłanie ${i + 1}/${picked.length}… ${bar.value}%${extra || ""}`;
    };
    try {
      const ids = [];
      for (let i = 0; i < picked.length; i++) {
        ids.push(await sendChunked(picked[i].file, csrf, (sent) => { done += sent; show(i); },
                                   (msg) => show(i, msg), picked[i].dir));
      }
      const data = new FormData(form);
      data.delete("files");
      ids.forEach((id) => data.append("upload_ids", id));
      const res = await fetch(form.action, {
        method: "POST", body: data, credentials: "same-origin", headers: { "X-Requested-With": "fetch" },
      });
      if (!res.ok) throw new Error(await errorText(res));
      const next = await res.json().catch(() => ({}));
      goTo(next.redirect);
    } catch (err) {
      alert(err.message || "Wysyłka nie powiodła się.");
      button.disabled = false;
      button.textContent = buttonText;
      bar.hidden = true;
    }
  });
});

// ---------------------------------------------------------------- duże wysyłki (zapis na bieżąco, kilka plików naraz)
const PARALLEL = 3;

function human(bytes) {
  const u = ["B", "KB", "MB", "GB", "TB"]; let i = 0, v = bytes;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i += 1; }
  return `${v.toFixed(i ? 1 : 0)} ${u[i]}`;
}
function duration(sec) {
  if (!isFinite(sec) || sec <= 0) return "";
  const h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60);
  return h ? `${h} godz. ${m} min` : m ? `${m} min` : "< 1 min";
}

// Jeden plik: rozpoczęcie (albo „już jest”), kawałki z ponawianiem; serwer zapisuje plik po ostatnim kawałku.
async function uploadOne(item, dest, csrf, onBytes, onWait) {
  const headers = { "X-CSRF-Token": csrf, "Content-Type": "application/json" };
  let init;
  for (let attempt = 0; ; attempt++) {
    try {
      init = await fetch("/api/uploads", { method: "POST", credentials: "same-origin", headers,
        body: JSON.stringify({ name: item.file.name, size: item.file.size, dir: item.dir || "", mtime: item.file.lastModified, dest }) });
      if (init.status >= 500 || init.status === 429) throw new TypeError("server");
      break;
    } catch (err) {
      if (!(err instanceof TypeError) || attempt >= 20) throw err;
      onWait(Math.min(30, 2 ** Math.min(attempt + 1, 5)));
      await sleep(Math.min(30, 2 ** Math.min(attempt + 1, 5)) * 1000);
    }
  }
  if (!init.ok) throw new Error(await errorText(init));
  const up = await init.json();
  if (up.status === "exists") { onBytes(item.file.size); return "skipped"; }
  if (up.status === "stored") return "stored";
  let offset = up.received || 0, failures = 0;
  while (offset < item.file.size) {
    const end = Math.min(offset + up.chunk_size, item.file.size);
    try {
      const res = await fetch(`/api/uploads/${up.id}?offset=${offset}`, { method: "PUT", credentials: "same-origin",
        headers: { "X-CSRF-Token": csrf, "Content-Type": "application/octet-stream" }, body: item.file.slice(offset, end) });
      if (res.status === 409) {
        const info = await res.json();
        if (typeof info.received === "number") { onBytes(info.received - offset); offset = info.received; continue; }
      }
      if (res.status >= 500 || res.status === 429) throw new TypeError("server");
      if (!res.ok) throw new Error(await errorText(res));
      const info = await res.json();
      onBytes(info.received - offset);
      offset = info.received;
      failures = 0;
      if (info.status === "stored") return "stored";
    } catch (err) {
      if (!(err instanceof TypeError)) throw err;
      failures += 1;
      if (failures > 40) throw new Error("brak połączenia z serwerem");
      const wait = Math.min(30, 2 ** Math.min(failures, 5));
      onWait(wait);
      await sleep(wait * 1000);
      try {
        const st = await fetch(`/api/uploads/${up.id}`, { credentials: "same-origin", headers: { "X-CSRF-Token": csrf } });
        if (st.ok) { const info = await st.json(); onBytes(info.received - offset); offset = info.received; }
      } catch (_) { /* nadal offline */ }
    }
  }
  return "stored";
}

async function bigUpload(form, picked, button, buttonText, bar) {
  const csrf = form.querySelector("input[name=csrf]").value;
  const statusBox = form.querySelector("[data-upload-status]");
  const dest = JSON.parse(form.dataset.dest);
  const note = form.querySelector("textarea[name=note]");
  const review = form.querySelector("input[name=review]");
  dest.note = note ? note.value : "";
  dest.review = !!(review && review.checked);
  const items = picked.slice().sort((a, b) => a.file.size - b.file.size); // najpierw małe — szybko widać postęp
  const total = items.reduce((n, p) => n + p.file.size, 0) || 1;
  let sent = 0, stored = 0, skipped = 0, next = 0, waiting = "";
  const failed = [], names = [];
  const t0 = Date.now();
  let lock = null;
  try { if (navigator.wakeLock) lock = await navigator.wakeLock.request("screen"); } catch (_) { /* brak zgody */ }
  const guard = (e) => { e.preventDefault(); e.returnValue = ""; };
  window.addEventListener("beforeunload", guard);
  bar.hidden = false; statusBox.hidden = false; button.disabled = true;
  const render = () => {
    const done = stored + skipped + failed.length;
    const secs = (Date.now() - t0) / 1000;
    const speed = sent / Math.max(secs, 1);
    bar.value = Math.floor((sent / total) * 100);
    button.textContent = `Wysyłanie… ${bar.value}%`;
    statusBox.innerHTML = "";
    const line = (html) => { const d = document.createElement("div"); d.innerHTML = html; statusBox.append(d); };
    line(`Pliki: <b>${done} / ${items.length}</b> · <b>${human(sent)}</b> z ${human(total)}${speed > 0 ? ` · ${human(speed)}/s` : ""}${speed > 0 && sent < total ? ` · zostało ok. ${duration((total - sent) / speed)}` : ""}`);
    if (skipped) line(`Pominięte (już były na serwerze): <b>${skipped}</b>`);
    if (failed.length) line(`<span class="err">Nie udało się: <b>${failed.length}</b> — wyślesz je ponownie, przeciągając folder jeszcze raz</span>`);
    if (waiting) line(`<span class="err">${waiting}</span>`);
    line("Nie zamykaj tej karty. Wysłane pliki są już zapisane — po przerwaniu wystarczy wysłać folder ponownie.");
  };
  const tick = setInterval(render, 1000);
  async function worker() {
    while (next < items.length) {
      const item = items[next++];
      const before = sent;
      try {
        const r = await uploadOne(item, dest, csrf, (b) => { sent += b; waiting = ""; },
          (w) => { waiting = `Brak połączenia — ponawiam za ${w} s…`; });
        if (r === "skipped") skipped += 1; else { stored += 1; if (names.length < 20) names.push(item.file.name); }
      } catch (err) {
        sent = before + item.file.size; // nie blokuj paska postępu
        failed.push(`${item.dir ? item.dir + "/" : ""}${item.file.name}`);
      }
    }
  }
  try {
    await Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, worker));
    render();
    const res = await fetch("/api/uploads/finish", { method: "POST", credentials: "same-origin",
      headers: { "X-CSRF-Token": csrf, "Content-Type": "application/json" },
      body: JSON.stringify({ dest, stored, skipped, failed, names }) });
    window.removeEventListener("beforeunload", guard);
    const next2 = res.ok ? await res.json() : {};
    goTo(next2.redirect);
  } catch (err) {
    window.removeEventListener("beforeunload", guard);
    alert(err.message || "Wysyłka nie powiodła się.");
    button.disabled = false; button.textContent = buttonText;
  } finally {
    clearInterval(tick);
    if (lock) lock.release().catch(() => {});
  }
}

// Wskaźnik połączenia: sieć biurowa (prosto do NAS) albo internet
document.querySelectorAll("[data-connection]").forEach(async (el) => {
  try {
    const r = await fetch("/api/connection", { credentials: "same-origin" });
    const { lan } = await r.json();
    el.classList.add(lan ? "lan" : "net");
    el.textContent = lan ? "⚡ Sieć biurowa — pełna prędkość" : "🌐 Przez internet";
  } catch (_) { el.remove(); }
});

// Import z NAS: lista folderów w bsk-dane/import i postęp importu
document.querySelectorAll("[data-import]").forEach((box) => {
  const list = box.querySelector("[data-import-list]");
  const start = box.querySelector("[data-import-start]");
  const jobBox = box.querySelector("[data-import-job]");
  let timer = null;
  function renderList(entries, running) {
    list.replaceChildren();
    if (!entries.length) {
      const p = document.createElement("span");
      p.className = "muted small";
      p.textContent = "Folder import jest pusty — skopiuj do niego pliki przez sieć (Eksplorator Windows).";
      list.append(p);
    }
    entries.forEach((e) => {
      const l = document.createElement("label");
      const cb = document.createElement("input");
      cb.type = "checkbox"; cb.name = "names"; cb.value = e.name;
      cb.addEventListener("change", () => { start.disabled = running || !list.querySelector("input:checked"); });
      const icon = document.createElement("span"); icon.textContent = e.dir ? "📁" : "📄";
      const name = document.createElement("span"); name.textContent = e.name;
      const meta = document.createElement("span"); meta.className = "meta"; meta.textContent = `${e.files} plików · ${human(e.size)}`;
      l.append(cb, icon, name, meta);
      list.append(l);
    });
    start.disabled = running || !list.querySelector("input:checked");
  }
  function renderJob(job, running) {
    if (!job) { jobBox.hidden = true; return; }
    jobBox.hidden = false;
    const pct = job.total_bytes ? Math.floor((job.done_bytes / job.total_bytes) * 100) : (job.status === "done" ? 100 : 0);
    box.querySelector("[data-job-bar]").value = pct;
    box.querySelector("[data-job-title]").textContent = job.status === "running" ? `Import trwa… ${pct}%`
      : job.status === "done" ? "Import zakończony ✓" : "Import przerwany — błąd";
    box.querySelector("[data-job-detail]").textContent =
      `${job.done_files} / ${job.total_files} plików · ${human(job.done_bytes)} z ${human(job.total_bytes)}${job.skipped ? ` · pominięto ${job.skipped}` : ""}`;
    box.querySelector("[data-job-current]").textContent = job.status === "error" ? job.error : (job.current || "");
  }
  async function refresh() {
    try {
      const r = await fetch("/api/import", { credentials: "same-origin" });
      if (!r.ok) return;
      const data = await r.json();
      if (!list.querySelector("input:checked")) renderList(data.entries, data.running);
      renderJob(data.job, data.running);
      clearTimeout(timer);
      if (data.running) timer = setTimeout(refresh, 2000);
    } catch (_) { /* spróbujemy przy następnym odświeżeniu */ }
  }
  box.querySelector("[data-import-refresh]").addEventListener("click", () => { list.querySelectorAll("input").forEach((c) => { c.checked = false; }); refresh(); });
  refresh();
});

// Przejście po wysyłce. Ten sam adres z innym „#” nie przeładowałby strony — wtedy przeładuj ręcznie.
function goTo(url) {
  const target = new URL(url || window.location.href, window.location.href);
  if (target.pathname + target.search === window.location.pathname + window.location.search) {
    if (target.hash) history.replaceState(null, "", target.hash);
    window.location.reload();
  } else {
    window.location.assign(target.href);
  }
}

async function errorText(res) {
  try { return (await res.json()).detail || `Błąd ${res.status}`; } catch (_) { return `Błąd ${res.status}`; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Wysyła plik w kawałkach (~50 MB). Po zerwaniu połączenia ponawia i wznawia od miejsca przerwania.
async function sendChunked(file, csrf, onProgress, onStatus, dir) {
  const headers = { "X-CSRF-Token": csrf, "Content-Type": "application/json" };
  const init = await fetch("/api/uploads", {
    method: "POST", credentials: "same-origin", headers,
    body: JSON.stringify({ name: file.name, size: file.size, dir: dir || "" }),
  });
  if (!init.ok) throw new Error(await errorText(init));
  const up = await init.json();
  let offset = up.received || 0;
  let failures = 0;
  while (offset < file.size) {
    const end = Math.min(offset + up.chunk_size, file.size);
    try {
      const res = await fetch(`/api/uploads/${up.id}?offset=${offset}`, {
        method: "PUT", credentials: "same-origin",
        headers: { "X-CSRF-Token": csrf, "Content-Type": "application/octet-stream" },
        body: file.slice(offset, end),
      });
      if (res.status === 409) {
        const info = await res.json();
        if (typeof info.received === "number") { onProgress(info.received - offset); offset = info.received; continue; }
      }
      if (!res.ok) {
        if (res.status >= 500 || res.status === 429) throw new TypeError("server");
        throw new Error(await errorText(res));
      }
      const info = await res.json();
      onProgress(info.received - offset);
      offset = info.received;
      failures = 0;
    } catch (err) {
      if (!(err instanceof TypeError)) throw err; // błąd z serwera z komunikatem — nie ponawiamy
      failures += 1;
      if (failures > 30) throw new Error("Brak połączenia z serwerem. Spróbuj ponownie później.");
      const wait = Math.min(30, 2 ** Math.min(failures, 5));
      onStatus(` — brak połączenia, ponawiam za ${wait} s`);
      await sleep(wait * 1000);
      try { // dowiedz się, ile serwer już ma
        const st = await fetch(`/api/uploads/${up.id}`, { credentials: "same-origin", headers: { "X-CSRF-Token": csrf } });
        if (st.ok) { const info = await st.json(); onProgress(info.received - offset); offset = info.received; }
      } catch (_) { /* nadal offline */ }
    }
  }
  return up.id;
}

// Kopiowanie linków do schowka
document.querySelectorAll("[data-copy]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const input = btn.parentElement.querySelector("[data-copy-source]");
    input.select();
    try { await navigator.clipboard.writeText(input.value); } catch (_) { document.execCommand("copy"); }
    btn.textContent = "Skopiowano";
    setTimeout(() => { btn.textContent = "Kopiuj"; }, 2000);
  });
});

// Zakładki filtrujące listę plików (Wszystkie / od klienta / od BSK Media)
document.querySelectorAll("[data-filter-tabs]").forEach((tabs) => {
  const box = tabs.closest(".card");
  tabs.querySelectorAll("button").forEach((btn) => {
    btn.addEventListener("click", () => {
      tabs.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b === btn));
      box.querySelectorAll("table[data-filterable] tbody tr, [data-file]").forEach((el) => {
        el.hidden = btn.dataset.f !== "all" && el.dataset.from !== btn.dataset.f;
      });
    });
  });
});

// Wątek wiadomości zaczyna się od najnowszej
document.querySelectorAll("[data-scroll-end]").forEach((el) => { el.scrollTop = el.scrollHeight; });

// Zamknij menu boczne na telefonie po wyborze pozycji
document.querySelectorAll(".sidebar a").forEach((a) => a.addEventListener("click", () => {
  const t = document.getElementById("nav-toggle");
  if (t) t.checked = false;
}));

// ---------------------------------------------------------------- wiadomości na żywo
const baseTitle = document.title;
let audioCtx = null;
document.addEventListener("pointerdown", () => {
  // przeglądarki pozwalają odtwarzać dźwięk dopiero po interakcji użytkownika
  if (!audioCtx && window.AudioContext) audioCtx = new AudioContext();
}, { once: true });

function ding() {
  if (!audioCtx) return;
  const t = audioCtx.currentTime;
  [880, 1320].forEach((f, i) => {
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.frequency.value = f; o.type = "sine";
    g.gain.setValueAtTime(0.0001, t + i * 0.12);
    g.gain.exponentialRampToValueAtTime(0.18, t + i * 0.12 + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.12 + 0.25);
    o.connect(g).connect(audioCtx.destination);
    o.start(t + i * 0.12); o.stop(t + i * 0.12 + 0.3);
  });
}

function desktopNotify(msg) {
  if (!("Notification" in window) || Notification.permission !== "granted" || !document.hidden) return;
  const n = new Notification(`Wiadomość od ${msg.author}`, { body: msg.body.slice(0, 140), tag: "bsk-thread" });
  n.onclick = () => { window.focus(); n.close(); };
}

function setBadges(count) {
  document.querySelectorAll("[data-unread-badge]").forEach((b) => {
    b.textContent = count;
    b.hidden = !count;
  });
  document.title = count ? `(${count}) ${baseTitle}` : baseTitle;
}

function renderMessage(m) {
  const wrap = document.createElement("div");
  wrap.className = "msg fresh" + (m.mine ? " mine" : "");
  wrap.id = `m-${m.id}`;
  wrap.dataset.msgId = m.id;
  wrap.dataset.msgAuthor = m.author;
  wrap.dataset.msgSnippet = m.body.slice(0, 160);
  const av = document.createElement("span");
  av.className = "avatar" + (m.agency ? " agency" : "");
  av.textContent = m.initials;
  const bubble = document.createElement("div");
  bubble.className = "bubble";
  const meta = document.createElement("div");
  meta.className = "meta";
  meta.textContent = `${m.author}${m.agency ? " · BSK Media" : ""} · ${m.time}`;
  bubble.append(meta);
  if (m.reply) {
    const q = document.createElement("a");
    q.className = "quote";
    q.href = `#m-${m.reply.id}`;
    q.dataset.quote = m.reply.id;
    const who = document.createElement("b");
    who.textContent = m.reply.author;
    const txt = document.createElement("span");
    txt.textContent = m.reply.body + (m.reply.body.length >= 160 ? "…" : "");
    q.append(who, txt);
    bubble.append(q);
  }
  const body = document.createElement("div");
  body.className = "body";
  body.textContent = m.body;
  bubble.append(body);
  const reply = document.createElement("button");
  reply.type = "button";
  reply.className = "reply-btn";
  reply.dataset.reply = "";
  reply.title = "Odpowiedz na tę wiadomość";
  reply.textContent = "↩";
  wrap.append(av, bubble, reply);
  return wrap;
}

document.querySelectorAll("[data-thread]").forEach((thread) => {
  const clientId = thread.dataset.thread;
  let last = Number(thread.dataset.last || 0);
  let busy = false;

  async function poll() {
    if (busy) return;
    busy = true;
    try {
      const res = await fetch(`/api/thread/${clientId}?after=${last}&visible=${document.hidden ? 0 : 1}`,
                              { credentials: "same-origin" });
      if (!res.ok) return;
      const data = await res.json();
      if (data.messages.length) {
        const nearBottom = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 80;
        const empty = thread.querySelector("[data-empty]");
        if (empty) empty.remove();
        data.messages.forEach((m) => {
          thread.append(renderMessage(m));
          last = Math.max(last, m.id);
          if (!m.mine) { ding(); desktopNotify(m); }
        });
        if (nearBottom || data.messages.some((m) => m.mine)) thread.scrollTop = thread.scrollHeight;
      }
      setBadges(data.unread);
    } catch (_) { /* chwilowy brak sieci — spróbujemy za chwilę */ } finally { busy = false; }
  }
  setInterval(poll, 4000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) poll(); });

  const composer = thread.parentElement.querySelector("[data-live-composer]");
  // odpowiedź na konkretną wiadomość (jak w Messengerze)
  const replyTo = composer && composer.querySelector("[data-reply-to]");
  const preview = composer && composer.querySelector("[data-reply-preview]");
  function clearReply() {
    if (!replyTo) return;
    replyTo.value = "";
    preview.hidden = true;
  }
  thread.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-reply]");
    if (btn && replyTo) {
      const msg = btn.closest("[data-msg-id]");
      replyTo.value = msg.dataset.msgId;
      preview.querySelector("[data-reply-author]").textContent = msg.dataset.msgAuthor;
      const snip = msg.dataset.msgSnippet || "";
      preview.querySelector("[data-reply-snippet]").textContent = `„${snip.slice(0, 90)}${snip.length > 90 ? "…" : ""}”`;
      preview.hidden = false;
      composer.querySelector("textarea").focus();
      return;
    }
    const quote = e.target.closest("[data-quote]");
    if (quote) {
      e.preventDefault();
      const target = document.getElementById(`m-${quote.dataset.quote}`);
      if (target) {
        target.scrollIntoView({ behavior: "smooth", block: "center" });
        target.classList.remove("flash-msg");
        void target.offsetWidth;
        target.classList.add("flash-msg");
      }
    }
  });
  if (preview) preview.querySelector("[data-reply-cancel]").addEventListener("click", clearReply);
  if (composer && window.fetch) {
    const area = composer.querySelector("textarea");
    area.addEventListener("keydown", (e) => { if (e.key === "Escape") clearReply(); });
    area.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) composer.requestSubmit();
    });
    composer.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!area.value.trim()) return;
      const btn = composer.querySelector("button");
      btn.disabled = true;
      try {
        const res = await fetch(composer.action, {
          method: "POST", body: new FormData(composer), credentials: "same-origin",
          headers: { "X-Requested-With": "fetch" },
        });
        if (!res.ok) throw new Error();
        area.value = "";
        clearReply();
        await poll();
      } catch (_) {
        alert("Nie udało się wysłać wiadomości — sprawdź połączenie i spróbuj ponownie.");
      } finally { btn.disabled = false; area.focus(); }
    });
  }
});

// Przycisk „Włącz powiadomienia” (powiadomienia systemowe przeglądarki)
document.querySelectorAll("[data-notify-enable]").forEach((btn) => {
  if (!("Notification" in window) || Notification.permission !== "default") return;
  btn.hidden = false;
  btn.addEventListener("click", async () => {
    const p = await Notification.requestPermission();
    btn.hidden = p !== "default";
    if (p === "granted") new Notification("Powiadomienia włączone", { body: "Damy znać o nowych wiadomościach." });
  });
});

// Licznik nieprzeczytanych na pozostałych stronach (co 30 s)
if (document.querySelector("[data-unread-poll]") && !document.querySelector("[data-thread]")) {
  let known = Number(document.querySelector("[data-unread-poll]").dataset.unread || 0);
  setBadges(known);
  setInterval(async () => {
    try {
      const res = await fetch("/api/unread", { credentials: "same-origin" });
      if (!res.ok) return;
      const { unread } = await res.json();
      if (unread > known) ding();
      known = unread;
      setBadges(unread);
    } catch (_) { /* offline */ }
  }, 30000);
}

// ---------------------------------------------------------------- galeria: widok, miniatury, podgląd
// Miniatury powstają w tle: 202 = jeszcze w kolejce (spróbuj za chwilę), 404 = brak podglądu (zostaje ikona).
function thumbStatus(url) {
  return fetch(url, { credentials: "same-origin", cache: "no-store" }).then((r) => r.status).catch(() => 0);
}
function retryUrl(url, n) {
  const u = new URL(url, location.href);
  u.searchParams.set("r", n);
  return u.toString();
}
document.querySelectorAll("img[data-fallback]").forEach((img) => {
  let tries = 0;
  const failed = async () => {
    img.classList.add("thumb-wait");
    if (tries < 40 && (await thumbStatus(img.src)) === 202) {
      tries += 1;
      setTimeout(() => { img.src = retryUrl(img.src, tries); }, Math.min(30000, 1500 + tries * 1500));
    } else img.remove(); // brak miniatury -> zostaje ikona typu pliku
  };
  img.addEventListener("load", () => img.classList.remove("thumb-wait"));
  img.addEventListener("error", failed);
  if (img.complete && img.naturalWidth === 0) failed();
});

// „Przenieś do…” przy pliku: lista katalogów kopiowana dopiero po otwarciu menu (setki plików = lekka strona)
document.addEventListener("toggle", (e) => {
  const menu = e.target;
  if (!(menu instanceof HTMLDetailsElement) || !menu.open) return;
  const source = document.querySelector("[data-folder-source]");
  menu.querySelectorAll("select[data-folder-select]:not([data-filled])").forEach((sel) => {
    if (source) sel.innerHTML = source.innerHTML;
    sel.value = sel.dataset.current || "";
    sel.dataset.filled = "1";
  });
}, true);

document.querySelectorAll("[data-browser]").forEach((browser) => {
  const tabs = browser.querySelector("[data-view-tabs]");
  const apply = (v) => {
    browser.classList.toggle("as-list", v === "list");
    tabs && tabs.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.v === v));
  };
  apply(localStorage.getItem("bsk-view") || "grid");
  tabs && tabs.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
    localStorage.setItem("bsk-view", b.dataset.v);
    apply(b.dataset.v);
  }));
});

// zamykanie menu „⋯” po kliknięciu obok
document.addEventListener("click", (e) => {
  document.querySelectorAll("details.menu[open], details.pop[open]").forEach((d) => {
    if (!d.contains(e.target)) d.open = false;
  });
});

(function lightbox() {
  const lb = document.querySelector("[data-lightbox]");
  if (!lb) return;
  const stage = lb.querySelector("[data-lb-stage]");
  const strip = lb.querySelector("[data-lb-strip]");
  const side = lb.querySelector("[data-lb-side]");
  const $ = (s) => lb.querySelector(s);
  const csrfInput = document.querySelector("input[name=csrf]");
  const csrf = csrfInput ? csrfInput.value : "";
  let items = [], idx = 0, review = null, pinMode = false, pending = null, canvas = null, changed = false;

  const visibleCards = () => Array.from(document.querySelectorAll("[data-gallery] [data-file]")).filter((c) => !c.hidden);

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function imageCanvas(src, alt) {
    const wrap = el("div", "lb-canvas");
    const img = new Image();
    img.alt = alt; img.src = src;
    let tries = 0;
    img.addEventListener("error", async () => {
      if (tries < 30 && (await thumbStatus(src)) === 202 && wrap.isConnected) {
        tries += 1; // podgląd jeszcze się tworzy — za chwilę spróbuj ponownie
        wrap.classList.add("lb-wait");
        setTimeout(() => { if (wrap.isConnected) img.src = retryUrl(src, tries); }, 2000);
        return;
      }
      if (wrap.isConnected) wrap.replaceWith(placeholder(items[idx].dataset, "Nie udało się wczytać podglądu."));
    });
    img.addEventListener("load", () => wrap.classList.remove("lb-wait"));
    img.addEventListener("load", drawPins);
    wrap.append(img);
    wrap.addEventListener("click", (e) => {
      if (!pinMode) return;
      const r = img.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
      if (x < 0 || x > 1 || y < 0 || y > 1) return;
      pending = { x, y };
      drawPins();
      $("[data-lb-text]").focus();
    });
    canvas = wrap;
    return wrap;
  }

  function media(d) {
    canvas = null;
    const kind = d.kind;
    if (kind === "image" && d.preview) return imageCanvas(d.preview, d.name);
    if (pinMode && d.preview) return imageCanvas(d.preview, d.name);
    if (kind === "video" && d.view) {
      const v = el("video");
      v.src = d.view; v.controls = true; v.autoplay = true; v.playsInline = true;
      if (d.preview) v.poster = d.preview;
      return v;
    }
    if (kind === "audio" && d.view) { const a = el("audio"); a.src = d.view; a.controls = true; a.autoplay = true; return a; }
    if (kind === "pdf" && d.view) { const f = el("iframe"); f.src = d.view; f.title = d.name; return f; }
    if (d.preview) return imageCanvas(d.preview, d.name);
    return placeholder(d, "Podgląd niedostępny dla tego typu pliku.");
  }

  function placeholder(d, text) {
    const box = el("div", "lb-empty");
    const card = document.querySelector(`[data-file][data-id="${d.id}"] .gicon`);
    if (card) box.append(card.cloneNode(true));
    const a = el("a", "lb-btn", "Pobierz plik");
    a.href = d.download;
    box.append(el("div", "", text), a);
    return box;
  }

  function drawPins() {
    if (!canvas) return;
    canvas.querySelectorAll(".lb-pin").forEach((p) => p.remove());
    canvas.classList.toggle("pinning", pinMode);
    const pins = review ? review.comments.filter((c) => c.x !== null && !c.old) : [];
    pins.forEach((c) => {
      const pin = el("button", "lb-pin" + (c.resolved ? " resolved" : ""));
      pin.type = "button";
      pin.style.left = `${c.x * 100}%`; pin.style.top = `${c.y * 100}%`;
      pin.title = `${c.author}: ${c.body}`;
      pin.append(el("span", "", String(c.n)));
      pin.addEventListener("click", (e) => { e.stopPropagation(); focusComment(c.id); });
      canvas.append(pin);
    });
    if (pending) {
      const pin = el("span", "lb-pin temp");
      pin.style.left = `${pending.x * 100}%`; pin.style.top = `${pending.y * 100}%`;
      pin.append(el("span", "", "+"));
      canvas.append(pin);
    }
  }

  function focusComment(id) {
    const row = side.querySelector(`[data-comment="${id}"]`);
    if (!row) return;
    lb.classList.add("side-open");
    row.scrollIntoView({ block: "center", behavior: "smooth" });
    row.classList.add("flash");
    setTimeout(() => row.classList.remove("flash"), 1200);
  }

  async function api(url, body) {
    const res = await fetch(url, {
      method: body === undefined ? "GET" : "POST", credentials: "same-origin",
      headers: { "X-CSRF-Token": csrf, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) {
      let msg = "Nie udało się zapisać.";
      try { msg = (await res.json()).detail || msg; } catch (_) { /* bez treści */ }
      throw new Error(msg);
    }
    return res.json();
  }

  function renderSide() {
    const box = $("[data-lb-review]"), list = $("[data-lb-comments]");
    box.replaceChildren(); list.replaceChildren();
    if (!review) return;
    const labels = { review: "● Do akceptacji", approved: "✓ Zaakceptowane", changes: "✎ Poprawki" };
    const st = el("span", "lb-status " + (review.status || "none"), labels[review.status] || "Bez statusu akceptacji");
    box.append(st);
    if (review.by) box.append(el("div", "who", `${review.by} · ${review.at}`));
    const row = el("div", "row");
    const btn = (cls, text, status) => {
      const b = el("button", cls, text);
      b.type = "button";
      b.addEventListener("click", () => setStatus(status));
      return b;
    };
    if (review.is_admin) {
      if (review.status !== "review") row.append(btn("lb-neutral", "🔎 Wyślij do akceptacji", "review"));
      if (review.status) row.append(btn("lb-neutral", "Wyczyść status", ""));
    } else if (review.status) {
      if (review.status !== "approved") row.append(btn("lb-approve", "✓ Akceptuję", "approved"));
      if (review.status !== "changes") row.append(btn("lb-changes", "✎ Poprawki", "changes"));
    }
    if (row.children.length) box.append(row);

    const current = review.comments;
    if (!current.length) list.append(el("div", "none", "Brak komentarzy. Dodaj uwagę albo zaznacz miejsce na obrazie 📌"));
    current.forEach((c) => {
      const item = el("div", "lb-comment" + (c.resolved ? " resolved" : ""));
      item.dataset.comment = c.id;
      const n = el("span", "n" + (c.n ? "" : " general"), c.n ? String(c.n) : "•");
      if (c.n) n.addEventListener("click", () => { pending = null; drawPins(); });
      const b = el("div", "b");
      const meta = el("div", "meta", `${c.author}${c.agency ? " · BSK Media" : ""} · ${c.time}${c.old ? ` · wersja ${c.version}` : ""}`);
      if (c.can_resolve) {
        const r = el("button", "", c.resolved ? "Przywróć" : "Rozwiązane ✓");
        r.type = "button";
        r.addEventListener("click", async () => { review = await api(`/api/files/${items[idx].dataset.id}/comments/${c.id}/resolve`, {}); changed = true; renderSide(); drawPins(); });
        meta.append(r);
      }
      b.append(meta, el("div", "t", c.body));
      item.append(n, b);
      list.append(item);
    });
    list.scrollTop = list.scrollHeight;
    const toggle = $("[data-lb-side-toggle] span");
    if (toggle) toggle.textContent = `Komentarze${current.length ? ` (${current.length})` : ""}`;
  }

  async function setStatus(status) {
    try {
      review = await api(`/api/files/${items[idx].dataset.id}/status`, { status });
      changed = true;
      items[idx].dataset.review = status;
      renderSide();
    } catch (e) { alert(e.message); }
  }

  async function loadReview(id) {
    review = null; renderSide();
    if (!side) return;
    try { review = await api(`/api/files/${id}/review`); } catch (_) { review = null; }
    if (items[idx] && items[idx].dataset.id === id) { renderSide(); drawPins(); }
  }

  function setPinMode(on) {
    pinMode = on;
    pending = null;
    $("[data-lb-pin]").classList.toggle("on", on);
    $("[data-lb-pinhint]").hidden = !on;
    const d = items[idx].dataset;
    if (on && d.kind !== "image" && d.preview) stage.replaceChildren(media(d));
    if (!on && d.kind !== "image") stage.replaceChildren(media(d));
    drawPins();
  }

  function show(i) {
    idx = (i + items.length) % items.length;
    const d = items[idx].dataset;
    pinMode = false; pending = null;
    if (side) { $("[data-lb-pin]").classList.remove("on"); $("[data-lb-pinhint]").hidden = true; $("[data-lb-pin]").hidden = !d.preview; }
    stage.replaceChildren(media(d));
    $("[data-lb-name]").textContent = d.name;
    $("[data-lb-meta]").textContent = d.meta || "";
    $("[data-lb-count]").textContent = `${idx + 1} / ${items.length}`;
    $("[data-lb-download]").href = d.download;
    const edit = $("[data-lb-edit]");
    if (edit) { edit.hidden = !d.edit; if (d.edit) edit.href = d.edit; }
    lb.querySelectorAll(".lb-nav").forEach((b) => { b.hidden = items.length < 2; });
    strip.querySelectorAll("button").forEach((b, n) => b.classList.toggle("on", n === idx));
    const on = strip.children[idx];
    if (on) on.scrollIntoView({ block: "nearest", inline: "center" });
    [idx + 1, idx - 1].forEach((n) => { const x = items[(n + items.length) % items.length]; if (x && x.dataset.preview) new Image().src = x.dataset.preview; });
    loadReview(d.id);
  }

  function open(card) {
    items = visibleCards();
    strip.replaceChildren(...items.map((c, n) => {
      const b = el("button");
      b.type = "button"; b.title = c.dataset.name;
      if (c.dataset.thumb) { const im = new Image(); im.src = c.dataset.thumb; im.alt = ""; im.loading = "lazy"; b.append(im); }
      else b.textContent = c.dataset.ext;
      b.addEventListener("click", () => show(n));
      return b;
    }));
    lb.hidden = false;
    lb.classList.toggle("no-side", !side || !csrf);
    if (side) side.hidden = !csrf;
    document.body.classList.add("lb-open");
    show(items.indexOf(card));
  }

  function close() {
    lb.hidden = true;
    lb.classList.remove("side-open");
    stage.replaceChildren();
    document.body.classList.remove("lb-open");
    if (changed) { changed = false; window.location.reload(); } // odśwież statusy i liczniki w galerii
  }

  document.querySelectorAll("[data-gallery] [data-open]").forEach((btn) => {
    btn.addEventListener("click", () => open(btn.closest("[data-file]")));
  });
  $("[data-lb-close]").addEventListener("click", close);
  $("[data-lb-prev]").addEventListener("click", () => show(idx - 1));
  $("[data-lb-next]").addEventListener("click", () => show(idx + 1));
  lb.addEventListener("click", (e) => { if (e.target === lb || e.target === stage) close(); });
  document.addEventListener("keydown", (e) => {
    if (lb.hidden || e.target.tagName === "TEXTAREA") return;
    if (e.key === "Escape") close();
    else if (e.key === "ArrowRight") show(idx + 1);
    else if (e.key === "ArrowLeft") show(idx - 1);
  });
  let x0 = null;
  stage.addEventListener("touchstart", (e) => { x0 = e.touches[0].clientX; }, { passive: true });
  stage.addEventListener("touchend", (e) => {
    if (x0 === null || pinMode) return;
    const dx = e.changedTouches[0].clientX - x0;
    if (Math.abs(dx) > 50) show(idx + (dx < 0 ? 1 : -1));
    x0 = null;
  });

  if (side) {
    const toggle = $("[data-lb-side-toggle]");
    if (toggle) toggle.addEventListener("click", () => lb.classList.toggle("side-open"));
    $("[data-lb-pin]").addEventListener("click", () => setPinMode(!pinMode));
    const text = $("[data-lb-text]");
    text.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) $("[data-lb-compose]").requestSubmit(); });
    $("[data-lb-compose]").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!text.value.trim()) { text.focus(); return; }
      if (pinMode && !pending) { alert("Najpierw kliknij na obrazie miejsce, którego dotyczy komentarz."); return; }
      const body = { body: text.value.trim(), ...(pending || {}) };
      try {
        review = await api(`/api/files/${items[idx].dataset.id}/comments`, body);
        changed = true;
        text.value = "";
        pending = null;
        setPinMode(false);
        renderSide();
        drawPins();
      } catch (err) { alert(err.message); }
    });
  }
})();

// ---------------------------------------------------------------- aplikacja (PWA)
if ("serviceWorker" in navigator && window.isSecureContext) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => { /* bez SW działa jak zwykła strona */ });
  });
}
let installPrompt = null;
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  installPrompt = e;
  document.querySelectorAll("[data-install]").forEach((b) => { b.hidden = false; });
});
document.querySelectorAll("[data-install]").forEach((b) => b.addEventListener("click", async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice;
  installPrompt = null;
  document.querySelectorAll("[data-install]").forEach((x) => { x.hidden = true; });
}));

// Podgląd zdjęcia na stronie transferu (dla odbiorcy, bez logowania)
(function transferPreview() {
  const box = document.querySelector("[data-tpreview-box]");
  if (!box) return;
  const img = box.querySelector("img");
  document.querySelectorAll("[data-tpreview]").forEach((b) => b.addEventListener("click", () => {
    img.src = b.dataset.tpreview; box.hidden = false;
  }));
  const close = () => { box.hidden = true; img.removeAttribute("src"); };
  box.addEventListener("click", (e) => { if (e.target !== img) close(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
})();


// ---------------------------------------------------------------- zaznaczanie wielu plików
document.querySelectorAll("[data-browser]").forEach((browser) => {
  const bar = browser.querySelector("[data-bulkbar]");
  if (!bar) return;
  const boxes = () => Array.from(browser.querySelectorAll("[data-select]"));
  const count = bar.querySelector("[data-bulk-count]");
  const update = () => {
    const sel = boxes().filter((b) => b.checked);
    boxes().forEach((b) => b.closest("[data-file]").classList.toggle("selected", b.checked));
    const on = sel.length > 0 || browser.classList.contains("selecting");
    browser.classList.toggle("selecting", on);
    bar.hidden = !on;
    count.textContent = `${sel.length} ${sel.length === 1 ? "zaznaczony" : "zaznaczonych"}`;
  };
  boxes().forEach((b) => b.addEventListener("change", update));
  const toggle = browser.querySelector("[data-select-toggle]");
  if (toggle) toggle.addEventListener("click", () => { browser.classList.toggle("selecting"); update(); });
  bar.querySelector("[data-select-all]").addEventListener("click", () => {
    const visible = boxes().filter((b) => !b.closest("[data-file]").hidden);
    const all = visible.every((b) => b.checked);
    visible.forEach((b) => { b.checked = !all; });
    update();
  });
  bar.querySelector("[data-select-cancel]").addEventListener("click", () => {
    boxes().forEach((b) => { b.checked = false; });
    browser.classList.remove("selecting");
    update();
  });
  // w trybie zaznaczania kliknięcie miniatury zaznacza plik zamiast otwierać podgląd
  browser.querySelectorAll("[data-open]").forEach((btn) => btn.addEventListener("click", (e) => {
    if (!browser.classList.contains("selecting")) return;
    e.stopImmediatePropagation();
    const box = btn.closest("[data-file]").querySelector("[data-select]");
    box.checked = !box.checked;
    update();
  }, true));
  bar.addEventListener("submit", (e) => {
    const sel = boxes().filter((b) => b.checked);
    if (!sel.length) { e.preventDefault(); alert("Zaznacz pliki."); return; }
    if (e.submitter && e.submitter.value === "trash" && !confirm(`Przenieść do kosza ${sel.length} plików?`)) { e.preventDefault(); return; }
    bar.querySelectorAll("input[name=ids]").forEach((x) => x.remove());
    sel.forEach((b) => { const h = document.createElement("input"); h.type = "hidden"; h.name = "ids"; h.value = b.value; bar.append(h); });
  });
});

// ---------------------------------------------------------------- stan NAS: odświeżanie co 5 s bez przeładowania
document.querySelectorAll("[data-live]").forEach((box) => {
  const refresh = async () => {
    if (document.hidden) return;
    try {
      const res = await fetch(box.dataset.live, { credentials: "same-origin", cache: "no-store" });
      if (res.ok) box.innerHTML = await res.text();
    } catch (_) { /* chwilowy brak połączenia */ }
  };
  setInterval(refresh, 5000);
  document.querySelectorAll(".page-tabs a").forEach((a) => a.addEventListener("click", () => {
    document.querySelectorAll(".page-tabs a").forEach((x) => x.classList.toggle("on", x === a));
  }));
});

// kopiowanie gotowego e-maila (agent AI)
document.querySelectorAll("[data-copy-text]").forEach((btn) => btn.addEventListener("click", async () => {
  const form = btn.closest("form");
  const val = (name) => (form && form.querySelector(`[name=${name}]`) ? form.querySelector(`[name=${name}]`).value : "");
  const text = form ? `Do: ${val("to_email")}\nTemat: ${val("subject")}\n\n${val("body")}` : btn.dataset.copyText;
  try { await navigator.clipboard.writeText(text); } catch (_) { /* brak uprawnień do schowka */ }
  const old = btn.innerHTML;
  btn.textContent = "Skopiowano ✓";
  setTimeout(() => { btn.innerHTML = old; }, 1600);
}));

// „Wszystkie branże”: zaznacza / odznacza wszystkie pola danej grupy w formularzu
document.querySelectorAll("input[data-check-all]").forEach((all) => {
  const boxes = () => all.form.querySelectorAll(`input[type=checkbox][name="${all.dataset.checkAll}"]`);
  all.addEventListener("change", () => boxes().forEach((b) => { b.checked = all.checked; }));
  boxes().forEach((b) => b.addEventListener("change", () => {
    const list = [...boxes()];
    all.checked = list.every((x) => x.checked);
  }));
});

// menu boczne: aktywna zakładka zawsze widoczna (np. podzakładki Agenta AI na niskim ekranie)
(() => {
  const side = document.querySelector(".sidebar"), active = side && side.querySelector(".nav a.active");
  if (active && active.getBoundingClientRect().bottom > side.clientHeight - 80) {
    side.scrollTop = active.offsetTop - side.clientHeight / 2;
  }
})();

// raport strony: zmiana okresu / porównania od razu odświeża dane
document.querySelectorAll("select[data-autosubmit]").forEach((sel) => sel.addEventListener("change", () => sel.form.submit()));
