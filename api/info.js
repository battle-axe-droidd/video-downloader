import { getInfo, publicInfo } from '../lib/core.js';

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();
  const url = req.query.url;
  if (!url) return res.status(400).json({ error: 'url parameter missing hai.' });
  try {
    const info = await getInfo(url);
    return res.status(200).json(publicInfo(info));
  } catch (e) {
    return res.status(502).json({ error: String(e.message || e) });
  }
}
