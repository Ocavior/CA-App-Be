// Sends push notifications to the admin app's phones with Firebase Cloud
// Messaging (HTTP v1 API), as the Firebase service account whose key file is
// FIREBASE_SERVICE_ACCOUNT_FILE. Phones register through /devices/register.
//
// The WhatsApp backend also keeps a device list, but it sends no notifications
// to the app's Firebase project (ignite-health-435a5), so replies used to
// arrive without one.
const fs = require('fs');
const axios = require('axios');
const jwt = require('jsonwebtoken');
const { query } = require('../db/pool');
const logger = require('../utils/logger');

const TIMEOUT_MS = 15000;
const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
// Matches the channel the app creates (NotificationService._channel).
const ANDROID_CHANNEL_ID = 'high_importance_channel';

let account = null;
let cachedToken = null;

function serviceAccount() {
  const file = process.env.FIREBASE_SERVICE_ACCOUNT_FILE;
  if (!file) return null;
  if (!account || account.file !== file) {
    account = { file, key: JSON.parse(fs.readFileSync(file, 'utf8')) };
    cachedToken = null;
  }
  return account.key;
}

// An OAuth access token for the service account, reused until shortly before
// it expires.
async function accessToken(key) {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60000) return cachedToken.value;
  const tokenUri = key.token_uri || 'https://oauth2.googleapis.com/token';
  const now = Math.floor(Date.now() / 1000);
  const assertion = jwt.sign(
    { iss: key.client_email, scope: FCM_SCOPE, aud: tokenUri, iat: now, exp: now + 3600 },
    key.private_key,
    { algorithm: 'RS256' }
  );
  const { data } = await axios.post(tokenUri, new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion
  }).toString(), {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    timeout: TIMEOUT_MS
  });
  cachedToken = { value: data.access_token, expiresAt: Date.now() + (data.expires_in || 3600) * 1000 };
  return cachedToken.value;
}

async function registerDevice({ deviceId, token, deviceName, userId }) {
  // A token moves with the app installation, so drop it from any other device id.
  await query('DELETE FROM push_devices WHERE token = $1 AND device_id <> $2', [token, deviceId]);
  await query(
    `INSERT INTO push_devices (device_id, token, device_name, user_id, updated_at)
     VALUES ($1, $2, $3, $4, now())
     ON CONFLICT (device_id) DO UPDATE
       SET token = EXCLUDED.token, device_name = EXCLUDED.device_name,
           user_id = EXCLUDED.user_id, updated_at = now()`,
    [deviceId, token, deviceName || null, userId || null]
  );
}

async function removeDevice(deviceId) {
  const result = await query('DELETE FROM push_devices WHERE device_id = $1', [deviceId]);
  return result.rowCount > 0;
}

// FCM's answer for a token whose app was uninstalled or whose token was replaced.
function isStaleToken(error) {
  const details = error.response?.data?.error?.details || [];
  return error.response?.status === 404 || details.some(d => d.errorCode === 'UNREGISTERED');
}

// Sends one notification to every registered phone. `data` values must be
// strings. Returns { sent, failed, removed }, or { skipped: true } when no
// service account is configured.
async function notifyAll({ title, body, data }) {
  const key = serviceAccount();
  if (!key) {
    logger.warn('FIREBASE_SERVICE_ACCOUNT_FILE is not set; push notification skipped');
    return { skipped: true };
  }
  const { rows } = await query('SELECT device_id, token FROM push_devices ORDER BY updated_at DESC');
  const result = { sent: 0, failed: 0, removed: 0 };
  if (rows.length === 0) return result;

  const token = await accessToken(key);
  const baseUrl = (process.env.FCM_API_BASE_URL || 'https://fcm.googleapis.com').replace(/\/+$/, '');
  const url = `${baseUrl}/v1/projects/${key.project_id}/messages:send`;

  for (const device of rows) {
    try {
      await axios.post(url, {
        message: {
          token: device.token,
          notification: { title, body },
          data,
          android: { priority: 'high', notification: { channel_id: ANDROID_CHANNEL_ID } },
          apns: { payload: { aps: { sound: 'default' } } }
        }
      }, {
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        timeout: TIMEOUT_MS
      });
      result.sent++;
    } catch (error) {
      if (isStaleToken(error)) {
        await removeDevice(device.device_id);
        result.removed++;
      } else {
        result.failed++;
        logger.error(`Push notification to ${device.device_id} failed:`, error.response?.data || error.message);
      }
    }
  }
  return result;
}

module.exports = { registerDevice, removeDevice, notifyAll };
