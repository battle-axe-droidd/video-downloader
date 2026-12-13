import { buildDownload } from '../lib/core.js';
import { createReadStream } from 'node:fs';
import { unlink } from 'node:fs/promises';

export const config = { maxDuration: 60 };

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, Content-Length');
  if (req.method === 'OPTIONS') return res.status(204).end();
  const { url, mode = 'mp4', quality = 'max' } = req.query;
  if (!url) return res.status(400).json({ error: 'url parameter missing hai.' });
  if (!['mp4', 'mp3'].includes(mode)) return res.status(400).json({ error: 'mode mp4 ya mp3 hona chahiye.' });
  try {
    const out = await buildDownload(url, mode, quality, '/tmp');
    res.setHeader('Content-Type', out.contentType);
    res.setHeader('Content-Length', out.size);
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(out.filename)}`);
    const stream = createReadStream(out.path);
    stream.on('close', () => unlink(out.path).catch(() => {}));
    stream.pipe(res);
  } catch (e) {
    if (!res.headersSent) return res.status(502).json({ error: String(e.message || e) });
    res.end();
  }
}
