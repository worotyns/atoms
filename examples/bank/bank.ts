import { dailyAt, ScheduledJob, Store } from 'atoms';
import { defineService, RpcError, ServiceDefinition } from 'atoms/app';
import { integer, isoDate, record, text } from '../shared/validation.ts';
import { Account, dayKey } from './account.ts';

export interface BankOptions {
  /** Annual interest rate in basis points. 365 bps = 3.65%. */
  annualRateBps?: number;
}

export interface BankSchedulerOptions extends BankOptions {
  hour?: number;
  minute?: number;
  onError?: (error: unknown) => void;
}

const accountSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    amountCents: { type: 'integer', minimum: 1 },
  },
  required: ['id', 'amountCents'],
} as const;

export function createBankService(
  store: Store,
  options: BankOptions = {},
): ServiceDefinition {
  const annualRateBps = options.annualRateBps ?? 365;
  const accounts = store.collection(Account);

  async function load(identity: string): Promise<Account> {
    try {
      return await accounts.get(identity);
    } catch {
      throw new RpcError('not_found', `Account "${identity}" not found`);
    }
  }

  function moneyInput(value: unknown) {
    const input = record(value);
    return {
      id: text(input.id, 'id'),
      amountCents: integer(input.amountCents, 'amountCents', { min: 1 }),
    };
  }

  async function depositMoney(input: { id: string; amountCents: number }) {
    const account = await load(input.id);
    account.deposit(input.amountCents);
    await accounts.save(account);
    return account;
  }

  async function withdrawMoney(input: { id: string; amountCents: number }) {
    const account = await load(input.id);

    try {
      account.withdraw(input.amountCents);
    } catch (error) {
      throw new RpcError(
        'conflict',
        error instanceof Error ? error.message : 'Insufficient funds',
      );
    }

    await accounts.save(account);
    return account;
  }

  return defineService({
    name: 'bank',
    description:
      'Small bank simulator: accounts, deposits, withdrawals, interest',
    methods: {
      open: {
        description: 'Open an account with an optional initial deposit',
        scopes: ['bank.write'],
        schema: {
          type: 'object',
          properties: {
            owner: { type: 'string' },
            initialDepositCents: { type: 'integer', minimum: 0 },
          },
          required: ['owner'],
        },
        input: (value) => {
          const input = record(value);
          return {
            owner: text(input.owner, 'owner', { max: 200 }),
            initialDepositCents: input.initialDepositCents === undefined
              ? 0
              : integer(input.initialDepositCents, 'initialDepositCents', {
                min: 0,
              }),
          };
        },
        handle: async (_context, input) => {
          const account = new Account();
          account.owner = input.owner;
          account.createdAt = new Date();
          account.lastInterestDate = dayKey();

          if (input.initialDepositCents > 0) {
            account.deposit(input.initialDepositCents);
          }

          await accounts.save(account);
          return account;
        },
      },

      get: {
        description: 'Get one account by identity',
        scopes: ['bank.read'],
        schema: {
          type: 'object',
          properties: { id: { type: 'string' } },
          required: ['id'],
        },
        input: (value) => {
          const input = record(value);
          return { id: text(input.id, 'id') };
        },
        handle: async (_context, input) => await load(input.id),
      },

      list: {
        description: 'List accounts, optionally filtered by owner',
        scopes: ['bank.read'],
        schema: {
          type: 'object',
          properties: { owner: { type: 'string' } },
        },
        input: (value) => {
          const input = record(value ?? {});
          return {
            owner: input.owner === undefined
              ? undefined
              : text(input.owner, 'owner', { max: 200 }),
          };
        },
        handle: async (_context, input) => {
          const all = await accounts.list();

          return input.owner
            ? all.filter((account) => account.owner === input.owner)
            : all;
        },
      },

      deposit: {
        description: 'Deposit money into an account',
        scopes: ['bank.write'],
        schema: accountSchema,
        input: moneyInput,
        handle: async (_context, input) => await depositMoney(input),
      },

      credit: {
        description: 'Alias for deposit (banking language)',
        scopes: ['bank.write'],
        schema: accountSchema,
        input: moneyInput,
        handle: async (_context, input) => await depositMoney(input),
      },

      withdraw: {
        description: 'Withdraw money from an account',
        scopes: ['bank.write'],
        schema: accountSchema,
        input: moneyInput,
        handle: async (_context, input) => await withdrawMoney(input),
      },

      debit: {
        description: 'Alias for withdraw (banking language)',
        scopes: ['bank.write'],
        schema: accountSchema,
        input: moneyInput,
        handle: async (_context, input) => await withdrawMoney(input),
      },

      applyInterest: {
        description: 'Apply daily interest to every account',
        scopes: ['bank.admin'],
        schema: {
          type: 'object',
          properties: { asOf: { type: 'string', format: 'date-time' } },
        },
        input: (value) => {
          const input = record(value ?? {});
          return { asOf: isoDate(input.asOf, 'asOf') };
        },
        handle: async (_context, input) =>
          await applyDailyInterest(store, annualRateBps, input.asOf),
      },
    },
  });
}

export async function applyDailyInterest(
  store: Store,
  annualRateBps: number,
  asOf: Date = new Date(),
): Promise<{ accounts: number; changed: number; interestCents: number }> {
  const accounts = store.collection(Account);
  const all = await accounts.list();

  let changed = 0;
  let interestCents = 0;

  for (const account of all) {
    const before = account.lastInterestDate;
    const interest = account.accrueDailyInterest(annualRateBps, asOf);

    if (interest > 0 || account.lastInterestDate !== before) {
      await accounts.save(account);
      changed++;
      interestCents += interest;
    }
  }

  return { accounts: all.length, changed, interestCents };
}

/**
 * The scheduler is deliberately outside the atom. The atom stays pure; the
 * application decides whether interest runs inside the process, a worker, or a
 * platform cron.
 */
export function createBankScheduler(
  store: Store,
  options: BankSchedulerOptions = {},
): ScheduledJob {
  return dailyAt(
    options.hour ?? 0,
    options.minute ?? 5,
    async () => {
      await applyDailyInterest(store, options.annualRateBps ?? 365);
    },
    { onError: options.onError },
  );
}
