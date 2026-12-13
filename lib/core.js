// Core extraction logic for the video downloader backend.
// YouTube: youtubei.js (InnerTube, ANDROID_VR / IOS clients give direct stream URLs)
// TikTok: tikwm public API (no-watermark HD + original music)
// Instagram: public embed page scrape (video_url)
import { Innertube, UniversalCache } from 'youtubei.js';
import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import ffmpegPath from 'ffmpeg-static';

export const MAX_BYTES = 350 * 1024 * 1024; // Vercel /tmp + timeout guard

export function detectPlatform(raw) {
  let u;
  try { u = new URL(raw); } catch { return null; }
  const h = u.hostname.replace(/^www\./, '').replace(/^m\./, '');
  if (['youtube.com', 'youtu.be', 'music.youtube.com', 'youtube-nocookie.com'].includes(h)) return 'youtube';
  if (h === 'tiktok.com' || h.endsWith('.tiktok.com')) return 'tiktok';
  if (h === 'instagram.com' || h.endsWith('.instagram.com')) return 'instagram';
  return null;
}

export function youtubeId(raw) {
  const u = new URL(raw);
  if (u.hostname.includes('youtu.be')) return u.pathname.split('/')[1] || null;
  if (u.searchParams.get('v')) return u.searchParams.get('v');
  const m = u.pathname.match(/\/(shorts|live|embed|clip)\/([\w-]{6,})/);
  return m ? m[2] : null;
}

let ytPromise = null;
function getYT() {
  if (!ytPromise) {
    ytPromise = Innertube.create({ cache: new UniversalCache(false), generate_session_locally: true })
      .catch((e) => { ytPromise = null; throw e; });
  }
  return ytPromise;
}

