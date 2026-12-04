// WhatsApp templates approved by Meta on the WapBlaster account for
// +91 87968 85958 (Master Brains), as listed in WapBlaster on 2026-12-04.
//
// WapBlaster accepts a template send for a name it does not have (or the wrong
// language or parameter count) and then silently drops it, so the backend only
// sends templates listed here. When a template is added or approved in
// WapBlaster, add it here with its language and its number of {{n}} variables.
const APPROVED_TEMPLATES = {
  // Marketing: "Hello sir {{1}} thanks for choosing us"
  newtemp: { language: 'en_US', params: 1 },
  // Utility: "Dear {{1}}, This is to inform you {{2}} {{3}} {{4}} {{5}} Thanks & Regards"
  text: { language: 'en_US', params: 5 },
  // Utility: "Dear {{1}}, {{2}} ... {{6}} We value your feedback ..."
  '2nd': { language: 'en_US', params: 6 },
  // Marketing: "Hi all how are you"
  test: { language: 'en_US', params: 0 }
};

// Names the app still sends that are not approved on this account, mapped to
// the approved template that takes the same parameters.
const TEMPLATE_ALIASES = {
  utility: 'newtemp'
};

// Returns { name, language } to send, or { error } explaining why the template
// cannot be sent. bodyParams lists are the parameter lists that will be sent.
function resolveTemplate(requestedName, bodyParamsLists) {
  const requested = String(requestedName).trim();
  const name = TEMPLATE_ALIASES[requested] || requested;
  const template = APPROVED_TEMPLATES[name];
  const approvedNames = Object.keys(APPROVED_TEMPLATES).join(', ');

  if (!template) {
    return {
      error: `Template "${requested}" is not approved on the WhatsApp account. Approved templates: ${approvedNames}`
    };
  }

  const wrongCount = bodyParamsLists.filter(params => params.length !== template.params).length;
  if (wrongCount > 0) {
    const who = bodyParamsLists.length > 1 ? `${wrongCount} recipient(s) have` : 'the request has';
    return {
      error: `Template "${name}" needs exactly ${template.params} bodyParams, but ${who} a different number`
    };
  }

  // Meta rejects a template whose variables are empty.
  if (bodyParamsLists.some(params => params.some(p => String(p ?? '').trim() === ''))) {
    return { error: `Template "${name}" bodyParams must not be empty` };
  }

  return { name, language: template.language };
}

module.exports = { APPROVED_TEMPLATES, TEMPLATE_ALIASES, resolveTemplate };
