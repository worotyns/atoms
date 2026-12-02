import { Atom, PropertiesOnly } from 'atoms';
import { CartItem } from './cart.ts';

export type OrderStatus =
  | 'pending'
  | 'paid'
  | 'shipped'
  | 'cancelled';

export class Order extends Atom<Order> {
  static readonly type = 'order';

  public owner = '';
  public items: CartItem[] = [];
  public totalCents = 0;
  public status: OrderStatus = 'pending';
  public createdAt: Date = new Date();
  public paidAt?: Date;
  public shippedAt?: Date;
  public cancelledAt?: Date;

  static deserialize(value: PropertiesOnly<Order>): Order {
    return Object.assign(new Order(), value);
  }
}
