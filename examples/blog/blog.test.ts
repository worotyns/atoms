import { assert, assertEquals, assertRejects } from 'asserts';
import { createMemory } from 'atoms';
import {
  createHttpHandler,
  createRpcRouter,
  RpcContext,
  signSession,
} from 'atoms/app';
import { createBlogService } from './blog.ts';
import { Post } from './post.ts';

const context: RpcContext = {
  actor: 'mati',
  scopes: ['blog.read', 'blog.write'],
};

function setup() {
  const store = createMemory('/tmp/atoms-blog');
  const service = createBlogService(store);
  const router = createRpcRouter([service]);

  async function call<T = Post>(method: string, args: unknown): Promise<T> {
    const response = await router(
      { service: 'blog', method, args },
      context,
    );

    if (!response.ok) {
      throw new Error(`${response.error.code}: ${response.error.message}`);
    }

    return response.result as T;
  }

  return { store, service, router, call };
}

Deno.test('blog: create, publish, list and comment', async () => {
  const { call } = setup();

  const draft = await call('create', {
    title: 'Hello Atoms',
    body: 'First post',
    author: 'mati',
    tags: ['deno', 'storage'],
  });

  assertEquals(draft.published, false);
  assertEquals(draft.slug, 'hello-atoms');
  assertEquals(await call<Post[]>('list', {}), []);

  const published = await call('publish', {
    id: draft.identity,
    actor: 'mati',
  });
  assertEquals(published.published, true);

  const posts = await call<Post[]>('list', { tag: 'deno' });
  assertEquals(posts.length, 1);
  assertEquals(posts[0].title, 'Hello Atoms');

  const comment = await call('addComment', {
    postId: draft.identity,
    author: 'anna',
    body: 'Nice one',
  });
  assertEquals(comment.body, 'Nice one');

  const got = await call<{ post: Post; comments: unknown[] }>('get', {
    slug: 'hello-atoms',
  });
  assertEquals(got.post.identity, draft.identity);
  assertEquals(got.comments.length, 1);
});

Deno.test('blog: only the author can edit or publish', async () => {
  const { call } = setup();

  const draft = await call('create', {
    title: 'Private draft',
    body: '...',
    author: 'mati',
  });

  await assertRejects(
    () => call('publish', { id: draft.identity, actor: 'anna' }),
    Error,
    'forbidden',
  );

  await assertRejects(
    () =>
      call('update', {
        id: draft.identity,
        actor: 'anna',
        title: 'hijacked',
      }),
    Error,
    'forbidden',
  );

  const updated = await call('update', {
    id: draft.identity,
    actor: 'mati',
    title: 'Better title',
  });
  assertEquals(updated.title, 'Better title');
});

Deno.test('blog: slug collisions get a suffix and drafts cannot be commented', async () => {
  const { call } = setup();

  const first = await call('create', {
    title: 'Same title',
    body: 'one',
    author: 'mati',
  });
  const second = await call('create', {
    title: 'Same title',
    body: 'two',
    author: 'mati',
  });

  assertEquals(first.slug, 'same-title');
  assertEquals(second.slug, 'same-title-2');

  await assertRejects(
    () =>
      call('addComment', {
        postId: second.identity,
        author: 'anna',
        body: 'too early',
      }),
    Error,
    'unpublished',
  );
});

Deno.test('blog: HTTP adapter carries the session into the service', async () => {
  const { service } = setup();
  const secret = 'blog-http-secret';
  const handler = createHttpHandler({
    services: [service],
    auth: {
      secret,
      audience: 'blog',
      allowOrigins: ['https://app.test'],
    },
  });

  const token = await signSession({
    sub: 'mati',
    scopes: ['blog.read', 'blog.write'],
    aud: 'blog',
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 60,
  }, secret);

  const response = await handler(
    new Request('http://atoms.test/rpc', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        service: 'blog',
        method: 'create',
        args: {
          title: 'Over HTTP',
          body: 'works',
          author: 'mati',
        },
      }),
    }),
  );

  assertEquals(response.status, 200);
  const body = await response.json();
  assertEquals(body.ok, true);
  assertEquals(body.result.slug, 'over-http');
  assert(body.result.identity);
});
