// A classic script on purpose: the page also opens straight from disk, where
// module scripts are blocked.
//
// Served from the web, each visitor picks their own copy of the sounds (they are
// never uploaded) and shares only the registrations and exclusions.
// Opened from disk inside the project, the sounds in asetts/ are used directly.
const PAGE_SIZE = 100;
const STORAGE_KEY = "goodfield:sound-matcher";
const PASSPHRASE_KEY = "goodfield:sound-matcher:passphrase";
const SYNC_URL = "/api/sound-board/sync";
const PROJECT_ROOT = "../../../../";
const LOCAL = location.protocol === "file:";
const $ = (id) => document.getElementById(id);

const data = window.SOUND_DATA;
const fileByPath = new Map();
for (const file of data.files) {
  for (const name of [file.path, ...file.aliases]) fileByPath.set(name, file);
}

const view = {
  current: 1,
  excludedTab: false,
  sources: new Set(data.files.map((file) => file.source)),
  selected: null,
  limit: PAGE_SIZE,
  referenceHasSound: LOCAL && Boolean(data.video && !data.video.videoOnly),
  peers: []
};
const undoStack = [];

const player = new Audio();
const video = $("video");
const encodePath = (file) => file.split("/").map(encodeURIComponent).join("/");
const baseName = (file) => file.slice(file.lastIndexOf("/") + 1);
const slotInfo = () => data.slots[view.current - 1];

// The middle of a segment is where its label is on screen.
const previewTime = () => (slotInfo().start + slotInfo().end) / 2;

function element(tag, properties = {}, ...children) {
  const node = Object.assign(document.createElement(tag), properties);
  node.append(...children);
  return node;
}

function button(label, onClick, properties = {}) {
  return element("button", { type: "button", textContent: label, onclick: onClick, ...properties });
}

// ---------- marks ----------
// A mark is (field, slot, path) with an on/off value and the time it was set.
// field: r=registered, x=excluded in the slot, g=excluded everywhere (slot 0).
// The newest time wins, so the same rules merge a friend's work and our own.

const marks = new Map();
let clock = 0;

function groupOf(field, slot) {
  const key = `${field}${slot}`;
  let group = marks.get(key);
  if (!group) marks.set(key, group = new Map());
  return group;
}

const has = (field, slot, path) => groupOf(field, slot).get(path)?.[0] === 1;

function listOf(field, slot) {
  const list = [];
  for (const [path, [on]] of groupOf(field, slot)) if (on) list.push(path);
  return list;
}

function nextStamp() {
  clock = Math.max(Date.now(), clock + 1);
  return clock;
}

// Returns true when what is on screen would change.
function merge(field, slot, path, on, stamp) {
  clock = Math.max(clock, stamp);
  const group = groupOf(field, slot);
  const known = group.get(path);
  if (known && !(stamp > known[1] || (stamp === known[1] && on > known[0]))) return false;
  group.set(path, [on, stamp]);
  return (known?.[0] ?? 0) !== on;
}

function allChanges() {
  const changes = [];
  for (const [key, group] of marks) {
    for (const [path, [on, stamp]] of group) {
      changes.push([key[0], Number(key.slice(1)), path, on, stamp]);
    }
  }
  return changes;
}

// ---------- saving in this browser ----------

// Browser storage is small, so paths are stored once and referred to by index.
function pack() {
  const names = new Map();
  const groups = {};
  for (const [key, group] of marks) {
    groups[key] = [];
    for (const [path, [on, stamp]] of group) {
      if (!names.has(path)) names.set(path, names.size);
      groups[key].push(names.get(path), on, stamp);
    }
  }
  return JSON.stringify({ version: 2, current: view.current, names: [...names.keys()], marks: groups });
}

