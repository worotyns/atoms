import { Atom, PropertiesOnly } from 'atoms';

export class Product extends Atom<Product> {
  static readonly type = 'product';

  public sku = '';
  public name = '';
  public priceCents = 0;
  public stock = 0;
  public createdAt: Date = new Date();

  static deserialize(value: PropertiesOnly<Product>): Product {
    return Object.assign(new Product(), value);
  }
}
