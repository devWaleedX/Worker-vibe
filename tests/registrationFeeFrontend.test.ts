import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ApiError } from '../src/lib/api.ts';
import {
  IDENTITY_VERIFICATION_ROUTE_EXISTS,
  canSubmitDemoConfirmation,
  executeDemoFeeConfirmationFlow,
  fetchRegistrationFeeStatus,
  formatRegistrationFee,
  getFriendlyRegistrationFeeError,
  getPostDemoConfirmationRedirect,
  getRegistrationFeeAccessDecision,
  isFeeReallyPaid,
  submitDemoFeeConfirmation,
  type RegistrationFeeStatusResponse
} from '../src/auth/registrationFeeUtils.ts';

function makeStatus(
  overrides: Partial<RegistrationFeeStatusResponse> = {}
): RegistrationFeeStatusResponse {
  return {
    status: 'UNPAID',
    mode: 'NONE',
    amountCents: 100,
    currency: 'USD',
    updatedAt: null,
    isPaid: false,
    isExempt: false,
    demoModeEnabled: true,
    ...overrides
  };
}

async function runTests() {
  // 1. Formatting and safe post-confirmation behavior
  assert.equal(formatRegistrationFee(100, 'USD'), '$1.00 USD');
  assert.equal(formatRegistrationFee(250, 'USD'), '$2.50 USD');
  assert.equal(IDENTITY_VERIFICATION_ROUTE_EXISTS, false);
  assert.equal(getPostDemoConfirmationRedirect(), null);

  // 2. Access restrictions: Worker-only, verified email & phone, non-legacy
  assert.deepEqual(getRegistrationFeeAccessDecision(null), {
    allowed: false,
    redirectTo: '/auth?mode=login'
  });
  assert.deepEqual(
    getRegistrationFeeAccessDecision({
      role: 'COMPANY',
      emailVerified: true,
      phoneVerified: true,
      isLegacyAccount: false
    }),
    { allowed: false, redirectTo: '/company/dashboard' }
  );
  assert.deepEqual(
    getRegistrationFeeAccessDecision({
      role: 'ADMIN',
      emailVerified: true,
      phoneVerified: true,
      isLegacyAccount: false
    }),
    { allowed: false, redirectTo: '/admin/dashboard' }
  );
  assert.deepEqual(
    getRegistrationFeeAccessDecision({
      role: 'SUPER_ADMIN',
      emailVerified: true,
      phoneVerified: true,
      isLegacyAccount: false
    }),
    { allowed: false, redirectTo: '/admin/dashboard' }
  );
  assert.deepEqual(
    getRegistrationFeeAccessDecision({
      role: 'USER',
      emailVerified: true,
      phoneVerified: true,
      isLegacyAccount: true
    }),
    { allowed: false, redirectTo: '/dashboard' }
  );
  assert.deepEqual(
    getRegistrationFeeAccessDecision({
      role: 'USER',
      emailVerified: false,
      phoneVerified: false,
      isLegacyAccount: false
    }),
    { allowed: false, redirectTo: '/verify-email' }
  );
  assert.deepEqual(
    getRegistrationFeeAccessDecision({
      role: 'USER',
      emailVerified: true,
      phoneVerified: false,
      isLegacyAccount: false
    }),
    { allowed: false, redirectTo: '/verify-phone' }
  );
  assert.deepEqual(
    getRegistrationFeeAccessDecision({
      role: 'USER',
      emailVerified: true,
      phoneVerified: true,
      isLegacyAccount: false
    }),
    { allowed: true, redirectTo: null }
  );

  // 3. No false PAID state & submit eligibility rules
  assert.equal(isFeeReallyPaid(makeStatus()), false);
  assert.equal(
    isFeeReallyPaid(makeStatus({ status: 'DEMO_COMPLETED', mode: 'DEMO', isPaid: true })),
    false,
    'DEMO_COMPLETED must never be treated as PAID even if a payload mistakenly sets isPaid'
  );
  assert.equal(
    isFeeReallyPaid(makeStatus({ status: 'PAID', mode: 'DEMO' })),
    false
  );
  assert.equal(
    isFeeReallyPaid(makeStatus({ status: 'PAID', mode: 'LIVE', isPaid: true })),
    true
  );

  assert.equal(canSubmitDemoConfirmation(makeStatus()), true);
  assert.equal(canSubmitDemoConfirmation(makeStatus({ demoModeEnabled: false })), false);
  assert.equal(canSubmitDemoConfirmation(makeStatus({ status: 'DEMO_COMPLETED', mode: 'DEMO' })), false);
  assert.equal(canSubmitDemoConfirmation(makeStatus({ status: 'PAID', mode: 'LIVE', isPaid: true })), false);
  assert.equal(canSubmitDemoConfirmation(makeStatus({ isExempt: true })), false);
  assert.equal(canSubmitDemoConfirmation(null), false);

  // 4. Mocked API integration (zero real payments)
  const origFetch = globalThis.fetch;
  try {
    const calls: Array<{ url: string; method: string; body: string | null; credentials?: RequestCredentials }> = [];
    let nextStatus = makeStatus();
    let confirmMode: 'ok' | 'fail500' | 'alreadyDemo' | 'badPaidResponse' = 'ok';

    globalThis.fetch = async (input, init) => {
      const url = String(input);
      const method = String(init?.method ?? 'GET');
      const body = init?.body ? String(init.body) : null;
      calls.push({ url, method, body, credentials: init?.credentials });

      if (url.endsWith('/auth/registration-fee/status')) {
        return new Response(JSON.stringify(nextStatus), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }

      if (url.endsWith('/auth/registration-fee/demo-confirm')) {
        assert.equal(method, 'POST');
        assert.equal(body, '{}', 'Demo confirm must send strictly an empty JSON body');

        if (confirmMode === 'fail500') {
          return new Response(
            JSON.stringify({ error: 'Temporary server error.' }),
            { status: 500, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (confirmMode === 'alreadyDemo') {
          return new Response(
            JSON.stringify({
              success: false,
              code: 'ALREADY_DEMO_COMPLETED',
              alreadyCompleted: true,
              demoMode: true,
              realPaymentProcessed: false,
              isPaid: false,
              status: 'DEMO_COMPLETED',
              mode: 'DEMO',
              amountCents: 100,
              currency: 'USD',
              updatedAt: '2026-12-24T01:40:00.000Z',
              error: 'Demo registration fee confirmation was already completed.'
            }),
            { status: 409, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (confirmMode === 'badPaidResponse') {
          return new Response(
            JSON.stringify({
              success: true,
              demoMode: true,
              realPaymentProcessed: false,
              isPaid: true,
              status: 'PAID',
              mode: 'LIVE',
              amountCents: 100,
              currency: 'USD',
              updatedAt: '2026-12-24T01:40:00.000Z',
              message: 'Unexpected'
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            success: true,
            demoMode: true,
            realPaymentProcessed: false,
            isPaid: false,
            status: 'DEMO_COMPLETED',
            mode: 'DEMO',
            amountCents: 100,
            currency: 'USD',
            updatedAt: '2026-12-24T01:42:00.000Z',
            message: 'DEMO mode confirmation recorded for the $1 USD registration fee. No real payment was made.'
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response(JSON.stringify({ error: 'Unexpected URL' }), { status: 404 });
    };

    // 4a. Status loading sends credentials
    const loaded = await fetchRegistrationFeeStatus();
    assert.equal(loaded.status, 'UNPAID');
    assert.equal(loaded.amountCents, 100);
    assert.equal(calls[calls.length - 1]?.credentials, 'include');

    // 4b. Feature flag disabled -> never calls POST demo-confirm
    nextStatus = makeStatus({ demoModeEnabled: false });
    const countBeforeDisabled = calls.length;
    const disabledOutcome = await executeDemoFeeConfirmationFlow();
    assert.equal(disabledOutcome.outcome, 'DEMO_DISABLED');
    assert.equal(calls.length, countBeforeDisabled + 1);

    // 4c. Already DEMO_COMPLETED -> never calls POST demo-confirm (duplicate prevention)
    nextStatus = makeStatus({
      status: 'DEMO_COMPLETED',
      mode: 'DEMO',
      updatedAt: '2026-12-24T01:39:00.000Z'
    });
    const countBeforeDemoDone = calls.length;
    const doneOutcome = await executeDemoFeeConfirmationFlow();
    assert.equal(doneOutcome.outcome, 'ALREADY_DEMO_COMPLETED');
    assert.equal(doneOutcome.status.isPaid, false);
    assert.equal(calls.length, countBeforeDemoDone + 1);

    // 4d. Already PAID -> never calls POST demo-confirm
    nextStatus = makeStatus({ status: 'PAID', mode: 'LIVE', isPaid: true });
    const countBeforePaid = calls.length;
    const paidOutcome = await executeDemoFeeConfirmationFlow();
    assert.equal(paidOutcome.outcome, 'ALREADY_PAID');
    assert.equal(calls.length, countBeforePaid + 1);

    // 4e. API failure does NOT simulate success; retry succeeds cleanly
    nextStatus = makeStatus({ demoModeEnabled: true });
    confirmMode = 'fail500';
    await assert.rejects(
      () => executeDemoFeeConfirmationFlow(),
      (err: unknown) => err instanceof ApiError && err.status === 500
    );

    confirmMode = 'ok';
    const confirmed = await executeDemoFeeConfirmationFlow();
    assert.equal(confirmed.outcome, 'CONFIRMED');
    if (confirmed.outcome === 'CONFIRMED') {
      assert.equal(confirmed.confirmation.realPaymentProcessed, false);
      assert.equal(confirmed.confirmation.isPaid, false);
      assert.equal(confirmed.status.status, 'DEMO_COMPLETED');
      assert.equal(confirmed.status.mode, 'DEMO');
      assert.equal(confirmed.status.isPaid, false);
    }

    // 4f. Backend 409 ALREADY_DEMO_COMPLETED transitions safely with isPaid: false
    confirmMode = 'alreadyDemo';
    const alreadyRes = await executeDemoFeeConfirmationFlow();
    assert.equal(alreadyRes.outcome, 'ALREADY_DEMO_COMPLETED');
    assert.equal(alreadyRes.status.status, 'DEMO_COMPLETED');
    assert.equal(alreadyRes.status.mode, 'DEMO');
    assert.equal(alreadyRes.status.isPaid, false);

    // 4g. Unexpected server response claiming PAID/LIVE is rejected
    confirmMode = 'badPaidResponse';
    await assert.rejects(
      () => submitDemoFeeConfirmation(),
      (err: unknown) => err instanceof ApiError && err.code === 'INVALID_DEMO_RESPONSE'
    );
  } finally {
    globalThis.fetch = origFetch;
  }

  // 5. Friendly error copy
  assert.match(getFriendlyRegistrationFeeError('DEMO_MODE_DISABLED'), /disabled/i);
  assert.match(getFriendlyRegistrationFeeError('ALREADY_DEMO_COMPLETED'), /no real payment/i);
  assert.match(getFriendlyRegistrationFeeError('REGISTRATION_FEE_EXEMPT'), /exempt/i);

  // 6. Static UI contract checks (copy, route registration, no card/bank inputs)
  const appSource = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
  assert.match(appSource, /path="\/registration-fee"/);
  assert.match(appSource, /<RegistrationFeePage\s*\/>/);
  assert.doesNotMatch(appSource, /path="\/identity-verification"/);

  const pageSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/auth/RegistrationFeePage.tsx'),
    'utf8'
  );
  assert.match(pageSource, /Complete Your Registration/);
  assert.match(pageSource, /One-Time Registration Fee/);
  assert.match(pageSource, /DEMO MODE — NO REAL PAYMENT/);
  assert.match(pageSource, /No money will be charged\./);
  assert.match(pageSource, /No card or bank details are required\./);
  assert.match(pageSource, /This is a temporary demo confirmation\./);
  assert.match(pageSource, /Real payment gateway will be integrated later\./);
  assert.match(pageSource, /Continue \(Demo Mode\)/);
  assert.match(pageSource, /Demo registration fee step completed\. No real payment was made\./);
  assert.doesNotMatch(pageSource, /<input\b/i, 'RegistrationFeePage must not render any form inputs (no card/bank collection)');
  assert.doesNotMatch(pageSource, /cardNumber|cvv|routingNumber|iban|stripe/i);

  console.log('PASS: registrationFeeFrontend tests');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