function unpack(text) {
  const stored = JSON.parse(text);
  const { names } = stored;
  if (stored.version === 2) {
    for (const [key, values] of Object.entries(stored.marks)) {
      for (let index = 0; index < values.length; index += 3) {
        merge(key[0], Number(key.slice(1)), names[values[index]], values[index + 1], values[index + 2]);
      }
    }
  } else {
    // The first local version kept lists only; any later change outranks them.
    for (const index of stored.globalExcluded) merge("g", 0, names[index], 1, 1);
    for (const [no, { registered, excluded }] of Object.entries(stored.slots)) {
      for (const index of registered) merge("r", Number(no), names[index], 1, 1);
      for (const index of excluded) merge("x", Number(no), names[index], 1, 1);
    }
  }
  return stored.current;
}

function loadStored() {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored ? unpack(stored) : null;
  } catch {
    showStatus("このブラウザの保存内容を読めませんでした", true);
    return null;
  }
}

function showStatus(text, failed = false) {
  $("save-status").textContent = text;
  $("save-status").className = failed ? "error" : "";
}

function save() {
  try {
    localStorage.setItem(STORAGE_KEY, pack());
    showStatus("このブラウザに保存しました");
  } catch {
    showStatus("保存できません。「書き出し」でファイルに残してください", true);
  }
}

// Another window of the same browser: keep both windows' work.
window.addEventListener("storage", (event) => {
  if (event.key !== STORAGE_KEY) return;
  loadStored();
  renderKeepingSelection();
});

// ---------- sharing ----------

// Kept per tab, so that a reload is not counted as one more person.
function clientId() {
  try {
    const id = sessionStorage.getItem(STORAGE_KEY) ?? crypto.randomUUID();
    sessionStorage.setItem(STORAGE_KEY, id);
    return id;
  } catch {
    return crypto.randomUUID();
  }
}

const share = {
  passphrase: "",
  client: LOCAL ? "" : clientId(),
  epoch: null,
  since: 0,
  everything: true,
  pending: new Map(),
  busy: false,
  timer: null
};

function shareStatus(text, failed = false) {
  $("share-status").textContent = text;
  $("share-status").className = failed ? "error" : "";
}

function queue(field, slot, path, on, stamp) {
  share.pending.set(`${field}${slot}\n${path}`, [field, slot, path, on, stamp]);
}

function scheduleSync(delay) {
  if (!share.passphrase) return;
  clearTimeout(share.timer);
  share.timer = setTimeout(sync, delay);
}

async function sync() {
  if (!share.passphrase || share.busy) return;
  share.busy = true;
  const passphrase = share.passphrase;
  const sentEverything = share.everything;
  const sent = [...share.pending];
  let delay = 3000;
  try {
    const response = await fetch(SYNC_URL, {
      method: "POST",
      headers: {
        authorization: `Bearer ${passphrase}`,
        "content-type": "application/json"
      },
      body: JSON.stringify({
        client: share.client,
        epoch: share.epoch,
        since: share.since,
        slot: view.current,
        changes: sentEverything ? allChanges() : sent.map(([, change]) => change)
      })
    });
    if (passphrase !== share.passphrase) return;
    if (response.status === 401) {
      leave("合言葉が違います", true);
      return;
    }
    if (!response.ok) {
      shareStatus(response.status === 400
        ? "共有できません。PCの時計が合っているか確認してください"
        : `共有できません（${response.status}）。自動でやり直します`, true);
      delay = 10_000;
      return;
    }
    const result = await response.json();
    // A new epoch means the server restarted and may have lost the board.
    share.everything = !sentEverything && result.epoch !== share.epoch;
    share.epoch = result.epoch;
    share.since = result.revision;
    for (const [key, change] of sent) {
      if (share.pending.get(key) === change) share.pending.delete(key);
    }
    let changed = false;
    for (const change of result.changes) changed = merge(...change) || changed;
    const peersChanged = String(view.peers) !== String(result.peers);
    view.peers = result.peers;
    if (changed) {
      save();
      renderKeepingSelection();
    } else if (peersChanged) {
      renderSlotList();
    }
    shareStatus(`共有中（ほかに ${result.peers.length} 人が開いています）`);
    if (share.everything || share.pending.size) delay = 300;
  } catch {
    shareStatus("サーバーにつながりません。自動でやり直します（起動に1分ほどかかることがあります）", true);
    delay = 5000;
  } finally {
    share.busy = false;
    // Hidden tabs stop polling, which also lets a free server sleep.
    if (!document.hidden || share.pending.size) scheduleSync(delay);
  }
}

