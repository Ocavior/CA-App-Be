// controllers/PushController.js
// Push notifications for WhatsApp replies: the app registers its phones here,
// and WapBlaster's webhook comes here first. Each webhook event is passed on
// unchanged to the WhatsApp backend, which stores the chat, and a new incoming
// message is also sent to the registered phones as a push notification.
const crypto = require('crypto');
const axios = require('axios');
const PushService = require('../services/PushService');
const { canonicalPhone } = require('../services/WapBlasterService');

const WHATSAPP_API_BASE = process.env.WHATSAPP_API_BASE_URL ||
  'https://whatsapp-backend-ln7k.onrender.com/api/whatsapp';
// The WhatsApp backend can take about a minute to wake up on Render's free plan.
const FORWARD_TIMEOUT_MS = 60000;
const FORWARD_RETRY_DELAYS_MS = [5000, 30000];
const MAX_BODY_LENGTH = 200;

async function readJson(request) {
  try {
    return (await request.json()) || {};
  } catch {
    return null;
  }
}

async function registerDevice(request, context) {
  const payload = await readJson(request);
  const deviceToken = payload?.device_token;
  const deviceId = payload?.device_id;
  if (typeof deviceToken !== 'string' || !deviceToken || typeof deviceId !== 'string' || !deviceId) {
    return {
      status: 400,
      jsonBody: { success: false, message: 'device_token and device_id are required' }
    };
  }

  await PushService.registerDevice({
    deviceId,
    token: deviceToken,
    deviceName: typeof payload.device_name === 'string' ? payload.device_name : null,
    userId: context.user?._id
  });
  return { status: 200, jsonBody: { success: true, message: 'Device registered' } };
}

async function deleteDevice(request) {
  const removed = await PushService.removeDevice(request.params.deviceId);
  return {
    status: removed ? 200 : 404,
    jsonBody: removed
      ? { success: true, message: 'Device removed' }
      : { success: false, message: 'Device not found' }
  };
}

function secretMatches(given) {
  const secret = process.env.WHATSAPP_WEBHOOK_SECRET;
  if (!secret || typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function forwardToWhatsappBackend(payload, context) {
  for (let attempt = 0; ; attempt++) {
    try {
      await axios.post(`${WHATSAPP_API_BASE}/webhook`, payload, {
        headers: { 'Content-Type': 'application/json' },
        timeout: FORWARD_TIMEOUT_MS
      });
      return;
    } catch (error) {
      if (attempt >= FORWARD_RETRY_DELAYS_MS.length) {
        context.error('Forwarding the WhatsApp webhook failed:', error.response?.data || error.message);
        return;
      }
      await new Promise(resolve => setTimeout(resolve, FORWARD_RETRY_DELAYS_MS[attempt]));
    }
  }
}

// WapBlaster sends "whatsapp_message" events both for new incoming messages and
// for status updates of sent ones; only the first have is_new_message set.
function incomingMessageNotification(payload) {
  const message = payload?.message;
  if (payload?.event !== 'whatsapp_message' || message?.is_new_message !== true) return null;

  const contact = payload.contact || {};
  const phone = canonicalPhone(contact.phone_number);
  const name = [contact.first_name, contact.last_name].filter(Boolean).join(' ').trim() || phone || 'WhatsApp';
  let body = typeof message.body === 'string' && message.body.trim()
    ? message.body.trim()
    : (message.media?.type ? `[${message.media.type}]` : 'New message');
  if (body.length > MAX_BODY_LENGTH) body = `${body.slice(0, MAX_BODY_LENGTH - 1)}…`;

  // The data keys are the ones the app's NotificationService reads.
  return {
    title: name,
    body,
    data: { type: 'whatsapp_message', user: phone, name, message: body }
  };
}

async function handleWebhook(payload, context) {
  const notification = incomingMessageNotification(payload);
  await Promise.all([
    forwardToWhatsappBackend(payload, context),
    notification && PushService.notifyAll(notification)
      .then(result => context.log('WhatsApp reply push notification:', JSON.stringify(result)))
      .catch(error => context.error('WhatsApp reply push notification failed:', error.message))
  ]);
}

async function receiveWhatsappWebhook(request, context) {
  if (!secretMatches(request.params.secret)) {
    return { status: 404, jsonBody: { success: false, message: 'Not found' } };
  }
  const payload = await readJson(request);
  if (!payload) {
    return { status: 400, jsonBody: { success: false, message: 'Invalid JSON' } };
  }

  // Answered at once, so WapBlaster does not wait while the WhatsApp backend
  // wakes up.
  handleWebhook(payload, context)
    .catch(error => context.error('WhatsApp webhook handling failed:', error));
  return { status: 200, jsonBody: { success: true } };
}

module.exports = { registerDevice, deleteDevice, receiveWhatsappWebhook };
