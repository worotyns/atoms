import { Atom, PropertiesOnly } from 'atoms';

export function dayKey(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

/**
 * Money is stored in integer cents. Floats and banking do not mix.
 */
export class Account extends Atom<Account> {
  static readonly type = 'account';

  public owner = '';
  public balanceCents = 0;
  public createdAt: Date = new Date();
  /** Last day for which interest was applied, YYYY-MM-DD (UTC). */
  public lastInterestDate = dayKey();

  static deserialize(value: PropertiesOnly<Account>): Account {
    return Object.assign(new Account(), value);
  }

  deposit(cents: number): this {
    if (!Number.isInteger(cents) || cents <= 0) {
      throw new Error('Deposit must be a positive integer amount in cents');
    }

    this.balanceCents += cents;
    return this;
  }

  withdraw(cents: number): this {
    if (!Number.isInteger(cents) || cents <= 0) {
      throw new Error('Withdrawal must be a positive integer amount in cents');
    }
    if (cents > this.balanceCents) {
      throw new Error('Insufficient funds');
    }

    this.balanceCents -= cents;
    return this;
  }

  /** Banking language: credit = money in. */
  credit(cents: number): this {
    return this.deposit(cents);
  }

  /** Banking language: debit = money out. */
  debit(cents: number): this {
    return this.withdraw(cents);
  }

  /**
   * Applies simple daily interest for every full day since the last accrual.
   * Returns the amount added, in cents.
   */
  accrueDailyInterest(annualRateBps: number, asOf: Date = new Date()): number {
    if (!Number.isInteger(annualRateBps) || annualRateBps < 0) {
      throw new Error('Annual rate must be a non-negative integer in bps');
    }

    const today = dayKey(asOf);
    if (this.lastInterestDate >= today) return 0;

    const start = new Date(`${this.lastInterestDate}T00:00:00.000Z`);
    const end = new Date(`${today}T00:00:00.000Z`);
    const days = Math.floor(
      (end.getTime() - start.getTime()) / 86_400_000,
    );

    this.lastInterestDate = today;
    if (!Number.isFinite(days) || days <= 0) return 0;

    let total = 0;

    for (let day = 0; day < days; day++) {
      if (this.balanceCents <= 0) break;

      // floor keeps the bank from creating fractional cents
      const interest = Math.floor(
        this.balanceCents * annualRateBps / 10_000 / 365,
      );

      if (interest <= 0) break;

      this.balanceCents += interest;
      total += interest;
    }

    return total;
  }
}
