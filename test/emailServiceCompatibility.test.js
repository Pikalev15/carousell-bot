import test from 'node:test';
import assert from 'node:assert/strict';
import nodemailer from 'nodemailer';
import { sendDigestEmail } from '../src/services/emailService.js';
import { renderTopDealsDigest } from '../src/services/digestRenderer.js';

test('digest composition preserves its recipient through nested comments without SMTP', async () => {
  const transport = nodemailer.createTransport({ jsonTransport: true });
  const info = await sendDigestEmail({ subject: 'Offline compatibility check', text: 'No email is sent.' }, {
    config: {
      from: 'sender@example.test',
      to: 'Recipient (x(y) <outsider@example.invalid>) <recipient@example.test>',
    },
    transport,
  });
  assert.deepEqual(info.envelope.to, ['recipient@example.test']);
  assert.equal(JSON.parse(info.message).subject, 'Offline compatibility check');
  transport.close();
});

test('email digest displays asking-price evidence and resale estimates with explicit uncertainty', () => {
  const rendered = renderTopDealsDigest({ sections: [{ search: { query: 'RTX 3070' }, deals: [{
    listing: { title: 'RTX 3070', current_price: 250, seller_name: 'Fixture seller' }, score: 80, finalScore: 75, dealScore: 80, riskScore: 0,
    valuation: { asking_price_estimate: 320, comparable_range: { low: 300, high: 340 }, comparable_count: 5, independent_seller_count: 5,
      confidence: 'high', oldest_comparable_days: 3, resale: { estimated_asking_price: 288, estimated_profit: 28, return_on_total_cost: 0.107 }, risk_flags: [] }
  }] }] });
  assert.match(rendered.html, /Asking-price estimate S\$320/);
  assert.match(rendered.html, /range S\$300–S\$340/);
  assert.match(rendered.html, /Estimated resale asking price S\$288/);
  assert.match(rendered.html, /estimated profit S\$28/);
  assert.match(rendered.html, /estimated return 11%/);
  assert.match(rendered.html, /not confirmed sale price/);
  assert.match(rendered.text, /5 listings \/ 5 sellers/);
});
