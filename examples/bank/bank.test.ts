import { assert, assertEquals, assertThrows } from 'asserts';
import { createMemory } from 'atoms';
import { createRpcRouter, RpcContext } from 'atoms/app';
import { Account } from './account.ts';
import { applyDailyInterest, createBankService } from './bank.ts';

const context: RpcContext = {
  actor: 'teller',
  scopes: ['bank.read', 'bank.write', 'bank.admin'],
};

function setup() {
  const store = createMemory('/tmp/atoms-bank');
  const service = createBankService(store, { annualRateBps: 365 });
  const router = createRpcRouter([service]);

  async function call<T = Account>(
    method: string,
    args: unknown,
  ): Promise<T> {
    const response = await router(
      { service: 'bank', method, args },
      context,
    );

    if (!response.ok) {
      throw new Error(`${response.error.code}: ${response.error.message}`);
    }

    return response.result as T;
  }

  return { store, router, call };
}

Deno.test('bank: deposit, credit, withdraw and debit', async () => {
  const { call } = setup();

  const account = await call('open', {
    owner: 'mati',
    initialDepositCents: 10_000,
  });

  assertEquals(account.balanceCents, 10_000);

  assertEquals(
    (await call('deposit', { id: account.identity, amountCents: 5_000 }))
      .balanceCents,
    15_000,
  );
  assertEquals(
    (await call('credit', { id: account.identity, amountCents: 500 }))
      .balanceCents,
    15_500,
  );
  assertEquals(
    (await call('withdraw', { id: account.identity, amountCents: 2_000 }))
      .balanceCents,
    13_500,
  );
  assertEquals(
    (await call('debit', { id: account.identity, amountCents: 500 }))
      .balanceCents,
    13_000,
  );

  assertThrows(
    () => {
      const account = new Account();
      account.withdraw(1);
    },
    Error,
    'Insufficient funds',
  );
});

Deno.test('bank: daily interest is idempotent per UTC day', async () => {
  const { store, call } = setup();

  const account = await call('open', {
    owner: 'mati',
    initialDepositCents: 100_000,
  });

  account.lastInterestDate = '2024-01-01';
  await store.collection(Account).save(account);

  const first = await applyDailyInterest(
    store,
    365,
    new Date('2024-01-02T00:05:00.000Z'),
  );

  assertEquals(first.interestCents, 10);
  assertEquals(
    (await store.collection(Account).get(account.identity)).balanceCents,
    100_010,
  );

  const second = await applyDailyInterest(
    store,
    365,
    new Date('2024-01-02T23:59:00.000Z'),
  );

  assertEquals(second.interestCents, 0);

  const third = await applyDailyInterest(
    store,
    365,
    new Date('2024-01-03T00:05:00.000Z'),
  );

  assertEquals(third.interestCents, 10);
});

Deno.test('bank: applies interest through the service method', async () => {
  const { store, call } = setup();

  const account = await call('open', {
    owner: 'mati',
    initialDepositCents: 73_000,
  });

  account.lastInterestDate = '2024-01-01';
  await store.collection(Account).save(account);

  const result = await call<{
    accounts: number;
    changed: number;
    interestCents: number;
  }>('applyInterest', { asOf: '2024-01-02T00:00:00.000Z' });

  assertEquals(result.accounts, 1);
  assertEquals(result.changed, 1);
  assert(result.interestCents >= 1);
});
