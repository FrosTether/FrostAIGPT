// Ways to text a code. `ready` says whether its secrets are set. A sender with makesOwnCodes picks
// and checks the code itself; the others are handed one. Errors must not contain the number or code.
const basic = (user, pass) => 'Basic ' + btoa(user + ':' + pass);
const TIMEOUT = 10_000;

// SMS Gateway for Android (sms-gate.app): the text goes out from your own phone and SIM.
const smsgate = {
  ready: (env) => !!(env.SMSGATE_USER && env.SMSGATE_PASSWORD),
  async send(env, number, code) {
    const url = env.SMSGATE_URL || 'https://api.sms-gate.app/3rdparty/v1/messages';
    const res = await fetch(url, {
      method: 'POST',
      signal: AbortSignal.timeout(TIMEOUT),
      headers: { authorization: basic(env.SMSGATE_USER, env.SMSGATE_PASSWORD), 'content-type': 'application/json' },
      body: JSON.stringify({
        textMessage: { text: `Your Frosted Messenger code is ${code}. Don't share it with anyone.` },
        phoneNumbers: [number],
        ttl: 600,
        priority: 100,
      }),
    });
    if (!res.ok) throw new Error('smsgate answered ' + res.status);
  },
};

// Twilio Verify: paid, sends and checks its own six-digit codes.
const twilio = {
  makesOwnCodes: true,
  ready: (env) => !!(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_VERIFY_SID),
  call(env, path, form) {
    return fetch(`https://verify.twilio.com/v2/Services/${env.TWILIO_VERIFY_SID}/${path}`, {
      method: 'POST',
      signal: AbortSignal.timeout(TIMEOUT),
      headers: { authorization: basic(env.TWILIO_ACCOUNT_SID, env.TWILIO_AUTH_TOKEN) },
      body: new URLSearchParams(form),
    });
  },
  async send(env, number) {
    const res = await this.call(env, 'Verifications', { To: number, Channel: 'sms' });
    if (!res.ok) throw new Error('twilio answered ' + res.status);
  },
  async check(env, number, code) {
    const res = await this.call(env, 'VerificationCheck', { To: number, Code: code });
    if (res.status === 404) return false; // Twilio has already used up or expired this code.
    if (!res.ok) throw new Error('twilio answered ' + res.status);
    return (await res.json()).status === 'approved';
  },
};

export const senders = { smsgate, twilio };
