import { describe, expect, it, vi } from 'vitest';
import { DriveClient, FOLDER_NAME } from '../src/drive';
import { FakeDrive } from './fakeDrive';

function setup() {
  const fake = new FakeDrive();
  const getToken = vi.fn(async () => fake.validToken);
  const drive = new DriveClient(getToken, fake.fetch);
  return { fake, drive, getToken };
}

const jpeg = (n: number) => new Blob([new Uint8Array([0xff, 0xd8, n, 0xff, 0xd9])], { type: 'image/jpeg' });

describe('DriveClient', () => {
  it('「写真日記」フォルダを1つだけ作り、次からは同じものを使う', async () => {
    const { fake, drive } = setup();
    const id1 = await drive.ensureFolder();
    const id2 = await new DriveClient(async () => fake.validToken, fake.fetch).ensureFolder();
    expect(id1).toBe(id2);
    const folders = fake.byName(FOLDER_NAME);
    expect(folders).toHaveLength(1);
    expect(folders[0].mimeType).toBe('application/vnd.google-apps.folder');
    expect(folders[0].parents).toEqual(['root']);
  });

  it('1日分を JSON と JPEG で保存し、一覧と読み込みができる', async () => {
    const { fake, drive } = setup();
    const { files } = await drive.saveEntry({
      date: '2026-12-23',
      text: '雪が降った。',
      newPhoto: { blob: jpeg(1), width: 2400, height: 1800, originalName: 'IMG_1.jpg', originalOrientation: 6 },
    });
    const folder = await drive.ensureFolder();
    const [json] = fake.byName('2026-12-23.json');
    const [photo] = fake.byName('2026-12-23.jpg');
    expect(json.parents).toEqual([folder]);
    expect(photo.parents).toEqual([folder]);
    expect(photo.mimeType).toBe('image/jpeg');
    expect(Array.from(photo.content)).toEqual([0xff, 0xd8, 1, 0xff, 0xd9]);
    expect(json.appProperties).toMatchObject({ diaryDate: '2026-12-23', kind: 'entry' });

    const saved = JSON.parse(new TextDecoder().decode(json.content));
    expect(saved).toMatchObject({
      app: 'photo-diary',
      version: 1,
      date: '2026-12-23',
      text: '雪が降った。',
      photo: { name: '2026-12-23.jpg', width: 2400, height: 1800, originalName: 'IMG_1.jpg', originalOrientation: 6 },
    });

    const days = await drive.listDays();
    expect([...days.keys()]).toEqual(['2026-12-23']);
    const d = days.get('2026-12-23')!;
    expect(d).toMatchObject({ jsonId: files.jsonId, photoId: files.photoId, preview: '雪が降った。' });
    const entry = await drive.loadEntry(d);
    expect(entry.text).toBe('雪が降った。');
    const blob = await drive.loadPhoto(d.photoId!);
    expect(new Uint8Array(await blob.arrayBuffer())[2]).toBe(1);
  });

  it('同じ日を開き直して編集すると、同じファイルを上書きする（増えない）', async () => {
    const { fake, drive } = setup();
    const first = await drive.saveEntry({ date: '2026-12-23', text: '一回目', newPhoto: { blob: jpeg(1), width: 10, height: 10 } });
    const days = await drive.listDays();
    const existing = days.get('2026-12-23')!;
    const previous = await drive.loadEntry(existing);
    // 文章だけ直す（写真は送らない）
    const second = await drive.saveEntry({ date: '2026-12-23', text: '二回目', existing, previous });
    expect(second.files.jsonId).toBe(first.files.jsonId);
    expect(second.files.photoId).toBe(first.files.photoId);
    expect(second.entry.createdAt).toBe(first.entry.createdAt);
    expect(second.entry.photo).toEqual(first.entry.photo);
    expect(fake.byName('2026-12-23.json')).toHaveLength(1);
    // 写真を差し替える
    const third = await drive.saveEntry({
      date: '2026-12-23', text: '三回目', existing: second.files, previous: second.entry,
      newPhoto: { blob: jpeg(3), width: 20, height: 30 },
    });
    expect(third.files.photoId).toBe(first.files.photoId);
    expect(fake.byName('2026-12-23.jpg')).toHaveLength(1);
    expect(fake.byName('2026-12-23.jpg')[0].content[2]).toBe(3);
    expect((await drive.loadEntry(third.files)).photo).toMatchObject({ width: 20, height: 30 });
    expect((await drive.listDays()).get('2026-12-23')!.preview).toBe('三回目');
  });

  it('写真なしの日も保存できる', async () => {
    const { fake, drive } = setup();
    const r = await drive.saveEntry({ date: '2026-12-24', text: '写真なし' });
    expect(r.files.photoId).toBeUndefined();
    expect(r.entry.photo).toBeNull();
    expect(fake.byName('2026-12-24.jpg')).toHaveLength(0);
  });

  it('削除するとゴミ箱に移り、一覧から消える', async () => {
    const { fake, drive } = setup();
    const r = await drive.saveEntry({ date: '2026-12-23', text: 'x', newPhoto: { blob: jpeg(1), width: 1, height: 1 } });
    await drive.deleteDay(r.files);
    expect((await drive.listDays()).size).toBe(0);
    expect([...fake.files.values()].filter((f) => f.trashed)).toHaveLength(2);
  });

  it('ページ分けされた一覧をすべて読む', async () => {
    const { drive } = setup();
    for (let i = 1; i <= 5; i++) await drive.saveEntry({ date: `2026-12-0${i}`, text: `${i}` });
    // pageSize=1000 なので1回で返るが、FakeDrive の pageToken も確かめる
    const fake2 = new FakeDrive();
    const d2 = new DriveClient(async () => fake2.validToken, async (input, init) => {
      const u = new URL(String(input));
      if (u.searchParams.get('pageSize')) u.searchParams.set('pageSize', '2');
      return fake2.fetch(u.href, init);
    });
    for (let i = 1; i <= 5; i++) await d2.saveEntry({ date: `2026-11-0${i}`, text: `${i}` });
    expect((await d2.listDays()).size).toBe(5);
    expect((await drive.listDays()).size).toBe(5);
  });

  it('トークンが切れていたら取り直して1回だけやり直す', async () => {
    const { fake, drive, getToken } = setup();
    fake.validToken = 'new-token';
    // 1回目は古いトークンで 401 → forceRefresh で新しいトークン → やり直しで成功
    let refreshed = false;
    getToken.mockImplementation(async (opts?: { forceRefresh?: boolean }) => {
      if (opts?.forceRefresh) refreshed = true;
      return refreshed ? 'new-token' : 'old-token';
    });
    await drive.ensureFolder();
    expect(refreshed).toBe(true);
  });

  it('Drive のエラーは日本語のメッセージで投げる', async () => {
    const fake = new FakeDrive();
    const drive = new DriveClient(async () => 'wrong', fake.fetch);
    await expect(drive.ensureFolder()).rejects.toThrow(/Google ドライブのエラー（401）/);
  });
});
