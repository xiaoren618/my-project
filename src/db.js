/**
 * IndexedDB v2 拆表存储层
 * - books: 轻量书籍元信息（不含长章节正文，支持秒开书架）
 * - bookChapters: 章节正文表（keyPath: bookId）
 * - bookProgress: 独立进度表（keyPath: bookId，每次朗读仅写 ~80 字节）
 * - audioBlobs: 本地有声书音频 Blob
 * - ttsAudioCache: 持久化 TTS 音频缓存（LRU 淘汰，默认上限 150 MB）
 */

const DB_NAME = 'MoyunAudioDB';
const DB_VERSION = 2;
const STORE_BOOKS = 'books';
const STORE_BLOBS = 'audioBlobs';
const STORE_CHAPTERS = 'bookChapters';
const STORE_PROGRESS = 'bookProgress';
const STORE_TTS_CACHE = 'ttsAudioCache';
const DEFAULT_TTS_CACHE_LIMIT_BYTES = 150 * 1024 * 1024;

let cachedDbPromise = null;

function openDatabase() {
  if (!cachedDbPromise) {
    cachedDbPromise = new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          cachedDbPromise = null;
          reject(new Error('DB_UPGRADE_BLOCKED'));
        }
      }, 3000);
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(STORE_BOOKS)) {
          db.createObjectStore(STORE_BOOKS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_BLOBS)) {
          db.createObjectStore(STORE_BLOBS);
        }
        if (!db.objectStoreNames.contains(STORE_CHAPTERS)) {
          db.createObjectStore(STORE_CHAPTERS, { keyPath: 'bookId' });
        }
        if (!db.objectStoreNames.contains(STORE_PROGRESS)) {
          db.createObjectStore(STORE_PROGRESS, { keyPath: 'bookId' });
        }
        if (!db.objectStoreNames.contains(STORE_TTS_CACHE)) {
          const store = db.createObjectStore(STORE_TTS_CACHE, { keyPath: 'key' });
          store.createIndex('by_book', 'bookId', { unique: false });
          store.createIndex('by_updated', 'updatedAt', { unique: false });
        }
      };
      req.onblocked = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          cachedDbPromise = null;
          reject(new Error('DB_UPGRADE_BLOCKED'));
        }
      };
      req.onsuccess = () => {
        clearTimeout(timer);
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          cachedDbPromise = null;
        };
        if (settled) {
          db.close();
          return;
        }
        settled = true;
        resolve(db);
      };
      req.onerror = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          cachedDbPromise = null;
          reject(req.error);
        }
      };
    });
  }
  return cachedDbPromise;
}

function stripBookMeta(book) {
  const { chapters, ...meta } = book;
  return {
    ...meta,
    chapterCount: Array.isArray(chapters) ? chapters.length : (meta.chapterCount || 0)
  };
}

/** 读取所有书籍（自动从 v1 迁移章节正文至 bookChapters，合并独立 progress） */
export async function dbGetAllBooks() {
  const db = await openDatabase();
  const [rawBooks, chaptersRows, progressRows] = await Promise.all([
    new Promise((resolve, reject) => {
      const req = db.transaction(STORE_BOOKS, 'readonly').objectStore(STORE_BOOKS).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    }),
    new Promise((resolve, reject) => {
      const req = db.transaction(STORE_CHAPTERS, 'readonly').objectStore(STORE_CHAPTERS).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    }),
    new Promise((resolve, reject) => {
      const req = db.transaction(STORE_PROGRESS, 'readonly').objectStore(STORE_PROGRESS).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    })
  ]);

  const chaptersMap = new Map(chaptersRows.map((r) => [r.bookId, r.chapters || []]));
  const progressMap = new Map(progressRows.map((r) => [r.bookId, r]));

  const needsMigration = [];
  const books = rawBooks.map((raw) => {
    let chapters = chaptersMap.get(raw.id);
    if (Array.isArray(raw.chapters)) {
      chapters = raw.chapters;
      needsMigration.push({ ...raw, chapters });
    }
    const progressRow = progressMap.get(raw.id);
    const progress = progressRow
      ? {
          chapterIndex: progressRow.chapterIndex || 0,
          sentenceIndex: progressRow.sentenceIndex || 0,
          audioTime: progressRow.audioTime || 0,
          updatedAt: progressRow.updatedAt || 0
        }
      : {
          chapterIndex: raw.progress?.chapterIndex || 0,
          sentenceIndex: raw.progress?.sentenceIndex || 0,
          audioTime: raw.progress?.audioTime || 0,
          updatedAt: raw.progress?.updatedAt || raw.createdAt || 0
        };
    return {
      ...stripBookMeta(raw),
      progress,
      chapters: chapters || []
    };
  });

  if (needsMigration.length > 0) {
    const tx = db.transaction([STORE_BOOKS, STORE_CHAPTERS, STORE_PROGRESS], 'readwrite');
    for (const full of needsMigration) {
      tx.objectStore(STORE_BOOKS).put(stripBookMeta(full));
      tx.objectStore(STORE_CHAPTERS).put({ bookId: full.id, chapters: full.chapters });
      tx.objectStore(STORE_PROGRESS).put({
        bookId: full.id,
        chapterIndex: full.progress?.chapterIndex || 0,
        sentenceIndex: full.progress?.sentenceIndex || 0,
        audioTime: full.progress?.audioTime || 0,
        updatedAt: full.progress?.updatedAt || Date.now()
      });
    }
  }

  return books;
}

