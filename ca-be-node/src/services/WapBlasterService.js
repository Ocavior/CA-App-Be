// Sends WhatsApp template messages through the WapBlaster API directly, instead
// of through the WhatsApp backend microservice.
//
// WapBlaster answers some sends that it does deliver with a bare
// 500 "Server Error" (seen for the "test" template on 2026-12-05: the API
// returned 500 and the Message Log showed the message delivered). That reply
// carries no log_uid, so the message cannot be looked up. Such sends, and sends
// that time out, are reported as "unconfirmed" rather than failed, so they are
// not sent twice by mistake.
const axios = require('axios');

const TIMEOUT_MS = 30000;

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
  if (data && typeof data === 'object' && data.message) return String(data.message);
  if (typeof data === 'string' && data.trim()) return data.trim().slice(0, 300);
  return fallback;
}

// Returns { status, logUid, error } where status is a WapBlaster delivery status
// (accepted, sent, delivered, read), "failed", or "unconfirmed".
async function sendTemplate({ phone, name, language, params }) {
  const { baseUrl, token } = config();
  const body = {
    phone_number: canonicalPhone(phone),
    template_name: name,
    template_language: language
  };
  (params || []).forEach((value, i) => {
    body[`field_${i + 1}`] = String(value);
  });

  let response;
  try {
    response = await axios.post(`${baseUrl}/contact/send-template-message`, body, {
      headers: headers(token),
      timeout: TIMEOUT_MS
    });
  } catch (error) {
    const status = error.response?.status;
    if (status && status < 500) {
      return { status: 'failed', logUid: null, error: errorText(error.response.data, `WapBlaster returned ${status}`) };
    }
    return {
      status: 'unconfirmed',
      logUid: null,
      error: status
        ? `WapBlaster returned ${status} (${errorText(error.response.data, 'no details')})`
        : `No reply from WapBlaster (${error.message})`
    };
  }

  // WapBlaster reports its own failures with HTTP 200 and result "failed".
  const data = response.data || {};
  if (data.result !== 'success') {
    return { status: 'failed', logUid: null, error: errorText(data, 'WapBlaster did not accept the message') };
  }
  const result = data.data || {};
  return {
    status: result.status || 'accepted',
    logUid: result.log_uid || result._uid || null,
    error: null
  };
}

// Returns { status, error }, or null when the status cannot be read.
async function getStatus(logUid) {
  const { baseUrl, token } = config();
  try {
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
