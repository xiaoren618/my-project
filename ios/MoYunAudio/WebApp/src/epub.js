/**
 * 增强版 EPUB 解析器（支持 EPUB 3 nav.xhtml / EPUB 2 toc.ncx 真实目录 + 原书封面提取）
 * 兼容浏览器与 Node 22+ 单元测试
 */

import { readZip } from './zip.js';

function resolvePath(base, rel) {
  const cleanRel = decodeURIComponent(String(rel || '').split('#')[0]);
  const dir = base.includes('/') ? base.slice(0, base.lastIndexOf('/') + 1) : '';
  const parts = (dir + cleanRel).split('/');
  const out = [];
  for (const seg of parts) {
    if (seg === '..') out.pop();
    else if (seg && seg !== '.') out.push(seg);
  }
  return out.join('/');
}

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&amp;/gi, '&');
}

function stripTagsToText(html) {
  const cleaned = String(html || '')
    .replace(/<(script|style|nav)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<\/(p|div|h1|h2|h3|h4|h5|h6|li|tr)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n');
  const hMatch = /<(?:h1|h2|h3|title)[^>]*>([\s\S]*?)<\/(?:h1|h2|h3|title)>/i.exec(cleaned);
  const heading = hMatch ? decodeHtmlEntities(hMatch[1].replace(/<[^>]+>/g, '')).trim() : '';
  const text = decodeHtmlEntities(cleaned.replace(/<[^>]+>/g, ''))
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
  return { text, heading };
}

function htmlToText(html) {
  if (typeof DOMParser === 'function') {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    doc.querySelectorAll('script,style,nav').forEach((n) => n.remove());
    doc.querySelectorAll('p,div,br,h1,h2,h3,h4,h5,h6,li,tr').forEach((n) => n.append('\n'));
    const heading = doc.querySelector('h1,h2,h3,title');
    const text = (doc.body ? doc.body.textContent : '')
      .replace(/[ \t\u00a0]+/g, ' ')
      .replace(/\n\s*\n+/g, '\n')
      .trim();
    return { text, heading: heading ? heading.textContent.trim() : '' };
  }
  return stripTagsToText(html);
}

function uint8ToBase64(bytes) {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function parseOpf(opfXml) {
  const manifest = new Map();
  const spineIds = [];
  let title = '';
  let author = '';
  let coverId = '';
  let navHref = '';
  let ncxHref = '';

  const titleMatch = /<(?:\w+:)?title[^>]*>([\s\S]*?)<\/(?:\w+:)?title>/i.exec(opfXml);
  if (titleMatch) title = decodeHtmlEntities(titleMatch[1]).trim();
  const creatorMatch = /<(?:\w+:)?creator[^>]*>([\s\S]*?)<\/(?:\w+:)?creator>/i.exec(opfXml);
  if (creatorMatch) author = decodeHtmlEntities(creatorMatch[1]).trim();
  const coverMetaMatch = /<meta[^>]*name="cover"[^>]*content="([^"]+)"/i.exec(opfXml)
    || /<meta[^>]*content="([^"]+)"[^>]*name="cover"/i.exec(opfXml);
  if (coverMetaMatch) coverId = coverMetaMatch[1];

  const itemRegex = /<item\b([^>]*)\/?>/gi;
  let im;
  while ((im = itemRegex.exec(opfXml)) !== null) {
    const attrs = im[1];
    const id = /\bid="([^"]+)"/i.exec(attrs)?.[1] || '';
    const href = /\bhref="([^"]+)"/i.exec(attrs)?.[1] || '';
    const mediaType = /\bmedia-type="([^"]+)"/i.exec(attrs)?.[1] || '';
    const props = /\bproperties="([^"]+)"/i.exec(attrs)?.[1] || '';
    if (!id || !href) continue;
    manifest.set(id, { href, mediaType, props });
    if (props.split(/\s+/).includes('nav')) navHref = href;
    if (props.split(/\s+/).includes('cover-image') && !coverId) coverId = id;
    if (mediaType === 'application/x-dtbncx+xml' && !ncxHref) ncxHref = href;
  }

  const spineBlock = /<spine\b([^>]*)>([\s\S]*?)<\/spine>/i.exec(opfXml);
  if (spineBlock) {
    const tocId = /\btoc="([^"]+)"/i.exec(spineBlock[1])?.[1];
    if (tocId && manifest.has(tocId) && !ncxHref) {
      ncxHref = manifest.get(tocId).href;
    }
    const refRegex = /<itemref\b[^>]*idref="([^"]+)"[^>]*\/?>/gi;
    let rm;
    while ((rm = refRegex.exec(spineBlock[2])) !== null) {
      spineIds.push(rm[1]);
    }
  }

  return { manifest, spineIds, title, author, coverId, navHref, ncxHref };
}

