const { ok, assertObjectBody } = require('../utils/http');
const AppError = require('../utils/AppError');

const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5MB

function parseDataUrl(dataUrl) {
  if (typeof dataUrl !== 'string') return null;
  const match = dataUrl.match(/^data:([a-zA-Z0-9.+/-]+);base64,(.+)$/);
  if (!match) return null;
  return { mimeType: match[1].toLowerCase(), base64: match[2] };
}

function detectMimeFromBase64(base64) {
  // Check magic bytes from base64 prefix
  const buf = Buffer.from(base64.slice(0, 32), 'base64');
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf.length >= 3 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return 'image/gif';
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

async function readImage(req) {
  if (!Buffer.isBuffer(req.body)) return assertObjectBody(req.body);
  try {
    const form = await new Response(req.body, {
      headers: { 'Content-Type': req.headers['content-type'] }
    }).formData();
    const file = form.get('image') || form.get('file');
    if (file instanceof File) {
      return { image: Buffer.from(await file.arrayBuffer()).toString('base64'), mimeType: file.type };
    }
  } catch {
    throw new AppError(400, 'Invalid multipart data.', 'INVALID_BODY');
  }
  throw new AppError(400, 'Image file required.', 'VALIDATION_ERROR');
}

async function uploadImage(req, res) {
  const apiKey = process.env.IMGBB_API_KEY;
  if (!apiKey) {
    throw new AppError(503, 'Image upload is not configured.', 'UPLOAD_NOT_CONFIGURED');
  }

  const body = await readImage(req);
  // Accept either { image: <base64 or dataURL> } or { dataUrl: ... }
  const raw = body.image || body.dataUrl || body.base64;

  if (!raw || typeof raw !== 'string') {
    throw new AppError(400, 'Image is required. Provide a base64 string or data URL.', 'VALIDATION_ERROR');
  }

  let mimeType = typeof body.mimeType === 'string' ? body.mimeType.toLowerCase().trim() : '';
  let base64 = raw.trim();

  const parsed = parseDataUrl(base64);
  if (parsed) {
    mimeType = parsed.mimeType;
    base64 = parsed.base64;
  } else {
    // raw base64 without prefix
    base64 = base64.replace(/\s+/g, '');
  }

  // Validate base64
  if (!/^[A-Za-z0-9+/=]+$/.test(base64)) {
    throw new AppError(400, 'Invalid base64 image data.', 'VALIDATION_ERROR');
  }

  const buffer = Buffer.from(base64, 'base64');
  if (!buffer.length) {
    throw new AppError(400, 'Image data is empty.', 'VALIDATION_ERROR');
  }
  if (buffer.length > MAX_IMAGE_BYTES) {
    throw new AppError(413, `Image is too large. Maximum size is ${MAX_IMAGE_BYTES / (1024 * 1024)}MB.`, 'PAYLOAD_TOO_LARGE');
  }

  const detected = detectMimeFromBase64(base64);
  if (!detected || (mimeType && mimeType !== detected)) {
    throw new AppError(400, 'Expected JPEG, PNG, WebP or GIF.', 'INVALID_FILE_TYPE');
  }
  mimeType = detected;

  // Upload to ImgBB
  const form = new URLSearchParams();
  form.append('key', apiKey);
  form.append('image', base64);
  if (body.name) form.append('name', String(body.name).slice(0, 100));

  const response = await fetch('https://api.imgbb.com/1/upload', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
    signal: AbortSignal.timeout(15000),
  }).catch(() => {
    throw new AppError(502, 'Image provider unavailable.', 'UPLOAD_FAILED');
  });

  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload || !payload.success || !payload.data?.url) {
    throw new AppError(502, 'Image upload failed.', 'UPLOAD_FAILED');
  }

  const d = payload.data || {};
  return ok(res, {
    url: d.display_url || d.url,
    displayUrl: d.display_url || d.url,
    deleteUrl: d.delete_url || null,
    thumbUrl: d.thumb?.url || d.medium?.url || null,
    mimeType,
    size: buffer.length,
    width: d.width ? Number(d.width) : null,
    height: d.height ? Number(d.height) : null,
  }, 201);
}

module.exports = { uploadImage };
