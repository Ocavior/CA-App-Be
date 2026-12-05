// Sends WhatsApp template messages through the WhatsApp backend microservice,
// which forwards them to WapBlaster and saves them in the chat history the app
// shows, and reads their delivery status from the WapBlaster API directly.
//
// WapBlaster answers some sends that it does deliver with a bare
// 500 "Server Error" (seen for the "test" template on 2026-12-05: the API
// returned 500 and the Message Log showed the message delivered), and the
// WhatsApp backend passes that on as a failure. Such sends, and sends that time
// out, are reported as "unconfirmed" rather than failed, so they are not sent
// twice by mistake.
const axios = require('axios');

const TIMEOUT_MS = 30000;
// The WhatsApp backend runs on Render's free plan and can take about a minute
// to wake up.
const BACKEND_TIMEOUT_MS = 60000;

function backendBaseUrl() {
  return (process.env.WHATSAPP_API_BASE_URL ||
    'https://whatsapp-backend-ln7k.onrender.com/api/whatsapp').replace(/\/+$/, '');
}

function config() {
  const baseUrl = process.env.WAPBLASTER_API_BASE_URL;
  const token = process.env.WAPBLASTER_API_TOKEN;
  if (!baseUrl || !token) {
    throw new Error('WAPBLASTER_API_BASE_URL and WAPBLASTER_API_TOKEN must be set');
  }
  return { baseUrl: baseUrl.replace(/\/+$/, ''), token };
}

function headers(token) {
  return {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`
  };
}

// Digits only; a 10-digit number is an Indian mobile and gets the 91 prefix.
function canonicalPhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  return digits.length === 10 ? `91${digits}` : digits;
}

function errorText(data, fallback) {
  if (data && typeof data === 'object') {
    const text = data.detail || data.message || data.error || data.data?.error || data.data?.message;
    if (text) return typeof text === 'string' ? text : JSON.stringify(text);
  }
  if (typeof data === 'string' && data.trim()) return data.trim().slice(0, 300);
  return fallback;
}

// The first value of `key` anywhere in a parsed JSON reply.
function findKey(value, key, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 4) return undefined;
  if (value[key] !== undefined && value[key] !== null) return value[key];
  for (const child of Object.values(value)) {
    const found = findKey(child, key, depth + 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

// WapBlaster's "Server Error" reply, and gateway errors or timeouts on the way,
// leave it unknown whether the message went out.
function failureOutcome(httpStatus, text) {
  const unknown = /server error/i.test(text) || [502, 503, 504].includes(httpStatus);
  return { status: unknown ? 'unconfirmed' : 'failed', logUid: null, error: text };
}

// Returns { status, logUid, error } where status is a WapBlaster delivery status
// (accepted, sent, delivered, read), "failed", or "unconfirmed".
async function sendTemplate({ phone, name, language, params, userName }) {
  const body = {
    to: canonicalPhone(phone),
    name,
    language,
    bodyParams: (params || []).map(String),
    user_name: userName || ''
  };

  let response;
  try {
    response = await axios.post(`${backendBaseUrl()}/send/template`, body, {
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      timeout: BACKEND_TIMEOUT_MS
    });
  } catch (error) {
    const status = error.response?.status;
    if (!status) {
      return { status: 'unconfirmed', logUid: null, error: `No reply from the WhatsApp backend (${error.message})` };
    }
    return failureOutcome(status, errorText(error.response.data, `WhatsApp backend returned ${status}`));
  }

  const data = response.data || {};
  if (data.success === false || data.data?.result === 'failed') {
    return failureOutcome(response.status, errorText(data, 'WapBlaster did not accept the message'));
  }
  const logUid = findKey(data, 'log_uid') || null;
  const status = findKey(data.data, 'status');
  return {
    status: typeof status === 'string' && status !== 'success' ? status : 'accepted',
    logUid,
    error: null
  };
}

// Returns { status, error }, or null when the status cannot be read.
async function getStatus(logUid) {
  try {
    const { baseUrl, token } = config();
    const response = await axios.get(`${baseUrl}/message/status/${encodeURIComponent(logUid)}`, {
      headers: headers(token),
      timeout: TIMEOUT_MS
    });
    const data = response.data?.data;
    if (!data || !data.status) return null;
    return { status: data.status, error: data.error || null };
  } catch {
    return null;
  }
}

// Meta reports some failures (e.g. error 131056) a few seconds after accepting
// a message, so an accepted send is checked again after each delay.
async function settle(outcome, delaysMs) {
  let current = outcome;
  for (const delay of delaysMs) {
    if (!current.logUid || current.status !== 'accepted') break;
    await new Promise(resolve => setTimeout(resolve, delay));
    const latest = await getStatus(current.logUid);
    if (latest) current = { ...current, status: latest.status, error: latest.error };
  }
  return current;
}

function statusDelays() {
  const raw = process.env.WAPBLASTER_STATUS_DELAYS_MS;
  if (raw === undefined) return [2000, 3000];
  return raw.split(',').map(Number).filter(n => Number.isFinite(n) && n >= 0);
}

module.exports = { canonicalPhone, sendTemplate, getStatus, settle, statusDelays };
