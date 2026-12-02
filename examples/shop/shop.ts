import { Store, withKeyLock } from 'atoms';
import { defineService, RpcError, ServiceDefinition } from 'atoms/app';
import { boolean, integer, record, text } from '../shared/validation.ts';
import { Cart, CartItem } from './cart.ts';
import { Order } from './order.ts';
import { Product } from './product.ts';

export function createShopService(store: Store): ServiceDefinition {
  const products = store.collection(Product);
  const carts = store.collection(Cart);
  const orders = store.collection(Order);

  async function loadProduct(sku: string): Promise<Product> {
    const product = await products.find({
      where: (item) => item.sku === sku,
    });

    if (!product) {
      throw new RpcError('not_found', `Product "${sku}" not found`);
    }

    return product;
  }

  async function loadOrder(identity: string): Promise<Order> {
    try {
      return await orders.get(identity);
    } catch {
      throw new RpcError('not_found', `Order "${identity}" not found`);
    }
  }

  async function findCart(owner: string): Promise<Cart | null> {
    return await carts.find({ where: (cart) => cart.owner === owner });
  }

  return defineService({
    name: 'shop',
    description: 'Catalog, cart and order flow',
    methods: {
      createProduct: {
        description: 'Create a product (admin)',
        scopes: ['shop.admin'],
        schema: {
          type: 'object',
          properties: {
            sku: { type: 'string' },
            name: { type: 'string' },
            priceCents: { type: 'integer', minimum: 1 },
            stock: { type: 'integer', minimum: 0 },
          },
          required: ['sku', 'name', 'priceCents', 'stock'],
        },
        input: (value) => {
          const input = record(value);
          return {
            sku: text(input.sku, 'sku', { max: 100 }),
            name: text(input.name, 'name', { max: 200 }),
            priceCents: integer(input.priceCents, 'priceCents', { min: 1 }),
            stock: integer(input.stock, 'stock', { min: 0 }),
          };
        },
        handle: async (_context, input) => {
          const existing = await products.find({
            where: (product) => product.sku === input.sku,
          });

          if (existing) {
            throw new RpcError(
              'conflict',
              `Product "${input.sku}" already exists`,
            );
          }

          const product = Object.assign(new Product(), input, {
            createdAt: new Date(),
          });

          await products.save(product);
          return product;
        },
      },

      listProducts: {
        description: 'List products, optionally only in-stock ones',
        scopes: ['shop.read'],
        schema: {
          type: 'object',
          properties: { inStock: { type: 'boolean' } },
        },
        input: (value) => {
          const input = record(value ?? {});
          return {
            inStock: boolean(input.inStock, 'inStock', false),
          };
        },
        handle: async (_context, input) =>
          await products.list({
            where: (product) => !input.inStock || product.stock > 0,
            orderBy: (product) => product.name,
          }),
      },

      getProduct: {
        description: 'Get a product by sku',
        scopes: ['shop.read'],
        schema: {
          type: 'object',
          properties: { sku: { type: 'string' } },
          required: ['sku'],
        },
        input: (value) => {
          const input = record(value);
          return { sku: text(input.sku, 'sku', { max: 100 }) };
        },
        handle: async (_context, input) => await loadProduct(input.sku),
      },

      addToCart: {
        description: 'Add a product to the current cart',
        scopes: ['shop.write'],
        schema: {
          type: 'object',
          properties: {
            owner: { type: 'string' },
            sku: { type: 'string' },
            quantity: { type: 'integer', minimum: 1, maximum: 100 },
          },
          required: ['owner', 'sku', 'quantity'],
        },
        input: (value) => {
          const input = record(value);
          return {
            owner: text(input.owner, 'owner', { max: 200 }),
            sku: text(input.sku, 'sku', { max: 100 }),
            quantity: integer(input.quantity, 'quantity', { min: 1, max: 100 }),
          };
        },
        handle: async (_context, input) => {
          const product = await loadProduct(input.sku);

          if (product.stock < input.quantity) {
            throw new RpcError(
              'conflict',
              `Only ${product.stock} units of "${input.sku}" in stock`,
            );
          }

          const cart = await findCart(input.owner) ??
            Object.assign(new Cart(), { owner: input.owner });

          cart.add({
            sku: product.sku,
            quantity: input.quantity,
            unitPriceCents: product.priceCents,
          });

          await carts.save(cart);
          return cart;
        },
      },

      removeFromCart: {
        description: 'Remove a product from the current cart',
        scopes: ['shop.write'],
        schema: {
          type: 'object',
          properties: {
            owner: { type: 'string' },
            sku: { type: 'string' },
          },
          required: ['owner', 'sku'],
        },
        input: (value) => {
          const input = record(value);
          return {
            owner: text(input.owner, 'owner', { max: 200 }),
            sku: text(input.sku, 'sku', { max: 100 }),
          };
        },
        handle: async (_context, input) => {
          const cart = await findCart(input.owner);

          if (!cart) {
            throw new RpcError('not_found', 'Cart not found');
          }

          cart.remove(input.sku);
          await carts.save(cart);
          return cart;
        },
      },

      getCart: {
        description: 'Get the current cart (empty cart if none exists yet)',
        scopes: ['shop.read'],
        schema: {
          type: 'object',
          properties: { owner: { type: 'string' } },
          required: ['owner'],
        },
        input: (value) => {
          const input = record(value);
          return { owner: text(input.owner, 'owner', { max: 200 }) };
        },
        handle: async (_context, input) =>
          await findCart(input.owner) ??
            Object.assign(new Cart(), { owner: input.owner }),
      },

      checkout: {
        description: 'Validate stock, decrement it and create an order',
        scopes: ['shop.write'],
        schema: {
          type: 'object',
          properties: { owner: { type: 'string' } },
          required: ['owner'],
        },
        input: (value) => {
          const input = record(value);
          return { owner: text(input.owner, 'owner', { max: 200 }) };
        },
        handle: async (_context, input) => {
          // One process-level lock keeps the small example correct without
          // distributed transactions. A real shop would use reservations.
          return await withKeyLock('atoms-shop-checkout', async () => {
            const cart = await findCart(input.owner);

            if (!cart || cart.items.length === 0) {
              throw new RpcError('conflict', 'Cart is empty');
            }

            const loaded = new Map<string, Product>();

            // Validate everything first, so a failed checkout does not
            // decrement half of the stock.
            for (const item of cart.items) {
              const product = await loadProduct(item.sku);
              if (product.stock < item.quantity) {
                throw new RpcError(
                  'conflict',
                  `Only ${product.stock} units of "${item.sku}" in stock`,
                );
              }
              loaded.set(item.sku, product);
            }

            for (const item of cart.items) {
              const product = loaded.get(item.sku)!;
              product.stock -= item.quantity;
              await products.save(product);
            }

            const items: CartItem[] = cart.items.map((item) => ({ ...item }));
            const order = Object.assign(new Order(), {
              owner: input.owner,
              items,
              totalCents: cart.totalCents(),
              status: 'pending',
              createdAt: new Date(),
            });

            await orders.save(order);

            cart.clear();
            await carts.save(cart);

            return order;
          });
        },
      },

      payOrder: {
        description: 'Mark a pending order as paid (simulated payment)',
        scopes: ['shop.write'],
        schema: {
          type: 'object',
          properties: {
            owner: { type: 'string' },
            orderId: { type: 'string' },
          },
          required: ['owner', 'orderId'],
        },
        input: (value) => {
          const input = record(value);
          return {
            owner: text(input.owner, 'owner', { max: 200 }),
            orderId: text(input.orderId, 'orderId'),
          };
        },
        handle: async (_context, input) => {
          const order = await loadOrder(input.orderId);

          if (order.owner !== input.owner) {
            throw new RpcError('forbidden', 'This is not your order');
          }
          if (order.status !== 'pending') {
            throw new RpcError(
              'conflict',
              `Cannot pay an order in status "${order.status}"`,
            );
          }

          order.status = 'paid';
          order.paidAt = new Date();
          await orders.save(order);
          return order;
        },
      },

      shipOrder: {
        description: 'Mark a paid order as shipped (admin)',
        scopes: ['shop.admin'],
        schema: {
          type: 'object',
          properties: { orderId: { type: 'string' } },
          required: ['orderId'],
        },
        input: (value) => {
          const input = record(value);
          return { orderId: text(input.orderId, 'orderId') };
        },
        handle: async (_context, input) => {
          const order = await loadOrder(input.orderId);

          if (order.status !== 'paid') {
            throw new RpcError(
              'conflict',
              `Cannot ship an order in status "${order.status}"`,
            );
          }

          order.status = 'shipped';
          order.shippedAt = new Date();
          await orders.save(order);
          return order;
        },
      },

      cancelOrder: {
        description: 'Cancel a pending order and return stock',
        scopes: ['shop.write'],
        schema: {
          type: 'object',
          properties: {
            owner: { type: 'string' },
            orderId: { type: 'string' },
          },
          required: ['owner', 'orderId'],
        },
        input: (value) => {
          const input = record(value);
          return {
            owner: text(input.owner, 'owner', { max: 200 }),
            orderId: text(input.orderId, 'orderId'),
          };
        },
        handle: async (_context, input) => {
          const order = await loadOrder(input.orderId);

          if (order.owner !== input.owner) {
            throw new RpcError('forbidden', 'This is not your order');
          }
          if (order.status !== 'pending') {
            throw new RpcError(
              'conflict',
              `Cannot cancel an order in status "${order.status}"`,
            );
          }

          for (const item of order.items) {
            const product = await loadProduct(item.sku);
            product.stock += item.quantity;
            await products.save(product);
          }

          order.status = 'cancelled';
          order.cancelledAt = new Date();
          await orders.save(order);
          return order;
        },
      },

      listOrders: {
        description: 'List orders, newest first',
        scopes: ['shop.read'],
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
        handle: async (_context, input) =>
          await orders.list({
            where: (order) => !input.owner || order.owner === input.owner,
            orderBy: (order) => order.createdAt,
            order: 'desc',
          }),
      },

      getOrder: {
        description: 'Get an order by id',
        scopes: ['shop.read'],
        schema: {
          type: 'object',
          properties: { orderId: { type: 'string' } },
          required: ['orderId'],
        },
        input: (value) => {
          const input = record(value);
          return { orderId: text(input.orderId, 'orderId') };
        },
        handle: async (_context, input) => await loadOrder(input.orderId),
      },
    },
  });
}