function join(passphrase) {
  share.passphrase = passphrase;
  share.epoch = null;
  share.since = 0;
  share.everything = true;
  try {
    localStorage.setItem(PASSPHRASE_KEY, passphrase);
  } catch {
    // Without storage the passphrase is simply asked for again next time.
  }
  $("join").textContent = "共有をやめる";
  $("passphrase").disabled = true;
  shareStatus("接続しています…");
  scheduleSync(0);
}

function leave(message, failed = false) {
  share.passphrase = "";
  clearTimeout(share.timer);
  try {
    localStorage.removeItem(PASSPHRASE_KEY);
  } catch {
    // Nothing was stored.
  }
  view.peers = [];
  $("join").textContent = "共有に参加";
  $("passphrase").disabled = false;
  shareStatus(message, failed);
  renderSlotList();
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) scheduleSync(0);
});

// ---------- changes and undo ----------

// One user action is a list of {field, slot, paths, add}; undo reverses it.
function apply(operations, record = true) {
  const done = [];
  for (const operation of operations) {
    const { field, slot, add } = operation;
    const paths = operation.paths.filter((path) => has(field, slot, path) !== add);
    if (paths.length === 0) continue;
    const on = add ? 1 : 0;
    for (const path of paths) {
      const stamp = nextStamp();
      groupOf(field, slot).set(path, [on, stamp]);
      queue(field, slot, path, on, stamp);
    }
    done.push({ ...operation, paths });
  }
  if (done.length === 0) return;
  if (record) undoStack.push({ slot: view.current, operations: done });
  save();
  scheduleSync(300);
}

function undo() {
  const last = undoStack.pop();
  if (!last) return;
  apply(last.operations.map((operation) => ({ ...operation, add: !operation.add })).reverse(), false);
  view.current = last.slot;
  view.excludedTab = false;
  view.selected = last.operations[0].paths[0];
  render();
  scrollToSelected();
}

// ---------- files ----------

