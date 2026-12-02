import { Atom, PropertiesOnly } from 'atoms';

export interface CartItem {
  sku: string;
  quantity: number;
  unitPriceCents: number;
}

export class Cart extends Atom<Cart> {
  static readonly type = 'cart';

  public owner = '';
  public items: CartItem[] = [];
  public updatedAt: Date = new Date();

  static deserialize(value: PropertiesOnly<Cart>): Cart {
    return Object.assign(new Cart(), value);
  }

  add(item: CartItem): this {
    if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
      throw new Error('Quantity must be a positive integer');
    }

    const existing = this.items.find((current) => current.sku === item.sku);

    if (existing) {
      existing.quantity += item.quantity;
      existing.unitPriceCents = item.unitPriceCents;
    } else {
      this.items.push({ ...item });
    }

    this.updatedAt = new Date();
    return this;
  }

  remove(sku: string): this {
    this.items = this.items.filter((item) => item.sku !== sku);
    this.updatedAt = new Date();
    return this;
  }

  clear(): this {
    this.items = [];
    this.updatedAt = new Date();
    return this;
  }

  totalCents(): number {
    return this.items.reduce(
      (total, item) => total + item.quantity * item.unitPriceCents,
      0,
    );
  }
}
