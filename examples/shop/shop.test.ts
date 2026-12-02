import { assertEquals, assertRejects } from 'asserts';
import { createMemory } from 'atoms';
import { createRpcRouter, RpcContext } from 'atoms/app';
import { Cart } from './cart.ts';
import { Order } from './order.ts';
import { Product } from './product.ts';
import { createShopService } from './shop.ts';

const context: RpcContext = {
  actor: 'admin',
  scopes: ['shop.read', 'shop.write', 'shop.admin'],
};

function setup() {
  const store = createMemory('/tmp/atoms-shop');
  const service = createShopService(store);
  const router = createRpcRouter([service]);

  async function call<T>(method: string, args: unknown): Promise<T> {
    const response = await router(
      { service: 'shop', method, args },
      context,
    );

    if (!response.ok) {
      throw new Error(`${response.error.code}: ${response.error.message}`);
    }

    return response.result as T;
  }

  return { store, router, call };
}

Deno.test('shop: cart -> checkout -> order', async () => {
  const { call } = setup();

  const product = await call<Product>('createProduct', {
    sku: 'keyboard',
    name: 'Mechanical keyboard',
    priceCents: 25_000,
    stock: 5,
  });

  const cart = await call<Cart>('addToCart', {
    owner: 'mati',
    sku: product.sku,
    quantity: 2,
  });

  assertEquals(cart.items.length, 1);
  assertEquals(cart.totalCents(), 50_000);

  const order = await call<Order>('checkout', { owner: 'mati' });
  assertEquals(order.status, 'pending');
  assertEquals(order.totalCents, 50_000);
  assertEquals(order.items[0].quantity, 2);

  const after = await call<Product>('getProduct', { sku: 'keyboard' });
  assertEquals(after.stock, 3);

  const emptyCart = await call<Cart>('getCart', { owner: 'mati' });
  assertEquals(emptyCart.items, []);

  const orders = await call<Order[]>('listOrders', { owner: 'mati' });
  assertEquals(orders.length, 1);
  assertEquals(orders[0].identity, order.identity);
});

Deno.test('shop: checkout validates all stock before touching it', async () => {
  const { store, call } = setup();

  await call('createProduct', {
    sku: 'mouse',
    name: 'Mouse',
    priceCents: 5_000,
    stock: 3,
  });

  await call('addToCart', {
    owner: 'mati',
    sku: 'mouse',
    quantity: 3,
  });

  // Simulate another shopper buying in the meantime.
  const product = await call<Product>('getProduct', { sku: 'mouse' });
  product.stock = 1;
  await store.collection(Product).save(product);

  await assertRejects(
    () => call('checkout', { owner: 'mati' }),
    Error,
    'conflict',
  );

  const after = await call<Product>('getProduct', { sku: 'mouse' });
  assertEquals(after.stock, 1);
});

Deno.test('shop: pay, ship and cancel transitions', async () => {
  const { call } = setup();

  await call('createProduct', {
    sku: 'desk',
    name: 'Desk',
    priceCents: 100_000,
    stock: 2,
  });

  await call('addToCart', {
    owner: 'mati',
    sku: 'desk',
    quantity: 2,
  });

  const order = await call<Order>('checkout', { owner: 'mati' });
  assertEquals(
    (await call<Product>('getProduct', { sku: 'desk' })).stock,
    0,
  );

  const paid = await call<Order>('payOrder', {
    owner: 'mati',
    orderId: order.identity,
  });
  assertEquals(paid.status, 'paid');

  const shipped = await call<Order>('shipOrder', {
    orderId: order.identity,
  });
  assertEquals(shipped.status, 'shipped');

  await assertRejects(
    () =>
      call('cancelOrder', {
        owner: 'mati',
        orderId: order.identity,
      }),
    Error,
    'conflict',
  );
});

Deno.test('shop: cancelling a pending order returns stock', async () => {
  const { call } = setup();

  await call('createProduct', {
    sku: 'lamp',
    name: 'Lamp',
    priceCents: 7_500,
    stock: 2,
  });

  await call('addToCart', {
    owner: 'mati',
    sku: 'lamp',
    quantity: 2,
  });

  const order = await call<Order>('checkout', { owner: 'mati' });
  assertEquals(
    (await call<Product>('getProduct', { sku: 'lamp' })).stock,
    0,
  );

  const cancelled = await call<Order>('cancelOrder', {
    owner: 'mati',
    orderId: order.identity,
  });
  assertEquals(cancelled.status, 'cancelled');
  assertEquals(
    (await call<Product>('getProduct', { sku: 'lamp' })).stock,
    2,
  );
});