function parseNavXhtmlToc(navXml, navPath) {
  const tocMap = new Map();
  const navMatch = /<nav\b[^>]*epub:type="toc"[^>]*>([\s\S]*?)<\/nav>/i.exec(navXml)
    || /<nav\b[^>]*>([\s\S]*?)<\/nav>/i.exec(navXml);
  const scope = navMatch ? navMatch[1] : navXml;
  const linkRegex = /<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = linkRegex.exec(scope)) !== null) {
    const targetPath = resolvePath(navPath, m[1]);
    const label = decodeHtmlEntities(m[2].replace(/<[^>]+>/g, '')).trim();
    if (targetPath && label && !tocMap.has(targetPath)) {
      tocMap.set(targetPath, label);
    }
  }
  return tocMap;
}

function parseNcxToc(ncxXml, ncxPath) {
  const tocMap = new Map();
  const pointRegex = /<navPoint\b[^>]*>[\s\S]*?<navLabel[^>]*>[\s\S]*?<text[^>]*>([\s\S]*?)<\/text>[\s\S]*?<content[^>]*src="([^"]+)"/gi;
  let m;
  while ((m = pointRegex.exec(ncxXml)) !== null) {
    const label = decodeHtmlEntities(m[1]).trim();
    const targetPath = resolvePath(ncxPath, m[2]);
    if (targetPath && label && !tocMap.has(targetPath)) {
      tocMap.set(targetPath, label);
    }
  }
  return tocMap;
}

/** 返回 { title, author, coverDataUrl, chapters: [{title, content}] } */
export async function parseEpub(file) {
  const buffer = typeof file.arrayBuffer === 'function' ? await file.arrayBuffer() : file;
  const fallbackTitle = (file && typeof file.name === 'string' ? file.name : 'EPUB').replace(/\.epub$/i, '');
  const zip = await readZip(buffer);

  const containerXml = await zip.text('META-INF/container.xml');
  const opfPath = /full-path="([^"]+)"/i.exec(containerXml)?.[1];
  if (!opfPath) throw new Error('EPUB 结构异常（缺少 OPF 路径）');

  const opf = parseOpf(await zip.text(opfPath));

  // 解析真实目录：优先 EPUB 3 nav.xhtml，其次 EPUB 2 toc.ncx
  const tocMap = new Map();
  if (opf.navHref) {
    const navPath = resolvePath(opfPath, opf.navHref);
    if (zip.has(navPath)) {
      for (const [k, v] of parseNavXhtmlToc(await zip.text(navPath), navPath)) {
        tocMap.set(k, v);
      }
    }
  }
  if (opf.ncxHref) {
    const ncxPath = resolvePath(opfPath, opf.ncxHref);
    if (zip.has(ncxPath)) {
      for (const [k, v] of parseNcxToc(await zip.text(ncxPath), ncxPath)) {
        if (!tocMap.has(k)) tocMap.set(k, v);
      }
    }
  }

  // 提取原书封面（限制 800KB 以内）
  let coverDataUrl = '';
  if (opf.coverId && opf.manifest.has(opf.coverId)) {
    const coverItem = opf.manifest.get(opf.coverId);
    const coverPath = resolvePath(opfPath, coverItem.href);
    if (zip.has(coverPath)) {
      try {
        const bytes = await zip.bytes(coverPath);
        if (bytes.byteLength > 0 && bytes.byteLength <= 800 * 1024) {
          const mime = coverItem.mediaType || (/\.png$/i.test(coverPath) ? 'image/png' : 'image/jpeg');
          coverDataUrl = `data:${mime};base64,${uint8ToBase64(bytes)}`;
        }
      } catch {
        coverDataUrl = '';
      }
    }
  }

  const chapters = [];
  for (const idref of opf.spineIds) {
    const item = opf.manifest.get(idref);
    if (!item) continue;
    const chPath = resolvePath(opfPath, item.href);
    if (!zip.has(chPath) || !/\.(x?html?)$/i.test(chPath)) continue;
    const { text, heading } = htmlToText(await zip.text(chPath));
    if (text.length < 20) continue;
    const title = tocMap.get(chPath) || heading || `第 ${chapters.length + 1} 节`;
    chapters.push({ title, content: text });
  }

  if (!chapters.length) {
    throw new Error('未能从 EPUB 中提取到正文（可能带 DRM 保护）');
  }

  return {
    title: opf.title || fallbackTitle,
    author: opf.author || '',
    coverDataUrl,
    chapters
  };
}
