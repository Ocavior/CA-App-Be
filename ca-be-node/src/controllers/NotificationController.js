// controllers/NotificationController.js
const axios = require('axios');
const { EmailApiService } = require('../services/EmailApiService');
const { resolveTemplate } = require('../config/whatsappTemplates');
const WapBlasterService = require('../services/WapBlasterService');

const WHATSAPP_API_BASE = process.env.WHATSAPP_API_BASE_URL ||
  'https://whatsapp-backend-ln7k.onrender.com/api/whatsapp';
const WHATSAPP_BULK_API = `${WHATSAPP_API_BASE}/send/bulk`;
const WHATSAPP_SEND_TEXT_API = `${WHATSAPP_API_BASE}/send/text`;

async function sendBulkWhatsapp(request, context) {
  try {
    const payload = (await request.json()) || {};
    const { text, recipients, delay_seconds = 1 } = payload;

    // -------- Validation --------
    if (!text || typeof text !== 'string') {
      return {
        status: 400,
        jsonBody: {
          success: false,
          message: 'text is required'
        }
      };
    }

    if (!Array.isArray(recipients) || recipients.length === 0) {
      return {
        status: 400,
        jsonBody: {
          success: false,
          message: 'recipients must be a non-empty array'
        }
      };
    }

    // Format recipients as strings
    const formattedRecipients = recipients
      .filter(r => r)
      .map(r => String(r));

    if (formattedRecipients.length === 0) {
      return {
        status: 400,
        jsonBody: {
          success: false,
          message: 'No valid recipients found'
        }
      };
    }

    // -------- External API Call --------
    let response;
    try {
      response = await axios.post(
        WHATSAPP_BULK_API,
        {
          recipients: formattedRecipients,
          text,
          delay_seconds
        },
        {
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json'
          },
          timeout: 15000
        }
      );
    } catch (apiError) {
      context.error(
        'WhatsApp bulk API failed:',
        apiError.response?.data || apiError.message
      );

      return {
        status: apiError.response?.status || 502,
        jsonBody: {
          success: false,
          message: 'WhatsApp bulk send failed',
          error: apiError.response?.data || 'External API error'
        }
      };
    }

    // -------- Success --------
    return {
      status: 200,
      jsonBody: {
        success: true,
        message: 'WhatsApp messages sent successfully',
        data: response.data
      }
    };
  } catch (err) {
    context.error('Send bulk WhatsApp error:', err);

    return {
      status: 500,
      jsonBody: {
        success: false,
        message: 'Failed to send WhatsApp messages'
      }
    };
  }
}

async function sendWhatsappMessage(request, context) {
  try {
    const payload = (await request.json()) || {};
    const { to, text, user_name } = payload;

    // -------- Validation --------
    if (!to) {
      return {
        status: 400,
        jsonBody: {
          success: false,
          message: 'to (phone number) is required'
        }
      };
    }

    if (!text) {
      return {
        status: 400,
        jsonBody: {
          success: false,
          message: 'text is required'
        }
      };
    }

    // Build request body
    const requestBody = {
      to: String(to),
      text,
      user_name: user_name || ''
    };

    // -------- External API Call --------
    let response;
    try {
      response = await axios.post(
        WHATSAPP_SEND_TEXT_API,
        requestBody,
        {
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json'
          },
          timeout: 15000
        }
      );
    } catch (apiError) {
      context.error(
        'WhatsApp send API failed:',
        apiError.response?.data || apiError.message
      );

      return {
        status: apiError.response?.status || 502,
        jsonBody: {
          success: false,
          message: 'WhatsApp message send failed',
          error: apiError.response?.data || 'External API error'
        }
      };
    }

    // -------- Success --------
    return {
      status: 200,
      jsonBody: {
        success: true,
        message: 'WhatsApp message sent successfully',
        data: response.data
      }
    };
  } catch (err) {
    context.error('Send WhatsApp message error:', err);

    return {
      status: 500,
      jsonBody: {
        success: false,
        message: 'Failed to send WhatsApp message'
      }
    };
  }
}

