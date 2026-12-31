/**
 * JSON 备份导出/恢复 + WebDAV 跨设备同步（纯函数合并逻辑可独立单测）
 */

export const BACKUP_SCHEMA_VERSION = 1;

export function buildBackupPayload(books, settings = {}) {
  const safeBooks = (books || [])
    .filter((b) => b.type !== 'audio')
    .map((b) => ({
      id: b.id,
      title: b.title,
      author: b.author || '',
      type: b.type,
      coverStyle: b.coverStyle || '',
      coverDataUrl: b.coverDataUrl || '',
      createdAt: b.createdAt || 0,
      progress: {
        chapterIndex: b.progress?.chapterIndex || 0,
        sentenceIndex: b.progress?.sentenceIndex || 0,
        audioTime: b.progress?.audioTime || 0,
        updatedAt: b.progress?.updatedAt || 0
      },
      bookmarks: Array.isArray(b.bookmarks) ? b.bookmarks : [],
      chapters: Array.isArray(b.chapters) ? b.chapters : []
    }));

  // 备份不包含 API Key 与口令等敏感字段
  const { fishApiKey, geminiApiKey, appAccessToken, webdavPassword, ...safeSettings } = settings || {};
  void fishApiKey;
  void geminiApiKey;
  void appAccessToken;
  void webdavPassword;

  return {
    schema: 'moyun-audio-backup',
    version: BACKUP_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    settings: safeSettings,
    books: safeBooks
  };
}

function bookmarkIdentity(bm) {
  return `${bm.kind || 'bm'}|${bm.chapterIndex}|${bm.sentenceIndex || 0}|${bm.audioTime || 0}|${(bm.snippet || '').slice(0, 40)}`;
}

/** 合并本地与远端备份：按最新 updatedAt 保留进度，书签/划线去重合并，保留双方独有书籍 */
export function mergeBackupPayload(localBooks, remotePayload) {
  if (!remotePayload || !Array.isArray(remotePayload.books)) {
    throw new Error('备份文件格式无效');
  }

  const byId = new Map();
  for (const lb of localBooks || []) {
    byId.set(lb.id, {
      ...lb,
      progress: { ...(lb.progress || {}) },
      bookmarks: Array.isArray(lb.bookmarks) ? [...lb.bookmarks] : []
    });
  }

  let addedCount = 0;
  let updatedCount = 0;

  for (const rb of remotePayload.books) {
    if (!rb?.id || !rb?.title) continue;
    const existing = byId.get(rb.id);
    if (!existing) {
      byId.set(rb.id, {
        ...rb,
        progress: { ...(rb.progress || {}) },
        bookmarks: Array.isArray(rb.bookmarks) ? [...rb.bookmarks] : [],
        chapters: Array.isArray(rb.chapters) ? rb.chapters : []
      });
      addedCount += 1;
      continue;
    }

    const localTs = existing.progress?.updatedAt || 0;
    const remoteTs = rb.progress?.updatedAt || 0;
    let changed = false;
    if (remoteTs > localTs) {
      existing.progress = {
        chapterIndex: rb.progress?.chapterIndex || 0,
        sentenceIndex: rb.progress?.sentenceIndex || 0,
        audioTime: rb.progress?.audioTime || 0,
        updatedAt: remoteTs
      };
      changed = true;
    }

    const seen = new Set(existing.bookmarks.map(bookmarkIdentity));
    for (const rbm of rb.bookmarks || []) {
      const k = bookmarkIdentity(rbm);
      if (!seen.has(k)) {
        seen.add(k);
        existing.bookmarks.push(rbm);
        changed = true;
      }
    }

    if (!existing.chapters?.length && Array.isArray(rb.chapters) && rb.chapters.length) {
      existing.chapters = rb.chapters;
      changed = true;
    }
    if (changed) updatedCount += 1;
  }

  return {
    books: Array.from(byId.values()),
    addedCount,
    updatedCount,
    settings: remotePayload.settings || null
  };
}

/**
 * 发起 WebDAV 请求：优先浏览器直连，遇 CORS/网络异常自动走 Worker /v1/webdav 代理
 */
export async function webdavRequest({
  url,
  username = '',
  password = '',
  method = 'GET',
  body = null,
  proxyBase = '',
  appToken = '',
  depth = '0'
}) {
  const headers = {};
  if (username || password) {
    headers.Authorization = `Basic ${btoa(`${username}:${password}`)}`;
  }
  if (method === 'PUT') {
    headers['Content-Type'] = 'application/json; charset=utf-8';
  }
  if (method === 'PROPFIND') {
    headers.Depth = depth;
  }

  try {
    return await fetch(url, {
      method,
      headers,
      body: body ?? undefined
    });
  } catch {
    if (!proxyBase) {
      throw new Error('WebDAV 直连被浏览器跨域拦截，且未配置代理地址');
    }
    const proxyHeaders = {
      'X-WebDAV-Target': url,
      'X-WebDAV-Method': method
    };
    if (headers.Authorization) proxyHeaders.Authorization = headers.Authorization;
    if (headers['Content-Type']) proxyHeaders['Content-Type'] = headers['Content-Type'];
    if (headers.Depth) proxyHeaders.Depth = headers.Depth;
    if (appToken) proxyHeaders['X-App-Token'] = appToken;

    return fetch(`${proxyBase}/v1/webdav`, {
      method: 'POST',
      headers: proxyHeaders,
      body: body ?? undefined
    });
  }
}
