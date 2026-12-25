// 写真日記: ページとGoogleドライブの中継
const TOKEN = 'ここに合言葉';
const FOLDER_NAME = '写真日記';

function doGet() {
  return out_({ ok: true, app: 'photo-diary', version: 4 });
}

function doPost(e) {
  let req;
  try {
    req = JSON.parse(e.postData.contents);
  } catch (err) {
    return out_({ ok: false, error: 'bad_json' });
  }
  if (req.token !== TOKEN) return out_({ ok: false, error: 'unauthorized' });
  try {
    const folder = folder_();
    switch (req.action) {
      case 'ping':   return out_({ ok: true, version: 4 });
      case 'list':   return out_({ ok: true, entries: list_(folder) });
      case 'get':    return out_({ ok: true, entry: get_(folder, req.date) });
      case 'save':   return out_({ ok: true, entry: locked_(() => save_(folder, req)) });
      case 'thumbs': return out_({ ok: true, thumbs: thumbs_(folder, req.dates) });
      case 'texts':  return out_({ ok: true, texts: texts_(folder, req.dates) });
      case 'delete': locked_(() => delete_(folder, req.date)); return out_({ ok: true });
      default:       return out_({ ok: false, error: 'unknown_action' });
    }
  } catch (err) {
    return out_({ ok: false, error: String(err && err.message || err) });
  }
}

function out_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function locked_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try { return fn(); } finally { lock.releaseLock(); }
}

function folder_() {
  const root = DriveApp.getRootFolder();
  const it = root.getFoldersByName(FOLDER_NAME);
  return it.hasNext() ? it.next() : root.createFolder(FOLDER_NAME);
}

function date_(d) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d || '')) throw new Error('bad_date');
  return d;
}

function file_(folder, name) {
  const it = folder.getFilesByName(name);
  while (it.hasNext()) {
    const f = it.next();
    if (!f.isTrashed()) return f;
  }
  return null;
}

// 日付・更新日時・写真の有無・文章の先頭・フォントを返す（文章の全体は get で読む）
function list_(folder) {
  const map = {};
  const it = folder.getFiles();
  while (it.hasNext()) {
    const f = it.next();
    if (f.isTrashed()) continue;
    const m = /^(\d{4}-\d{2}-\d{2})\.(json|jpg)$/.exec(f.getName());
    if (!m) continue;
    const e = map[m[1]] || (map[m[1]] = { date: m[1], hasPhoto: false, updatedAt: null, excerpt: '' });
    if (m[2] === 'jpg') {
      e.hasPhoto = true;
    } else {
      e.updatedAt = f.getLastUpdated().toISOString();
      // 説明欄は「文章の先頭」＋（フォントを選んだ日は）区切り（\u001f）とフォントの id
      // 先頭は version 4 から101字（100字を超えていたら、ページが「…」を付ける）。version 3 までに保存した日は40字
      const desc = String(f.getDescription() || '').split('\u001f');
      e.excerpt = desc[0];
      if (desc[1]) e.font = desc[1];
    }
  }
  return Object.keys(map).sort().map(k => map[k]).filter(e => e.updatedAt);
}

// その日の JSON と写真（base64）を返す。なければ null
function get_(folder, date) {
  date_(date);
  const j = file_(folder, date + '.json');
  if (!j) return null;
  const entry = JSON.parse(j.getBlob().getDataAsString('UTF-8'));
  const p = file_(folder, date + '.jpg');
  entry.photo = p ? Utilities.base64Encode(p.getBlob().getBytes()) : null;
  return entry;
}

// req.entry: 日付・文章などの JSON（photo は含めない）
// req.photo: 写真の base64（JPEG）。省略すると写真はそのまま、null だと写真を消す
// req.thumb: カレンダー用の小さな写真の base64（JPEG）。写真と一緒に送る（version 3 から）
function save_(folder, req) {
  const date = date_(req.date);
  const entry = Object.assign({}, req.entry || {}, { date: date, updatedAt: new Date().toISOString() });
  delete entry.photo;
  const json = JSON.stringify(entry);
  const j = file_(folder, date + '.json');
  const file = j ? j.setContent(json) : folder.createFile(date + '.json', json, 'application/json');
  file.setDescription(excerpt_(entry.text) + (entry.font ? '\u001f' + String(entry.font).slice(0, 40) : ''));
  if (req.photo !== undefined) {
    [date + '.jpg', date + '.thumb.jpg'].forEach(name => {
      const old = file_(folder, name);
      if (old) old.setTrashed(true);
    });
    if (req.photo) {
      folder.createFile(Utilities.newBlob(Utilities.base64Decode(req.photo), 'image/jpeg', date + '.jpg'));
      if (req.thumb) folder.createFile(Utilities.newBlob(Utilities.base64Decode(req.thumb), 'image/jpeg', date + '.thumb.jpg'));
    }
  }
  return entry;
}

// 説明欄に入れる文章の先頭。一覧で100字まで見せるため、101字（字は Unicode の1字ずつ。サロゲートペアを切らない）
const EXCERPT_LEN = 100;
function excerpt_(text) {
  return Array.from(String(text || '')).slice(0, EXCERPT_LEN + 1).join('');
}

// 何日分かの文章の全体（写真は読まない）。説明欄が40字で切れている前の版の日を、一覧で100字まで見せるため（version 4 から）
function texts_(folder, dates) {
  const out = {};
  (dates || []).slice(0, 62).forEach(d => {
    date_(d);
    const j = file_(folder, d + '.json');
    if (!j) { out[d] = null; return; }
    try {
      out[d] = String(JSON.parse(j.getBlob().getDataAsString('UTF-8')).text || '');
    } catch (err) {
      out[d] = null;
    }
  });
  return out;
}

// カレンダー用の小さな写真（base64）。保存の時に作ったものがなければ、ドライブのサムネイルを使う
function thumbs_(folder, dates) {
  const out = {};
  (dates || []).slice(0, 62).forEach(d => {
    date_(d);
    const t = file_(folder, d + '.thumb.jpg');
    if (t) { out[d] = Utilities.base64Encode(t.getBlob().getBytes()); return; }
    const p = file_(folder, d + '.jpg');
    let b = null;
    try { b = p && p.getThumbnail(); } catch (err) { b = null; }
    out[d] = b ? Utilities.base64Encode(b.getBytes()) : null;
  });
  return out;
}

function delete_(folder, date) {
  date_(date);
  [date + '.json', date + '.jpg', date + '.thumb.jpg'].forEach(name => {
    const f = file_(folder, name);
    if (f) f.setTrashed(true);
  });
}