function exportSelections() {
  const slots = Object.fromEntries(data.slots.map(({ no }) =>
    [no, { registered: listOf("r", no), excluded: listOf("x", no) }]));
  const text = JSON.stringify(
    { version: 1, current: view.current, globalExcluded: listOf("g", 0), slots }, null, 1);
  const url = URL.createObjectURL(new Blob([`${text}\n`], { type: "application/json" }));
  element("a", { href: url, download: "selections.json" }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function isStringList(value) {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isSelections(value) {
  return value?.version === 1 &&
    isStringList(value.globalExcluded) &&
    typeof value.slots === "object" && value.slots !== null &&
    Object.values(value.slots).every(
      (item) => isStringList(item?.registered) && isStringList(item?.excluded));
}

// Adds to what is there, so that a file can never wipe a friend's work.
async function importSelections(file) {
  let loaded;
  try {
    loaded = JSON.parse(await file.text());
  } catch {
    loaded = null;
  }
  if (!isSelections(loaded)) {
    showStatus(`${file.name} は書き出したファイルの形式ではありません`, true);
    return;
  }
  const known = (paths) => paths.filter((path) => fileByPath.has(path));
  const operations = [{ field: "g", slot: 0, paths: known(loaded.globalExcluded), add: true }];
  for (const { no } of data.slots) {
    const item = loaded.slots[no];
    if (!item) continue;
    operations.push(
      { field: "x", slot: no, paths: known(item.excluded), add: true },
      { field: "r", slot: no, paths: known(item.registered), add: true });
  }
  stopAll();
  apply(operations);
  view.selected = null;
  render();
  showStatus(`${file.name} の内容を追加しました`);
}

// ---------- the visitor's sound files ----------

const localFiles = new Map();
const objectUrls = new Map();
const filesByMatch = new Map();
const filesByName = new Map();
for (const file of data.files) {
  for (const key of file.match) {
    const name = key.slice(0, key.lastIndexOf("|"));
    for (const [index, wanted] of [[filesByMatch, key], [filesByName, name]]) {
      const found = index.get(wanted) ?? [];
      if (!found.includes(file)) found.push(file);
      index.set(wanted, found);
    }
  }
}

// Same name and size first; a unique name is accepted if the size differs.
function matchFile(file) {
  const name = file.name.toLowerCase();
  const exact = filesByMatch.get(`${name}|${file.size}`);
  if (exact) {
    const folder = (file.webkitRelativePath || "").split("/").at(-2);
    return exact.find((item) => folder && item.path.split("/").at(-2) === folder) ??
      exact.find((item) => !localFiles.has(item.path)) ??
      exact[0];
  }
  const named = filesByName.get(name);
  return named?.length === 1 && !localFiles.has(named[0].path) ? named[0] : null;
}

function addSoundFiles(files) {
  for (const file of files) {
    if (!/\.(wav|mp3)$/iu.test(file.name)) continue;
    const target = matchFile(file);
    if (!target) continue;
    localFiles.set(target.path, file);
    objectUrls.delete(target.path);
  }
  $("sound-status").textContent = localFiles.size
    ? `${localFiles.size} / ${data.files.length} 件の音を読み込みました`
    : "一致する音がありません。zipを展開したフォルダを選んでください";
  $("sound-status").className = localFiles.size ? "" : "error";
  view.selected = null;
  renderSources();
  render();
}

// Until a folder is chosen every candidate is listed, but none can be played.
const available = (file) => LOCAL || localFiles.size === 0 || localFiles.has(file.path);
const playable = () => LOCAL || localFiles.size > 0;

function soundUrl(path) {
  if (LOCAL) return `${PROJECT_ROOT}${encodePath(path)}`;
  const file = localFiles.get(fileByPath.get(path)?.path);
  if (!file) return null;
  let url = objectUrls.get(path);
  if (!url) objectUrls.set(path, url = URL.createObjectURL(file));
  return url;
}

// ---------- candidate list ----------

function score(file) {
  const values = [file.path, ...file.aliases]
    .map((name) => data.scores[name]?.s[view.current - 1])
    .filter((value) => value !== undefined);
  return values.length ? Math.max(...values) : null;
}

const duration = (file) => data.scores[file.path]?.d ?? null;

function isExcluded(file) {
  return has("x", view.current, file.path) || has("g", 0, file.path);
}

function visibleFiles() {
  const words = $("search").value.trim().toLowerCase();
  const maximum = Number($("max-duration").value) || Infinity;
  const list = data.files.filter((file) =>
    available(file) &&
    view.sources.has(file.source) &&
    isExcluded(file) === view.excludedTab &&
    (!words || file.path.toLowerCase().includes(words)) &&
    (duration(file) === null || duration(file) <= maximum));
  const sort = $("sort").value;
  const byName = (a, b) => baseName(a.path).localeCompare(baseName(b.path), "ja", { numeric: true });
  if (sort === "score") list.sort((a, b) => (score(b) ?? -1) - (score(a) ?? -1) || byName(a, b));
  else if (sort === "duration") list.sort((a, b) => (duration(a) ?? 0) - (duration(b) ?? 0) || byName(a, b));
  else list.sort(byName);
  return list;
}

// ---------- playback ----------

let segmentFrame = null;
let compareToken = 0;

function stopAll() {
  compareToken += 1;
  player.pause();
  video.pause();
  cancelAnimationFrame(segmentFrame);
}

function startUrl(url) {
  player.src = url;
  player.volume = Number($("volume").value);
  player.play().catch(() => undefined);
}

function startSound(path) {
  const url = soundUrl(path);
  if (url) startUrl(url);
}

function playSound(path) {
  stopAll();
  startSound(path);
}

function playSegment(onEnd) {
  stopAll();
  if (!video.src) return;
  const { start, end } = slotInfo();
  const token = compareToken;
  video.volume = Number($("volume").value);
  video.currentTime = start;
  video.play().then(() => {
    const watch = () => {
      if (token !== compareToken) return;
      if (video.currentTime >= end || video.ended) {
        video.pause();
        onEnd?.();
      } else {
        segmentFrame = requestAnimationFrame(watch);
      }
    };
    watch();
  }).catch(() => undefined);
}

// The game's sounds sit beside this page, both on disk and on the server.
function gameSoundUrl() {
  const name = slotInfo().gameSound;
  return name && data.gameSounds.includes(name) ? `../sounds/${name}.mp3` : null;
}

function playGameSound() {
  const url = gameSoundUrl();
  if (!url) return;
  stopAll();
  startUrl(url);
}

// Reference first (the video's sound, else the current game sound), then the candidate.
function compare() {
  const candidate = view.selected;
  if (!candidate) return;
  if (view.referenceHasSound) {
    playSegment(() => startSound(candidate));
    return;
  }
  const reference = gameSoundUrl();
  if (!reference) {
    playSound(candidate);
    return;
  }
  stopAll();
  startUrl(reference);
  const token = compareToken;
  player.addEventListener("ended", () => {
    if (token === compareToken) startSound(candidate);
  }, { once: true });
}

// ---------- actions ----------

function select(path, play = $("autoplay").checked) {
  view.selected = path;
  for (const row of $("candidates").children) {
    row.classList.toggle("selected", row.dataset.path === path);
  }
  if (path && play) playSound(path);
}

function scrollToSelected() {
  $("candidates").querySelector(".selected")?.scrollIntoView({ block: "nearest" });
}

function move(step) {
  const list = visibleFiles();
  if (list.length === 0) return;
  const index = list.findIndex((file) => file.path === view.selected);
  const next = index < 0 ? 0 : Math.min(list.length - 1, Math.max(0, index + step));
  if (next >= view.limit) {
    view.limit += PAGE_SIZE;
    renderCandidates();
  }
  select(list[next].path);
  scrollToSelected();
}

// Removing the selected row moves on to the one that takes its place.
function changeAndAdvance(path, operations) {
  const before = visibleFiles();
  const index = before.findIndex((item) => item.path === path);
  const wasSelected = view.selected === path;
  apply(operations);
  const after = visibleFiles();
  if (wasSelected && !after.some((item) => item.path === path)) {
    stopAll();
    view.selected = after[Math.min(index, after.length - 1)]?.path ?? null;
    render();
    if (view.selected && $("autoplay").checked) playSound(view.selected);
    scrollToSelected();
  } else {
    render();
  }
}

function exclude(path, everywhere = false) {
  const operations = everywhere
    ? [
        { field: "g", slot: 0, paths: [path], add: true },
        ...data.slots.map(({ no }) => ({ field: "r", slot: no, paths: [path], add: false }))
      ]
    : [
        { field: "x", slot: view.current, paths: [path], add: true },
        { field: "r", slot: view.current, paths: [path], add: false }
      ];
  changeAndAdvance(path, operations);
}

function restore(path) {
  changeAndAdvance(path, [
    { field: "x", slot: view.current, paths: [path], add: false },
    { field: "g", slot: 0, paths: [path], add: false }
  ]);
}

function toggleRegistered(path) {
  if (has("r", view.current, path)) {
    apply([{ field: "r", slot: view.current, paths: [path], add: false }]);
    render();
    return;
  }
  changeAndAdvance(path, [
    { field: "x", slot: view.current, paths: [path], add: false },
    { field: "g", slot: 0, paths: [path], add: false },
    { field: "r", slot: view.current, paths: [path], add: true }
  ]);
}

// Everything currently listed, except what is already registered in this slot.
function bulk() {
  const paths = visibleFiles().map((file) => file.path)
    .filter((path) => !has("r", view.current, path));
  stopAll();
  apply(view.excludedTab
    ? [
        { field: "x", slot: view.current, paths, add: false },
        { field: "g", slot: 0, paths, add: false }
      ]
    : [{ field: "x", slot: view.current, paths, add: true }]);
  view.selected = null;
  render();
}

function goTo(no) {
  if (no < 1 || no > data.slots.length) return;
  stopAll();
  view.current = no;
  view.limit = PAGE_SIZE;
  view.excludedTab = false;
  view.selected = visibleFiles()[0]?.path ?? null;
  save();
  render();
  document.querySelector("main").scrollTop = 0;
  if (video.src) video.currentTime = previewTime();
  scheduleSync(300);
}

// ---------- rendering ----------

let scrolledSlot = null;

function renderSlotList() {
  const pool = data.files.filter(available);
  const everywhere = new Set(listOf("g", 0));
  const rows = data.slots.map(({ no, name }) => {
    const registered = listOf("r", no).length;
    const status = registered
      ? `登録 ${registered}`
      : `残り ${pool.filter(({ path }) => !everywhere.has(path) && !has("x", no, path)).length}`;
    const row = button("", () => goTo(no), {
      className: [registered ? "done" : "", no === view.current ? "current" : ""].join(" ")
    });
    const friends = view.peers.filter((slot) => slot === no).length;
    const label = element("span", { textContent: `${no}. ${name}` });
    if (friends) label.append(element("em", { textContent: `友達${friends > 1 ? friends : ""}` }));
    row.append(label, element("small", { textContent: status }));
    return row;
  });
  const nav = $("slot-list");
  const top = nav.scrollTop;
  nav.replaceChildren(...rows);
  nav.scrollTop = top;
  // Follow our own moves only, so a friend's update does not yank the list.
  if (scrolledSlot !== view.current) {
    scrolledSlot = view.current;
    // Scroll only the list itself, so the page does not jump on narrow screens.
    const current = nav.querySelector(".current");
    const above = current.getBoundingClientRect().top - nav.getBoundingClientRect().top;
    const below = above + current.offsetHeight - nav.clientHeight;
    if (above < 0) nav.scrollTop += above;
    else if (below > 0) nav.scrollTop += below;
  }
  const done = data.slots.filter(({ no }) => listOf("r", no).length).length;
  $("progress").textContent = `登録済み ${done} / ${data.slots.length} 枠`;
}

function renderSlotPanel() {
  const info = slotInfo();
  $("slot-title").textContent = `${info.no}. ${info.name}`;
  const game = !info.gameSound
    ? "ゲームに対応する音はありません"
    : info.match
      ? `今のゲーム音: ${info.gameSound}（前回の解析で一致 ${Math.round(info.match * 100)}）`
      : `今のゲーム音: ${info.gameSound}（動画とは一致しなかった割り当て）`;
  $("slot-meta").textContent = `動画の ${info.start.toFixed(1)}〜${info.end.toFixed(1)} 秒 ／ ${game}`;
  $("play-game").disabled = !gameSoundUrl();
  $("play-video").disabled = !video.src;

  const rows = listOf("r", view.current).map((path) => element("li", {},
    button("▶", () => playSound(path), { ariaLabel: `${baseName(path)} を再生`, disabled: !soundUrl(path) }),
    element("span", { textContent: soundUrl(path) || !playable() ? path : `${path}（手元にない音）` }),
    button("解除", () => toggleRegistered(path))));
  $("registered").replaceChildren(...(rows.length
    ? rows
    : [element("li", { className: "empty", textContent: "未登録。下の候補で「登録」を押すか Enter" })]));
}

function candidateRow(file) {
  const registeredHere = has("r", view.current, file.path);
  const elsewhere = data.slots
    .filter(({ no }) => no !== view.current && has("r", no, file.path))
    .map(({ no }) => no);
  const name = element("span", { className: "name", onclick: () => select(file.path, true) },
    element("b", { textContent: baseName(file.path) }),
    element("small", {
      textContent: `  ${file.source}${file.aliases.length ? ` ／ 同じ音 ${file.aliases.length}件` : ""}`,
      title: file.aliases.join("\n")
    }));
  if (registeredHere) name.append(element("span", { className: "tag", textContent: "登録中" }));
  if (elsewhere.length) {
    name.append(element("span", { className: "tag", textContent: `${elsewhere.join(",")}番に登録` }));
  }
  if (has("g", 0, file.path)) {
    name.append(element("span", { className: "tag", textContent: "全枠で除外" }));
  }
  const actions = element("span", { className: "actions" },
    button("▶", () => select(file.path, true), { ariaLabel: "再生", disabled: !playable() }),
    button(registeredHere ? "解除" : "登録", () => toggleRegistered(file.path),
      { className: registeredHere ? "on" : "" }),
    ...(isExcluded(file)
      ? [button("戻す", () => restore(file.path))]
      : [
          button("除外", () => exclude(file.path)),
          button("全枠で除外", () => exclude(file.path, true))
        ]));
  const seconds = duration(file);
  const points = score(file);
  const row = element("li", { className: file.path === view.selected ? "selected" : "" },
    name,
    element("small", { textContent: seconds === null ? "" : `${seconds.toFixed(2)}秒` }),
    element("small", { textContent: points === null ? "" : `類似 ${points}` }),
    actions);
  row.dataset.path = file.path;
  return row;
}

function renderCandidates() {
  const list = visibleFiles();
  if (!list.some((file) => file.path === view.selected)) view.selected = list[0]?.path ?? null;
  const index = list.findIndex((file) => file.path === view.selected);
  if (index >= view.limit) view.limit = Math.ceil((index + 1) / PAGE_SIZE) * PAGE_SIZE;
  $("candidates").replaceChildren(...list.slice(0, view.limit).map(candidateRow));
  $("more").hidden = list.length <= view.limit;
  $("count").textContent = `表示中 ${list.length} 件`;
  $("bulk").textContent = view.excludedTab ? "表示中をまとめて戻す" : "表示中をまとめて除外";
  // Nothing may be excluded in bulk before it could have been heard.
  $("bulk").disabled = list.length === 0 || !playable();
  $("tab-open").classList.toggle("on", !view.excludedTab);
  $("tab-excluded").classList.toggle("on", view.excludedTab);
}

function render() {
  renderSlotList();
  renderSlotPanel();
  renderCandidates();
  $("undo").disabled = undoStack.length === 0;
}

// For changes that arrive from elsewhere: stay at the same place in the list.
function renderKeepingSelection() {
  const rows = [...$("candidates").children];
  const index = rows.findIndex((row) => row.dataset.path === view.selected);
  const list = visibleFiles();
  if (index >= 0 && !list.some((file) => file.path === view.selected)) {
    view.selected = list[Math.min(index, list.length - 1)]?.path ?? null;
  }
  render();
}

function renderSources() {
  $("sources").replaceChildren(...[...new Set(data.files.map((file) => file.source))].sort().map((source) => {
    const box = element("input", { type: "checkbox", checked: view.sources.has(source) });
    box.addEventListener("change", () => {
      if (box.checked) view.sources.add(source);
      else view.sources.delete(source);
      renderCandidates();
    });
    const count = data.files.filter((file) => file.source === source && available(file)).length;
    return element("label", {}, box, ` ${source} (${count})`);
  }));
}

// ---------- reference video ----------

function referenceNote(text) {
  $("reference-note").textContent = text;
}

if (LOCAL && data.video) {
  video.src = `${PROJECT_ROOT}${encodePath(data.video.path)}`;
  referenceNote(data.video.videoOnly
    ? "このプロジェクトの動画（.f137）は映像だけで音が入っていません。音も聞くには下で音声付きのファイルを選びます。"
    : "プロジェクト内の動画を使っています。");
} else {
  video.hidden = true;
  referenceNote("動画はサーバーに置いていません。手元の「効果音集 全60種」を選ぶと、枠ごとの区間を再生できます。");
}

let fileUrl = null;
$("reference-file").addEventListener("change", (event) => {
  const file = event.target.files[0];
  if (!file) return;
  stopAll();
  if (fileUrl) URL.revokeObjectURL(fileUrl);
  fileUrl = URL.createObjectURL(file);
  video.src = fileUrl;
  video.hidden = false;
  view.referenceHasSound = true;
  video.addEventListener("loadedmetadata", () => {
    const sameLength = Math.abs(video.duration - data.slots.at(-1).end) < 1;
    referenceNote(sameLength
      ? `${file.name} を使っています（このブラウザの中だけで再生します）。`
      : `${file.name} は長さが元の動画と違うため、区間がずれる可能性があります。`);
    video.currentTime = previewTime();
  }, { once: true });
  event.target.blur();
  renderSlotPanel();
});
video.addEventListener("loadedmetadata", () => {
  video.currentTime = previewTime();
}, { once: true });

// ---------- controls ----------

for (const id of ["sort", "search", "max-duration"]) {
  $(id).addEventListener("input", () => {
    view.limit = PAGE_SIZE;
    view.selected = null;
    renderCandidates();
  });
}
$("tab-open").addEventListener("click", () => {
  view.excludedTab = false;
  renderCandidates();
});
$("tab-excluded").addEventListener("click", () => {
  view.excludedTab = true;
  renderCandidates();
});
$("bulk").addEventListener("click", bulk);
$("more").addEventListener("click", () => {
  view.limit += PAGE_SIZE;
  renderCandidates();
});
$("undo").addEventListener("click", undo);
$("export").addEventListener("click", exportSelections);
$("import").addEventListener("click", () => $("import-file").click());
$("import-file").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  // Cleared so that choosing the same file again fires another change.
  if (file) await importSelections(file);
  event.target.value = "";
});
$("sound-pick").addEventListener("click", () => $("sound-folder").click());
$("sound-folder").addEventListener("change", (event) => {
  addSoundFiles(event.target.files);
  event.target.value = "";
});
$("share-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const passphrase = $("passphrase").value.trim();
  if (share.passphrase) leave("共有していません");
  // Header values must be plain ASCII.
  else if (/^[\x21-\x7e]+$/u.test(passphrase)) join(passphrase);
  else shareStatus("合言葉を半角英数字で入力してください", true);
});
$("play-video").addEventListener("click", () => playSegment());
$("play-game").addEventListener("click", playGameSound);
$("compare").addEventListener("click", compare);

