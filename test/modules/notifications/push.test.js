const { agent, apiPath, authHeader } = require('../../helpers/apiClient');
const db = require('../../helpers/db');
const mockControl = require('../../helpers/mockControl');
const { registerAdmin } = require('../../helpers/auth');

// The secret ops/ci-test.sh gives the server in WHATSAPP_WEBHOOK_SECRET.
const WEBHOOK_PATH = '/whatsapp/webhook/ci-webhook-secret';

// The webhook is answered before it is forwarded and pushed, so the outbound
// calls are awaited here.
async function waitForCalls(routeKey, count) {
  for (let i = 0; i < 50; i++) {
    const calls = await mockControl.getCalls(routeKey);
    if (calls.length >= count) return calls;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return mockControl.getCalls(routeKey);
}

function incomingMessage(overrides = {}) {
  return {
    event: 'whatsapp_message',
    contact: { phone_number: '918233985289', first_name: 'Asha', last_name: 'Rao' },
    message: { whatsapp_message_id: 'wamid.1', is_new_message: true, body: 'Hello there', status: null, media: null },
    whatsapp_webhook_payload: {},
    ...overrides
  };
}

describe('Push notifications for WhatsApp replies', () => {
  let token;

  beforeAll(async () => {
    await db.connect();
    ({ token } = await registerAdmin());
  });

  afterAll(async () => {
    await db.query('DELETE FROM push_devices');
    await db.disconnect();
  });

  beforeEach(async () => {
    await db.query('DELETE FROM push_devices');
    await mockControl.reset();
  });

  const register = (body) => agent
    .post(apiPath('/devices/register'))
    .set(authHeader(token))
    .send(body);

  describe('POST /devices/register', () => {
    it('stores the phone, and moves a token that shows up under a new device id', async () => {
      expect((await register({ device_token: 'tok-1', device_id: 'phone-a', device_name: 'iQOO' })).status).toBe(200);
      expect((await register({ device_token: 'tok-1', device_id: 'phone-b' })).status).toBe(200);
      expect((await register({ device_token: 'tok-2', device_id: 'phone-b' })).status).toBe(200);

      const { rows } = await db.query('SELECT device_id, token FROM push_devices');
      expect(rows).toEqual([{ device_id: 'phone-b', token: 'tok-2' }]);
    });

    it('rejects a missing token or device id', async () => {
      const res = await register({ device_id: 'phone-a' });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/device_token and device_id are required/);
    });

    it('rejects an unauthenticated request with 401', async () => {
      const res = await agent.post(apiPath('/devices/register')).send({ device_token: 't', device_id: 'd' });
      expect(res.status).toBe(401);
    });
  });

  describe('DELETE /devices/:deviceId', () => {
    it('removes a registered phone, and 404s for an unknown one', async () => {
      await register({ device_token: 'tok-1', device_id: 'phone-a' });

      const removed = await agent.delete(apiPath('/devices/phone-a')).set(authHeader(token));
      expect(removed.status).toBe(200);
      const again = await agent.delete(apiPath('/devices/phone-a')).set(authHeader(token));
      expect(again.status).toBe(404);
    });
  });

  describe('POST /whatsapp/webhook/:secret', () => {
    it('forwards a new incoming message to the WhatsApp backend and pushes it to every phone', async () => {
      await register({ device_token: 'tok-1', device_id: 'phone-a' });
      await register({ device_token: 'tok-2', device_id: 'phone-b' });

      const payload = incomingMessage();
      const res = await agent.post(apiPath(WEBHOOK_PATH)).send(payload);
      expect(res.status).toBe(200);

      const forwarded = await waitForCalls('whatsapp:webhook', 1);
      expect(forwarded[0].body).toEqual(payload);

      const pushes = await waitForCalls('fcm:send', 2);
      expect(pushes.map(p => p.body.message.token).sort()).toEqual(['tok-1', 'tok-2']);
      expect(pushes[0].params.projectId).toBe('test-project');
      expect(pushes[0].params.action).toBe('messages:send');
      expect(pushes[0].authorization).toBe('Bearer mock-access-token');
      expect(pushes[0].body.message).toMatchObject({
        notification: { title: 'Asha Rao', body: 'Hello there' },
        data: { type: 'whatsapp_message', user: '918233985289', name: 'Asha Rao', message: 'Hello there' },
        android: { priority: 'high', notification: { channel_id: 'high_importance_channel' } }
      });
    });

    it('describes a media message by its type', async () => {
      await register({ device_token: 'tok-1', device_id: 'phone-a' });

      await agent.post(apiPath(WEBHOOK_PATH)).send(incomingMessage({
        contact: { phone_number: '918233985289' },
        message: { is_new_message: true, body: null, media: { type: 'image' } }
      }));

      const [push] = await waitForCalls('fcm:send', 1);
      expect(push.body.message.notification).toEqual({ title: '918233985289', body: '[image]' });
    });

    it('forwards a status update without a push', async () => {
      await register({ device_token: 'tok-1', device_id: 'phone-a' });

      await agent.post(apiPath(WEBHOOK_PATH)).send(incomingMessage({
        message: { is_new_message: false, body: null, status: 'read' }
      }));

      expect(await waitForCalls('whatsapp:webhook', 1)).toHaveLength(1);
      await new Promise(resolve => setTimeout(resolve, 300));
      expect(await mockControl.getCalls('fcm:send')).toEqual([]);
    });

    it('drops a phone whose token Firebase no longer knows', async () => {
      await register({ device_token: 'tok-old', device_id: 'phone-a' });
      await mockControl.configure('fcm:send', 404, {
        error: { code: 404, status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] }
      });

      await agent.post(apiPath(WEBHOOK_PATH)).send(incomingMessage());
      await waitForCalls('fcm:send', 1);

      let rows = [];
      for (let i = 0; i < 20; i++) {
        ({ rows } = await db.query('SELECT device_id FROM push_devices'));
        if (rows.length === 0) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      expect(rows).toEqual([]);
    });

    it('404s for a wrong secret and passes nothing on', async () => {
      const res = await agent.post(apiPath('/whatsapp/webhook/wrong-secret')).send(incomingMessage());

      expect(res.status).toBe(404);
      await new Promise(resolve => setTimeout(resolve, 300));
      expect(await mockControl.getCalls('whatsapp:webhook')).toEqual([]);
      expect(await mockControl.getCalls('fcm:send')).toEqual([]);
    });
  });
});
