const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createServer } = require('node:http');

// Forward only intents created by this test. Keep Stripe CLI's original bytes
// and signature, and never log its output (it contains the signing secret).
exports.startListener = async function startListener(key, url, cleanup) {
  const expected = new Set();
  const events = new Map();
  const relay = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      const event = JSON.parse(body);
      const id = event.data.object.id;
      if (!expected.has(id) || event.type !== 'payment_intent.succeeded') {
        return res.writeHead(204).end();
      }
      const response = await fetch(url + '/webhooks/stripe', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'stripe-signature': req.headers['stripe-signature'],
        },
        body,
      });
      if (response.ok) events.set(id, event);
      res.writeHead(response.status).end();
    } catch {
      res.writeHead(400).end();
    }
  });
  relay.listen(0, '127.0.0.1');
  await once(relay, 'listening');
  cleanup.push(() => relay.close());
  const child = spawn('stripe', [
    'listen', '--skip-update', '--color', 'off', '--events', 'payment_intent.succeeded',
    '--forward-to', 'http://127.0.0.1:' + relay.address().port + '/events',
  ], { env: { ...process.env, STRIPE_API_KEY: key }, stdio: ['ignore', 'pipe', 'pipe'] });
  cleanup.push(async () => {
    if (child.exitCode === null && child.kill('SIGTERM')) await once(child, 'exit');
  });
  const secret = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Stripe CLI listener timed out')), 25000);
    let buffer = '';
    const read = (data) => {
      buffer = (buffer + data.toString()).slice(-2048);
      const match = buffer.match(/whsec_[a-zA-Z0-9]+(?=\s|\[)/);
      if (match) {
        clearTimeout(timer);
        child.stdout.off('data', read);
        child.stderr.off('data', read);
        child.stdout.resume();
        child.stderr.resume();
        resolve(match[0]);
      }
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    const stop = () => {
      clearTimeout(timer);
      reject(new Error('Stripe CLI failed. Check installation and test credentials.'));
    };
    child.once('error', stop);
    child.once('exit', stop);
  });
  return { secret, expected, events };
};
