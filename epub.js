/* 轻量 EPUB 解析器：纯浏览器实现（zip 读取 + DecompressionStream），无第三方依赖 */

async function inflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function readZip(buffer) {
  const view = new DataView(buffer);
  const u8 = new Uint8Array(buffer);
  let eocd = -1;
  for (let i = buffer.byteLength - 22; i >= Math.max(0, buffer.byteLength - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('不是有效的 EPUB（zip）文件');
  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const dec = new TextDecoder();
  const entries = new Map();
  for (let n = 0; n < count; n++) {
    if (view.getUint32(p, true) !== 0x02014b50) break;
    const method = view.getUint16(p + 10, true);
    const csize = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const localOff = view.getUint32(p + 42, true);
    const name = dec.decode(u8.subarray(p + 46, p + 46 + nameLen));
    entries.set(name, { method, csize, localOff });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return {
    has: (name) => entries.has(name),
    async text(name) {
      const e = entries.get(name);
      if (!e) throw new Error(`EPUB 缺少文件 ${name}`);
      const lp = e.localOff;
      const dataStart = lp + 30 + view.getUint16(lp + 26, true) + view.getUint16(lp + 28, true);
      const raw = u8.subarray(dataStart, dataStart + e.csize);
      const out = e.method === 0 ? raw : await inflateRaw(raw);
      return dec.decode(out);
    }
  };
}

function resolvePath(base, rel) {
  const parts = (base.includes('/') ? base.slice(0, base.lastIndexOf('/') + 1) : '') + decodeURIComponent(rel.split('#')[0]);
  const out = [];
  parts.split('/').forEach((seg) => {
    if (seg === '..') out.pop();
    else if (seg && seg !== '.') out.push(seg);
  });
  return out.join('/');
}

function htmlToText(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script,style,nav').forEach((n) => n.remove());
  doc.querySelectorAll('p,div,br,h1,h2,h3,h4,h5,h6,li,tr').forEach((n) => n.append('\n'));
  const heading = doc.querySelector('h1,h2,h3,title');
  const text = (doc.body ? doc.body.textContent : '').replace(/[ \t\u00a0]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
  return { text, heading: heading ? heading.textContent.trim() : '' };
}

/** 返回 { title, author, chapters: [{title, content}] } */
export async function parseEpub(file) {
  const zip = await readZip(await file.arrayBuffer());
  const xml = (s) => new DOMParser().parseFromString(s, 'application/xml');
  const container = xml(await zip.text('META-INF/container.xml'));
  const opfPath = container.querySelector('rootfile')?.getAttribute('full-path');
  if (!opfPath) throw new Error('EPUB 结构异常');
  const opf = xml(await zip.text(opfPath));

  const manifest = new Map();
  opf.querySelectorAll('manifest > item').forEach((it) => manifest.set(it.getAttribute('id'), it.getAttribute('href')));
  const title = opf.getElementsByTagNameNS('*', 'title')[0]?.textContent.trim() || file.name.replace(/\.epub$/i, '');
  const author = opf.getElementsByTagNameNS('*', 'creator')[0]?.textContent.trim() || '';

  const chapters = [];
  const itemrefs = Array.from(opf.querySelectorAll('spine > itemref'));
  for (const ref of itemrefs) {
    const href = manifest.get(ref.getAttribute('idref'));
    if (!href) continue;
    const path = resolvePath(opfPath, href);
    if (!zip.has(path) || !/\.(x?html?)$/i.test(path)) continue;
    const { text, heading } = htmlToText(await zip.text(path));
    if (text.length < 20) continue;
    chapters.push({ title: heading || `第 ${chapters.length + 1} 节`, content: text });
  }
  if (!chapters.length) throw new Error('未能从 EPUB 中提取到正文（可能带 DRM 保护）');
  return { title, author, chapters };
}