async function youtubeInfo(raw) {
  const id = youtubeId(raw);
  if (!id) throw new Error('YouTube link se video ID nahi mili. Sahi link paste karein.');
  const yt = await getYT();
  let lastErr = null;
  for (const client of ['ANDROID_VR', 'IOS']) {
    try {
      const info = await yt.getBasicInfo(id, { client });
      const sd = info.streaming_data;
      const adaptive = (sd?.adaptive_formats || []).filter((f) => f.url || f.signature_cipher);
      if (!adaptive.length) { lastErr = new Error(info.playability_status?.reason || 'Streams nahi mile'); continue; }
      const videos = adaptive.filter((f) => f.has_video && !f.has_audio);
      const audios = adaptive.filter((f) => f.has_audio && !f.has_video);
      const muxed = (sd?.formats || []).filter((f) => f.url || f.signature_cipher);
      const heights = [...new Set(videos.map((f) => f.height).filter(Boolean))].sort((a, b) => b - a);
      return {
        platform: 'youtube',
        id,
        title: info.basic_info.title || 'YouTube Video',
        author: info.basic_info.author || '',
        duration: info.basic_info.duration || null,
        thumbnail: info.basic_info.thumbnail?.[0]?.url || `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
        heights,
        _yt: yt, _videos: videos, _audios: audios, _muxed: muxed,
      };
    } catch (e) { lastErr = e; }
  }
  throw new Error('YouTube video load nahi hui: ' + String(lastErr?.message || lastErr).slice(0, 200));
}

function pickVideo(videos, quality) {
  const cap = quality === 'max' ? Infinity : parseInt(quality, 10) || Infinity;
  const pool = videos.filter((f) => (f.height || 0) <= cap);
  const mp4 = (f) => (f.mime_type.includes('mp4') ? 1 : 0);
  const list = (pool.length ? pool : videos).slice().sort((a, b) =>
    (b.height - a.height) || (mp4(b) - mp4(a)) || ((b.fps || 0) - (a.fps || 0)) || ((b.bitrate || 0) - (a.bitrate || 0)));
  return list[0];
}

function pickAudio(audios) {
  return audios.slice().sort((a, b) => {
    const aac = (f) => (f.mime_type.includes('mp4') ? 1 : 0);
    return (aac(b) - aac(a)) || ((b.bitrate || 0) - (a.bitrate || 0));
  })[0];
}

async function tiktokInfo(raw) {
  const api = 'https://www.tikwm.com/api/?hd=1&url=' + encodeURIComponent(raw);
  let j = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetch(api, { headers: { 'User-Agent': 'Mozilla/5.0' } });
    j = await r.json().catch(() => null);
    if (j && j.code === 0) break;
    await new Promise((res) => setTimeout(res, 1600)); // tikwm rate limit: 1 req/sec
  }
  if (!j || j.code !== 0 || !j.data) throw new Error('TikTok video load nahi hui. Link check karein (public video hona chahiye).');
  const d = j.data;
  return {
    platform: 'tiktok',
    id: d.id,
    title: (d.title || 'TikTok Video').trim() || 'TikTok Video',
    author: d.author?.nickname || d.author?.unique_id || '',
    duration: d.duration || null,
    thumbnail: d.cover || d.origin_cover || '',
    heights: [],
    _videoUrl: d.hdplay || d.play,
    _musicUrl: d.music,
    _size: d.hd_size || d.size || null,
  };
}

function unescapeJsonString(s) {
  let out = s.replace(/\\+\//g, '/').replace(/\\+u0026/g, '&').replace(/\\+n/g, '\n');
  try { out = JSON.parse('"' + out.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"'); } catch { /* keep */ }
  return out;
}

async function instagramInfo(raw) {
  const m = raw.match(/instagram\.com\/(?:p|reel|reels|tv)\/([\w-]+)/);
  if (!m) throw new Error('Instagram link sahi nahi. Post/Reel ka link paste karein.');
  const code = m[1];
  const r = await fetch(`https://www.instagram.com/p/${code}/embed/captioned/`, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
      'Accept-Language': 'en-US,en;q=0.9',
    },
  });
  const body = await r.text();
  const vm = body.match(/video_url\\":\\"((?:[^\\]|\\.)*?)\\"/) || body.match(/"video_url":"([^"]+)"/);
  if (!vm) throw new Error('Instagram video nahi mili. Sirf public post/reel chalegi, private account ki nahi.');
  const dm = body.match(/display_url\\":\\"((?:[^\\]|\\.)*?)\\"/) || body.match(/"display_url":"([^"]+)"/);
  const um = body.match(/username\\":\\"([\w.]+)\\"/) || body.match(/"username":"([\w.]+)"/);
  const cm = body.match(/edge_media_to_caption.*?text\\":\\"((?:[^\\]|\\.)*?)\\"/s);
  return {
    platform: 'instagram',
    id: code,
    title: cm ? unescapeJsonString(cm[1]).slice(0, 120) : 'Instagram Video',
    author: um ? '@' + um[1] : '',
    duration: null,
    thumbnail: dm ? unescapeJsonString(dm[1]) : '',
    heights: [],
    _videoUrl: unescapeJsonString(vm[1]),
  };
}

export async function getInfo(raw) {
  const platform = detectPlatform(raw);
  if (!platform) throw new Error('Sirf YouTube, TikTok ya Instagram ka link chalega.');
  if (platform === 'youtube') return youtubeInfo(raw);
  if (platform === 'tiktok') return tiktokInfo(raw);
  return instagramInfo(raw);
}

export function publicInfo(info) {
  const { _yt, _videos, _audios, _muxed, _videoUrl, _musicUrl, _size, ...pub } = info;
  return pub;
}

async function downloadToFile(url, path) {
  // Chunked Range download: googlevideo rejects/throttles plain full GETs on big streams.
  const CHUNK = 4 * 1024 * 1024;
  const out = createWriteStream(path);
  let start = 0;
  let total = null;
  let fails = 0;
  try {
    while (total === null || start < total) {
      const end = start + CHUNK - 1;
      const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0', Range: `bytes=${start}-${end}` } });
      if (r.status === 200 && start === 0) {
        await pipeline(Readable.fromWeb(r.body), out, { end: false });
        break;
      }
      if (r.status !== 206 || !r.body) {
        // googlevideo throttles with 403 after a burst; back off and retry same range.
        if (++fails > 8) throw new Error('Stream download fail: HTTP ' + r.status + ' (YouTube throttling — kam quality try karein)');
        await new Promise((res) => setTimeout(res, 1000 * fails));
        continue;
      }
      fails = 0;
      const cr = r.headers.get('content-range') || '';
      const m = cr.match(/\/(\d+)$/);
      if (m) total = parseInt(m[1], 10);
      let got = 0;
      for await (const chunk of Readable.fromWeb(r.body)) { got += chunk.length; if (!out.write(chunk)) await new Promise((res) => out.once('drain', res)); }
      if (got === 0) break;
      start += got;
      if (total === null && got < CHUNK) break;
    }
  } finally { out.end(); }
  await new Promise((res) => out.once('finish', res));
  const s = await stat(path);
  if (s.size < 1024) throw new Error('Stream khaali aayi, dobara try karein.');
  return s.size;
}

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error('ffmpeg fail: ' + err.slice(-300)))));
  });
}

