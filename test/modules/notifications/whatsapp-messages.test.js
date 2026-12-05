const { agent, apiPath, authHeader } = require('../../helpers/apiClient');
const db = require('../../helpers/db');
const mockControl = require('../../helpers/mockControl');
const { registerAdmin } = require('../../helpers/auth');

describe('Notifications - WhatsApp message dispatch', () => {
  let token;

  beforeAll(async () => {
    await db.connect();
    ({ token } = await registerAdmin());
  });

  afterAll(async () => {
    await db.disconnect();
  });

  beforeEach(async () => {
    await mockControl.reset();
  });

  describe('POST /messages/send', () => {
    it('sends a single message and passes through the WhatsApp backend response', async () => {
      await mockControl.configure('whatsapp:sendText', 200, { messageId: 'wa-1', status: 'queued' });

      const res = await agent
        .post(apiPath('/messages/send'))
        .set(authHeader(token))
        .send({ to: '+919876543210', text: 'Hello there', user_name: 'Priya' });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ success: true, data: { messageId: 'wa-1', status: 'queued' } });

      const calls = await mockControl.getCalls('whatsapp:sendText');
      expect(calls[0].body).toMatchObject({ to: '+919876543210', text: 'Hello there', user_name: 'Priya' });
    });

    it('rejects a missing "to" with 400', async () => {
      const res = await agent.post(apiPath('/messages/send')).set(authHeader(token)).send({ text: 'Hi' });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ success: false, message: 'to (phone number) is required' });
    });

    it('rejects a missing "text" with 400', async () => {
      const res = await agent.post(apiPath('/messages/send')).set(authHeader(token)).send({ to: '+919876543210' });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ success: false, message: 'text is required' });
    });

    it('propagates the external API\'s error status', async () => {
      await mockControl.configure('whatsapp:sendText', 429, { message: 'Rate limited' });

      const res = await agent
        .post(apiPath('/messages/send'))
        .set(authHeader(token))
        .send({ to: '+919876543210', text: 'Hi' });

      expect(res.status).toBe(429);
      expect(res.body.success).toBe(false);
    });

    it('rejects an unauthenticated request with 401', async () => {
      const res = await agent.post(apiPath('/messages/send')).send({ to: '+919876543210', text: 'Hi' });
      expect(res.status).toBe(401);
    });
  });

  describe('POST /messages/sendTemplate', () => {
    it('sends an approved template through the WhatsApp backend in its registered language', async () => {
      const res = await agent
        .post(apiPath('/messages/sendTemplate'))
        .set(authHeader(token))
        .send({ to: '+91 98765 43210', name: 'newtemp', language: 'en', bodyParams: ['Asha'], user_name: 'Asha' });

      expect(res.status).toBe(200);
      const calls = await mockControl.getCalls('whatsapp:sendTemplate');
      expect(calls[0].body).toEqual({
        to: '919876543210',
        name: 'newtemp',
        language: 'en_US',
        bodyParams: ['Asha'],
        user_name: 'Asha'
      });
    });

    it('checks the status of an accepted message and reports it', async () => {
      const res = await agent
        .post(apiPath('/messages/sendTemplate'))
        .set(authHeader(token))
        .send({ to: '9876543210', name: 'newtemp', bodyParams: ['Asha'] });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        success: true,
        message_id: 'mock-log-1',
        data: { recipient: '919876543210', delivery_status: 'delivered', log_uid: 'mock-log-1' }
      });
      const calls = await mockControl.getCalls('wapblaster:messageStatus');
      expect(calls[0].params.logUid).toBe('mock-log-1');
    });

    it('reports a message Meta rejects after accepting it as failed', async () => {
      await mockControl.configure('wapblaster:messageStatus', 200, {
        data: { log_uid: 'mock-log-1', status: 'failed', error: 'Error Code: 131056' }
      });

      const res = await agent
        .post(apiPath('/messages/sendTemplate'))
        .set(authHeader(token))
        .send({ to: '9876543210', name: 'newtemp', bodyParams: ['Asha'] });

      expect(res.status).toBe(502);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toMatch(/131056/);
    });

    it('reports a failure the WhatsApp backend passes on from WapBlaster as failed', async () => {
      await mockControl.configure('whatsapp:sendTemplate', 200, { success: false, data: { error: 'Template not found' } });

      const res = await agent
        .post(apiPath('/messages/sendTemplate'))
        .set(authHeader(token))
        .send({ to: '9876543210', name: 'test' });

      expect(res.status).toBe(502);
      expect(res.body).toMatchObject({ success: false, data: { delivery_status: 'failed', error: 'Template not found' } });
    });

    it('reports WapBlaster\'s "Server Error" as unconfirmed, not failed, since it may have been delivered', async () => {
      await mockControl.configure('whatsapp:sendTemplate', 200, { success: false, data: { error: 'Server Error' } });

      const res = await agent
        .post(apiPath('/messages/sendTemplate'))
        .set(authHeader(token))
        .send({ to: '9876543210', name: 'test' });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ success: true, data: { delivery_status: 'unconfirmed', log_uid: null } });
      expect(res.body.message).toMatch(/may still have been delivered/);
      const calls = await mockControl.getCalls('whatsapp:sendTemplate');
      expect(calls[0].body).toMatchObject({ to: '919876543210', name: 'test', language: 'en_US', bodyParams: [] });
    });

    it('reports a WhatsApp backend 500 carrying "Server Error" as unconfirmed', async () => {
      await mockControl.configure('whatsapp:sendTemplate', 500, { detail: 'Server Error' });

      const res = await agent
        .post(apiPath('/messages/sendTemplate'))
        .set(authHeader(token))
        .send({ to: '9876543210', name: 'test' });

      expect(res.status).toBe(200);
      expect(res.body.data.delivery_status).toBe('unconfirmed');
    });

    it('reports a WhatsApp backend error with a specific reason as failed', async () => {
      await mockControl.configure('whatsapp:sendTemplate', 500, { detail: 'API access is not available in your plan' });

      const res = await agent
        .post(apiPath('/messages/sendTemplate'))
        .set(authHeader(token))
        .send({ to: '9876543210', name: 'test' });

      expect(res.status).toBe(502);
      expect(res.body.message).toMatch(/API access is not available/);
    });

    it('sends "utility", which is not approved, as newtemp', async () => {
      const res = await agent
        .post(apiPath('/messages/sendTemplate'))
        .set(authHeader(token))
        .send({ to: '+919876543210', name: 'utility', bodyParams: ['Asha'] });

      expect(res.status).toBe(200);
      const calls = await mockControl.getCalls('whatsapp:sendTemplate');
      expect(calls[0].body).toMatchObject({ name: 'newtemp', language: 'en_US', bodyParams: ['Asha'] });
    });

    it('rejects a template that is not approved', async () => {
      const res = await agent
        .post(apiPath('/messages/sendTemplate'))
        .set(authHeader(token))
        .send({ to: '+919876543210', name: 'welcome_template' });

      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/not approved/);
      expect(await mockControl.getCalls('whatsapp:sendTemplate')).toEqual([]);
    });

    it('rejects the wrong number of bodyParams', async () => {
      const res = await agent
        .post(apiPath('/messages/sendTemplate'))
        .set(authHeader(token))
        .send({ to: '+919876543210', name: 'newtemp' });

      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/needs exactly 1 bodyParams/);
    });

    it('rejects bodyParams that is not an array', async () => {
      const res = await agent
        .post(apiPath('/messages/sendTemplate'))
        .set(authHeader(token))
        .send({ to: '+919876543210', name: 'welcome_template', bodyParams: 'not-an-array' });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ success: false, message: 'bodyParams must be an array' });
    });

    it('rejects a missing name with 400', async () => {
      const res = await agent
        .post(apiPath('/messages/sendTemplate'))
        .set(authHeader(token))
        .send({ to: '+919876543210' });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ success: false, message: 'name (template name) is required' });
    });
  });

  describe('POST /messages/sendBulkTemplate', () => {
    it('sends each recipient through the WhatsApp backend and reports per-recipient results', async () => {
      const res = await agent
        .post(apiPath('/messages/sendBulkTemplate'))
        .set(authHeader(token))
        .send({
          name: 'newtemp',
          recipients: [
            { phone: '+919876543210', user_name: 'A', bodyParams: ['A'] },
            { phone: '9876543211', bodyParams: ['B'] }
          ]
        });

      expect(res.status).toBe(200);
      const calls = await mockControl.getCalls('whatsapp:sendTemplate');
      expect(calls.map(c => c.body)).toEqual([
        { to: '919876543210', name: 'newtemp', language: 'en_US', bodyParams: ['A'], user_name: 'A' },
        { to: '919876543211', name: 'newtemp', language: 'en_US', bodyParams: ['B'], user_name: '' }
      ]);
      expect(res.body).toMatchObject({ success: true, total: 2, successful: 2, failed: 0, unconfirmed: 0 });
      expect(res.body.details[0]).toMatchObject({
        recipient: '919876543210', user_name: 'A', status: 'success', delivery_status: 'delivered', message_id: 'mock-log-1'
      });
    });

    it('keeps going after a recipient fails and counts unconfirmed sends separately', async () => {
      await mockControl.configure('whatsapp:sendTemplate', 200, { success: false, data: { error: 'Server Error' } });

      const res = await agent
        .post(apiPath('/messages/sendBulkTemplate'))
        .set(authHeader(token))
        .send({ name: 'newtemp', recipients: [{ phone: '9876543210', bodyParams: ['A'] }, { phone: '9876543211', bodyParams: ['B'] }] });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ total: 2, successful: 1, failed: 0, unconfirmed: 1 });
      expect(res.body.details.map(d => d.status)).toEqual(['unconfirmed', 'success']);
    });

    it('rejects more than 10 recipients in one request', async () => {
      const recipients = Array.from({ length: 11 }, (_, i) => ({ phone: `98765432${String(i).padStart(2, '0')}`, bodyParams: ['A'] }));

      const res = await agent
        .post(apiPath('/messages/sendBulkTemplate'))
        .set(authHeader(token))
        .send({ name: 'newtemp', recipients });

      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/At most 10 recipients/);
      expect(await mockControl.getCalls('whatsapp:sendTemplate')).toEqual([]);
    });

    it('rejects recipients with the wrong number of bodyParams', async () => {
      const res = await agent
        .post(apiPath('/messages/sendBulkTemplate'))
        .set(authHeader(token))
        .send({ name: 'newtemp', recipients: [{ phone: '+919876543210', bodyParams: ['A'] }, { phone: '+919876543211' }] });

      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/1 recipient\(s\) have a different number/);
    });

    it('drops recipients with no phone and rejects if none remain', async () => {
      const res = await agent
        .post(apiPath('/messages/sendBulkTemplate'))
        .set(authHeader(token))
        .send({ name: 'welcome_template', recipients: [{ user_name: 'No Phone' }] });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        success: false,
        message: 'No valid recipients found (each recipient must have a phone number)'
      });
    });

    it('rejects a missing/empty recipients array', async () => {
      const res = await agent
        .post(apiPath('/messages/sendBulkTemplate'))
        .set(authHeader(token))
        .send({ name: 'welcome_template', recipients: [] });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ success: false, message: 'recipients must be a non-empty array' });
    });
  });

  describe('POST /notifications/whatsapp/bulk', () => {
    it('sends bulk plain-text messages with the default delay', async () => {
      await mockControl.configure('whatsapp:sendBulk', 200, { queued: 2 });

      const res = await agent
        .post(apiPath('/notifications/whatsapp/bulk'))
        .set(authHeader(token))
        .send({ text: 'Reminder', recipients: ['+919876543210', '+919876543211'] });

      expect(res.status).toBe(200);
      const calls = await mockControl.getCalls('whatsapp:sendBulk');
      expect(calls[0].body).toMatchObject({ text: 'Reminder', recipients: ['+919876543210', '+919876543211'], delay_seconds: 1 });
    });

    it('rejects a missing text with 400', async () => {
      const res = await agent
        .post(apiPath('/notifications/whatsapp/bulk'))
        .set(authHeader(token))
        .send({ recipients: ['+919876543210'] });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ success: false, message: 'text is required' });
    });
  });
});