/** 写入完整书籍（元信息 + 章节正文 + 进度，仅在导入/改书签/改章节时调用） */
export async function dbPutBook(book) {
  const db = await openDatabase();
  const updatedAt = book.progress?.updatedAt || Date.now();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_BOOKS, STORE_CHAPTERS, STORE_PROGRESS], 'readwrite');
    tx.objectStore(STORE_BOOKS).put(stripBookMeta(book));
    if (Array.isArray(book.chapters)) {
      tx.objectStore(STORE_CHAPTERS).put({ bookId: book.id, chapters: book.chapters });
    }
    tx.objectStore(STORE_PROGRESS).put({
      bookId: book.id,
      chapterIndex: book.progress?.chapterIndex || 0,
      sentenceIndex: book.progress?.sentenceIndex || 0,
      audioTime: book.progress?.audioTime || 0,
      updatedAt
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/** 仅更新书籍元信息与书签/划线（不重写长章节正文） */
export async function dbPutBookMeta(book) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_BOOKS, 'readwrite');
    tx.objectStore(STORE_BOOKS).put(stripBookMeta(book));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/** 高频轻量写入阅读/播放进度（每次仅写 ~80 字节，避免整本重写） */
export async function dbSaveProgress(bookId, progress) {
  if (!bookId) return;
  const db = await openDatabase();
  const record = {
    bookId,
    chapterIndex: progress?.chapterIndex || 0,
    sentenceIndex: progress?.sentenceIndex || 0,
    audioTime: progress?.audioTime || 0,
    updatedAt: progress?.updatedAt || Date.now()
  };
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PROGRESS, 'readwrite');
    tx.objectStore(STORE_PROGRESS).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function dbDeleteBook(book) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(
      [STORE_BOOKS, STORE_CHAPTERS, STORE_PROGRESS, STORE_BLOBS, STORE_TTS_CACHE],
      'readwrite'
    );
    tx.objectStore(STORE_BOOKS).delete(book.id);
    tx.objectStore(STORE_CHAPTERS).delete(book.id);
    tx.objectStore(STORE_PROGRESS).delete(book.id);

    if (book.type === 'audio' && Array.isArray(book.chapters)) {
      const seenKeys = new Set();
      book.chapters.forEach((ch) => {
        if (ch.blobKey && !seenKeys.has(ch.blobKey)) {
          seenKeys.add(ch.blobKey);
          tx.objectStore(STORE_BLOBS).delete(ch.blobKey);
        }
      });
    }

    const cacheStore = tx.objectStore(STORE_TTS_CACHE);
    const idx = cacheStore.index('by_book');
    const cursorReq = idx.openCursor(IDBKeyRange.only(book.id));
    cursorReq.onsuccess = (ev) => {
      const cursor = ev.target.result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
      }
    };

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function dbPutBlob(key, blob) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_BLOBS, 'readwrite');
    tx.objectStore(STORE_BLOBS).put(blob, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function dbGetBlob(key) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_BLOBS, 'readonly');
    const req = tx.objectStore(STORE_BLOBS).get(key);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

export async function dbGetTtsAudio(key) {
  try {
    const db = await openDatabase();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_TTS_CACHE, 'readonly');
      const req = tx.objectStore(STORE_TTS_CACHE).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function dbPutTtsAudio(record, maxBytes = DEFAULT_TTS_CACHE_LIMIT_BYTES) {
  if (!record?.key || !record?.buffer) return;
  try {
    const db = await openDatabase();
    const size = record.buffer.byteLength || 0;
    const entry = {
      ...record,
      size,
      updatedAt: Date.now()
    };

    await new Promise((resolve) => {
      const tx = db.transaction(STORE_TTS_CACHE, 'readwrite');
      tx.objectStore(STORE_TTS_CACHE).put(entry);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });

    // 轻量 LRU 淘汰
    const stats = await dbGetTtsCacheStats();
    if (stats.totalBytes > maxBytes) {
      await new Promise((resolve) => {
        let bytesToFree = stats.totalBytes - Math.floor(maxBytes * 0.85);
        const tx = db.transaction(STORE_TTS_CACHE, 'readwrite');
        const idx = tx.objectStore(STORE_TTS_CACHE).index('by_updated');
        const req = idx.openCursor();
        req.onsuccess = (ev) => {
          const cursor = ev.target.result;
          if (!cursor || bytesToFree <= 0) return;
          bytesToFree -= cursor.value.size || 0;
          cursor.delete();
          cursor.continue();
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    }
  } catch {
    // Ignore cache persistence errors during blocked upgrades
  }
}

export async function dbGetTtsCacheStats() {
  try {
    const db = await openDatabase();
    return await new Promise((resolve) => {
      let count = 0;
      let totalBytes = 0;
      const tx = db.transaction(STORE_TTS_CACHE, 'readonly');
      const req = tx.objectStore(STORE_TTS_CACHE).openCursor();
      req.onsuccess = (ev) => {
        const cursor = ev.target.result;
        if (cursor) {
          count += 1;
          totalBytes += cursor.value.size || 0;
          cursor.continue();
        }
      };
      tx.oncomplete = () => resolve({ count, totalBytes });
      tx.onerror = () => resolve({ count: 0, totalBytes: 0 });
    });
  } catch {
    return { count: 0, totalBytes: 0 };
  }
}

export async function dbClearTtsCache() {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_TTS_CACHE, 'readwrite');
    tx.objectStore(STORE_TTS_CACHE).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
