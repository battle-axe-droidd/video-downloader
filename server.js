// Plain Node server version of the backend (full quality: highest MP4 merged
// with ffmpeg + MP3 320k). For any Docker/Node host (Render, Hugging Face
// Spaces, a VPS) when Vercel is not available. Serves index.html at / and the
// same /api/info + /api/download contract as api/*.js.
import { createServer } from 'node:http';
import { readFile, unlink } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { getInfo, publicInfo, buildDownload } from './lib/core.js';

const PORT = process.env.PORT || 7860;
const indexHtml = await readFile(new URL('./index.html', import.meta.url));

function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
  res.end(JSON.stringify(obj));
}

const server = createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': '*',
    });
    return res.end();
  }
  if (u.pathname === '/' || u.pathname === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(indexHtml);
  }
  if (u.pathname === '/api/info') {
    const url = u.searchParams.get('url');
    if (!url) return sendJson(res, 400, { error: 'url parameter missing hai.' });
    try {
      return sendJson(res, 200, publicInfo(await getInfo(url)));
    } catch (e) {
      return sendJson(res, 502, { error: String(e.message || e) });
    }
  }
  if (u.pathname === '/api/download') {
    const url = u.searchParams.get('url');
    const mode = u.searchParams.get('mode') || 'mp4';
    const quality = u.searchParams.get('quality') || 'max';
    if (!url) return sendJson(res, 400, { error: 'url parameter missing hai.' });
    if (!['mp4', 'mp3'].includes(mode)) return sendJson(res, 400, { error: 'mode mp4 ya mp3 hona chahiye.' });
    try {
      const out = await buildDownload(url, mode, quality, '/tmp');
      res.writeHead(200, {
        'Content-Type': out.contentType,
        'Content-Length': out.size,
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(out.filename)}`,
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Expose-Headers': 'Content-Disposition, Content-Length',
      });
      const stream = createReadStream(out.path);
      stream.on('close', () => unlink(out.path).catch(() => {}));
      return stream.pipe(res);
    } catch (e) {
      if (!res.headersSent) return sendJson(res, 502, { error: String(e.message || e) });
      return res.end();
    }
  }
  return sendJson(res, 404, { error: 'Not found' });
});

server.listen(PORT, () => console.log('video-downloader listening on ' + PORT));