// A mouse click must not leave focus behind, or Space would click again.
document.addEventListener("click", (event) => {
  if (event.detail > 0) event.target.closest("button, input[type=checkbox]")?.blur();
});

const KEYS = {
  ArrowDown: () => move(1),
  j: () => move(1),
  ArrowUp: () => move(-1),
  k: () => move(-1),
  ArrowRight: () => goTo(view.current + 1),
  ArrowLeft: () => goTo(view.current - 1),
  " ": () => view.selected && playSound(view.selected),
  x: () => {
    if (view.selected && !view.excludedTab) exclude(view.selected);
  },
  X: () => {
    if (view.selected && !view.excludedTab) exclude(view.selected, true);
  },
  Enter: () => view.selected && toggleRegistered(view.selected),
  z: undo,
  v: () => playSegment(),
  g: playGameSound,
  c: compare
};

document.addEventListener("keydown", (event) => {
  if (event.altKey || event.isComposing) return;
  const target = event.target;
  if (target.matches("input:not([type=checkbox]), select, textarea")) {
    if (event.key === "Escape") target.blur();
    // Enter in the passphrase field submits its form.
    if (event.key === "Enter" && target.id !== "passphrase") target.blur();
    return;
  }
  // Keyboard users who tabbed to a control keep its native activation.
  if (target.matches("button, input") && (event.key === " " || event.key === "Enter")) return;
  let key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  if (key === "x" && event.shiftKey) key = "X";
  if (event.ctrlKey || event.metaKey) {
    if (key !== "z") return;
  }
  const action = KEYS[key];
  if (!action) return;
  event.preventDefault();
  // Holding a key must not exclude or register a run of unheard sounds.
  if (event.repeat && (key === "x" || key === "X" || key === "Enter")) return;
  action();
});

// ---------- start ----------

view.current = loadStored() ?? 1;
if (LOCAL) $("setup").hidden = true;
view.selected = visibleFiles()[0]?.path ?? null;
renderSources();
render();
if (!LOCAL) {
  let saved = null;
  try {
    saved = localStorage.getItem(PASSPHRASE_KEY);
  } catch {
    // Asked for again below.
  }
  if (saved) {
    $("passphrase").value = saved;
    join(saved);
  } else {
    shareStatus("共有していません（結果はこのブラウザだけに保存されます）");
  }
}
