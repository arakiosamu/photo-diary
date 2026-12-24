// 写真日記: ページとGoogleドライブの中継
const TOKEN = 'ここに合言葉';
const FOLDER_NAME = '写真日記';

function doGet() {
  return out_({ ok: true, app: 'photo-diary', version: 2 });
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
      case 'ping':   return out_({ ok: true, version: 2 });
      case 'list':   return out_({ ok: true, entries: list_(folder) });
      case 'get':    return out_({ ok: true, entry: get_(folder, req.date) });
      case 'save':   return out_({ ok: true, entry: locked_(() => save_(folder, req)) });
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

// 日付・更新日時・写真の有無だけを返す（文章は get で読む）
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
      e.excerpt = f.getDescription() || '';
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
function save_(folder, req) {
  const date = date_(req.date);
  const entry = Object.assign({}, req.entry || {}, { date: date, updatedAt: new Date().toISOString() });
  delete entry.photo;
  const json = JSON.stringify(entry);
  const j = file_(folder, date + '.json');
  const file = j ? j.setContent(json) : folder.createFile(date + '.json', json, 'application/json');
  file.setDescription(String(entry.text || '').slice(0, 40));
  if (req.photo !== undefined) {
    const old = file_(folder, date + '.jpg');
    if (old) old.setTrashed(true);
    if (req.photo) {
      const blob = Utilities.newBlob(Utilities.base64Decode(req.photo), 'image/jpeg', date + '.jpg');
      folder.createFile(blob);
    }
  }
  return entry;
}

function delete_(folder, date) {
  date_(date);
  [date + '.json', date + '.jpg'].forEach(name => {
    const f = file_(folder, name);
    if (f) f.setTrashed(true);
  });
}