async function sendBulkEmail(request, context) {
  try {
    const payload = (await request.json()) || {};
    const { emails, subject, message, from } = payload;

    const result = await EmailApiService.sendBulkSimpleEmails({
      emails,
      subject,
      message,
      from
    });

    return {
      status: 200,
      jsonBody: {
        success: true,
        message: 'Bulk email process completed',
        data: result
      }
    };
  } catch (err) {
    context.error('Bulk email error:', err);

    return {
      status: 400,
      jsonBody: {
        success: false,
        message: err.message || 'Failed to send bulk emails'
      }
    };
  }
}

async function getEmailLogs(request, context) {
  try {
    // Get query parameters if any filters are passed
    const url = new URL(request.url);
    const filters = {};

    // Extract any additional query parameters as filters
    url.searchParams.forEach((value, key) => {
      if (key !== 'appCode') { // appCode is already handled in the service
        filters[key] = value;
      }
    });

    const logs = await EmailApiService.getEmailLogs(filters);

    // Format response to include only specific fields
    const formattedItems = logs.data.items.map(item => ({
      _id: item._id,
      appCode: item.appCode,
      emailMessage: item.emailMessage,
      recipients: item.recipients,
      subject: item.subject,
      status: item.status,
      emailDetails: item.emailDetails,
      createdAt: item.createdAt
    }));

    return {
      status: 200,
      jsonBody: {
        success: true,
        message: 'Email logs retrieved successfully',
        data: {
          items: formattedItems,
          page: logs.data.page,
          limit: logs.data.limit,
          total: logs.data.total,
          hasMore: logs.data.hasMore
        }
      }
    };
  } catch (err) {
    context.error('Get email logs error:', err);

    return {
      status: 400,
      jsonBody: {
        success: false,
        message: err.message || 'Failed to retrieve email logs'
      }
    };
  }
}

// Bulk template sends go one recipient at a time, and a send can take several
// seconds, so each request is kept small enough to finish within Cloudflare's
// 100-second limit for proxied requests. Clients send in batches.
const MAX_BULK_TEMPLATE_RECIPIENTS = 10;

const DELIVERY_MESSAGES = {
  accepted: 'WhatsApp accepted the message',
  sent: 'WhatsApp sent the message',
  delivered: 'WhatsApp delivered the message',
  read: 'The message was delivered and read',
  unconfirmed: 'WapBlaster reported an error, but the message may still have been delivered. Check the WhatsApp chat before sending it again.'
};

function deliveryMessage(outcome) {
  return DELIVERY_MESSAGES[outcome.status] || `WhatsApp status: ${outcome.status}`;
}

async function sendWhatsappTemplate(request, context) {
  try {
    const payload = (await request.json()) || {};
    const { to, name, bodyParams, user_name } = payload;

    // -------- Validation --------
    if (!to) {
      return {
        status: 400,
        jsonBody: {
          success: false,
          message: 'to (phone number) is required'
        }
      };
    }

    if (!name) {
      return {
        status: 400,
        jsonBody: {
          success: false,
          message: 'name (template name) is required'
        }
      };
    }

    if (bodyParams && !Array.isArray(bodyParams)) {
      return {
        status: 400,
        jsonBody: {
          success: false,
          message: 'bodyParams must be an array'
        }
      };
    }

    const template = resolveTemplate(name, [bodyParams || []]);
    if (template.error) {
      return {
        status: 400,
        jsonBody: { success: false, message: template.error }
      };
    }

    // -------- Send through WapBlaster --------
    const sent = await WapBlasterService.sendTemplate({
      phone: to,
      name: template.name,
      language: template.language,
      params: bodyParams || [],
      userName: user_name
    });
    const outcome = await WapBlasterService.settle(sent, WapBlasterService.statusDelays());
    const data = {
      recipient: WapBlasterService.canonicalPhone(to),
      user_name: user_name || '',
      template: template.name,
      delivery_status: outcome.status,
      log_uid: outcome.logUid,
      error: outcome.error
    };

    if (outcome.status === 'failed') {
      context.error('WhatsApp template send failed:', outcome.error);
      return {
        status: 502,
        jsonBody: {
          success: false,
          message: `WhatsApp template send failed: ${outcome.error}`,
          data
        }
      };
    }

    if (outcome.status === 'unconfirmed') {
      context.warn('WhatsApp template send unconfirmed:', outcome.error);
    }

    return {
      status: 200,
      jsonBody: {
        success: true,
        message: deliveryMessage(outcome),
        message_id: outcome.logUid,
        data
      }
    };
  } catch (err) {
    context.error('Send WhatsApp template error:', err);
    return {
      status: 500,
      jsonBody: {
        success: false,
        message: 'Failed to send WhatsApp template message'
      }
    };
  }
}