export function safeFilename(title, ext) {
  const base = (title || 'video').replace(/[\\/:*?"<>|#\n\r]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'video';
  return `${base}.${ext}`;
}

// Returns { path, filename, contentType, size }
export async function buildDownload(raw, mode, quality, tmpDir) {
  const info = await getInfo(raw);
  const stamp = Date.now().toString(36);

  if (info.platform === 'youtube') {
    if (mode === 'mp3') {
      const audio = pickAudio(info._audios);
      if (!audio) throw new Error('Audio stream nahi mili.');
      const aUrl = await audio.decipher(info._yt.session.player);
      const inPath = `${tmpDir}/a-${stamp}.m4a`;
      const outPath = `${tmpDir}/out-${stamp}.mp3`;
      await downloadToFile(aUrl, inPath);
      await runFfmpeg(['-y', '-i', inPath, '-vn', '-codec:a', 'libmp3lame', '-b:a', '320k', outPath]);
      return { path: outPath, filename: safeFilename(info.title, 'mp3'), contentType: 'audio/mpeg', size: (await stat(outPath)).size, title: info.title };
    }
    const video = pickVideo(info._videos, quality);
    const audio = pickAudio(info._audios);
    if (!video || !audio) throw new Error('Video/audio stream nahi mili.');
    const est = (video.content_length || 0) + (audio.content_length || 0);
    if (est > MAX_BYTES) {
      throw new Error(`Ye quality bohat bari hai (~${Math.round(est / 1048576)} MB). Kam quality select karein, maslan 1080p ya 720p.`);
    }
    const vUrl = await video.decipher(info._yt.session.player);
    const aUrl = await audio.decipher(info._yt.session.player);
    const vPath = `${tmpDir}/v-${stamp}.bin`;
    const aPath = `${tmpDir}/a-${stamp}.bin`;
    await downloadToFile(vUrl, vPath);
    await downloadToFile(aUrl, aPath);
    const isMp4 = video.mime_type.includes('mp4') && audio.mime_type.includes('mp4');
    const ext = isMp4 ? 'mp4' : 'mkv';
    const outPath = `${tmpDir}/out-${stamp}.${ext}`;
    await runFfmpeg(['-y', '-i', vPath, '-i', aPath, '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy', '-shortest', outPath]);
    return {
      path: outPath,
      filename: safeFilename(`${info.title} [${video.height}p]`, ext),
      contentType: isMp4 ? 'video/mp4' : 'video/x-matroska',
      size: (await stat(outPath)).size,
      title: info.title,
      height: video.height,
    };
  }

  // TikTok / Instagram: single muxed file
  if (mode === 'mp3') {
    const src = info._musicUrl || info._videoUrl;
    const inPath = `${tmpDir}/in-${stamp}.bin`;
    const outPath = `${tmpDir}/out-${stamp}.mp3`;
    await downloadToFile(src, inPath);
    await runFfmpeg(['-y', '-i', inPath, '-vn', '-codec:a', 'libmp3lame', '-b:a', '320k', outPath]);
    return { path: outPath, filename: safeFilename(info.title, 'mp3'), contentType: 'audio/mpeg', size: (await stat(outPath)).size, title: info.title };
  }
  if (info._size && info._size > MAX_BYTES) throw new Error('File bohat bari hai.');
  const outPath = `${tmpDir}/out-${stamp}.mp4`;
  await downloadToFile(info._videoUrl, outPath);
  return { path: outPath, filename: safeFilename(info.title, 'mp4'), contentType: 'video/mp4', size: (await stat(outPath)).size, title: info.title };
}