async function sendBulkWhatsappTemplate(request, context) {
  try {
    const payload = (await request.json()) || {};
    const { recipients, name, delay_seconds = 1 } = payload;

    // -------- Validation --------
    if (!name || typeof name !== 'string') {
      return {
        status: 400,
        jsonBody: {
          success: false,
          message: 'name (template name) is required'
        }
      };
    }

    if (!Array.isArray(recipients) || recipients.length === 0) {
      return {
        status: 400,
        jsonBody: {
          success: false,
          message: 'recipients must be a non-empty array'
        }
      };
    }

    if (recipients.length > MAX_BULK_TEMPLATE_RECIPIENTS) {
      return {
        status: 400,
        jsonBody: {
          success: false,
          message: `At most ${MAX_BULK_TEMPLATE_RECIPIENTS} recipients per request; send larger lists in batches`
        }
      };
    }

    // Validate and format recipients
    const formattedRecipients = recipients
      .filter(r => r && r.phone)
      .map(r => ({
        phone: String(r.phone),
        user_name: r.user_name || '',
        bodyParams: Array.isArray(r.bodyParams) ? r.bodyParams : []
      }));

    if (formattedRecipients.length === 0) {
      return {
        status: 400,
        jsonBody: {
          success: false,
          message: 'No valid recipients found (each recipient must have a phone number)'
        }
      };
    }

    const template = resolveTemplate(name, formattedRecipients.map(r => r.bodyParams));
    if (template.error) {
      return {
        status: 400,
        jsonBody: { success: false, message: template.error }
      };
    }

    const delayMs = Math.min(Math.max(Number(delay_seconds) || 1, 1), 5) * 1000;

    // -------- Send through WapBlaster, one recipient at a time --------
    const outcomes = [];
    for (const [i, recipient] of formattedRecipients.entries()) {
      if (i > 0) await new Promise(resolve => setTimeout(resolve, delayMs));
      outcomes.push(await WapBlasterService.sendTemplate({
        phone: recipient.phone,
        name: template.name,
        language: template.language,
        params: recipient.bodyParams,
        userName: recipient.user_name
      }));
    }

    // One status check for every accepted message, after the first delay.
    const [firstDelay] = WapBlasterService.statusDelays();
    if (firstDelay !== undefined && outcomes.some(o => o.logUid && o.status === 'accepted')) {
      await new Promise(resolve => setTimeout(resolve, firstDelay));
      for (const [i, outcome] of outcomes.entries()) {
        if (!outcome.logUid || outcome.status !== 'accepted') continue;
        const latest = await WapBlasterService.getStatus(outcome.logUid);
        if (latest) outcomes[i] = { ...outcome, status: latest.status, error: latest.error };
      }
    }

    const details = formattedRecipients.map((recipient, i) => {
      const outcome = outcomes[i];
      const result = ['failed', 'unconfirmed'].includes(outcome.status) ? outcome.status : 'success';
      return {
        recipient: WapBlasterService.canonicalPhone(recipient.phone),
        user_name: recipient.user_name,
        status: result,
        delivery_status: outcome.status,
        message_id: outcome.logUid,
        error: outcome.error
      };
    });
    const count = status => details.filter(d => d.status === status).length;

    details
      .filter(d => d.status !== 'success')
      .forEach(d => context.warn(`WhatsApp bulk template ${d.status} for ${d.recipient}:`, d.error));

    return {
      status: 200,
      jsonBody: {
        success: true,
        message: 'WhatsApp template messages processed',
        total: details.length,
        successful: count('success'),
        failed: count('failed'),
        unconfirmed: count('unconfirmed'),
        details
      }
    };
  } catch (err) {
    context.error('Send bulk WhatsApp template error:', err);
    return {
      status: 500,
      jsonBody: {
        success: false,
        message: 'Failed to send bulk WhatsApp template messages'
      }
    };
  }
}

module.exports = {
  sendBulkWhatsapp,
  sendWhatsappMessage,
  sendBulkEmail,
  getEmailLogs,
  sendWhatsappTemplate,
  sendBulkWhatsappTemplate
};