import { Store } from 'atoms';
import { defineService, RpcError, ServiceDefinition } from 'atoms/app';
import {
  boolean,
  integer,
  record,
  text,
  textList,
} from '../shared/validation.ts';
import { Comment, Post } from './post.ts';

function slugify(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'post';
}

export function createBlogService(store: Store): ServiceDefinition {
  const posts = store.collection(Post);
  const comments = store.collection(Comment);

  async function loadPost(identity: string): Promise<Post> {
    try {
      return await posts.get(identity);
    } catch {
      throw new RpcError('not_found', `Post "${identity}" not found`);
    }
  }

  async function findPostByIdentityOrSlug(
    identity: string | undefined,
    slug: string | undefined,
  ): Promise<Post> {
    if (identity) return await loadPost(identity);

    const post = slug
      ? await posts.find({ where: (item) => item.slug === slug })
      : null;

    if (!post) {
      throw new RpcError('not_found', 'Post not found');
    }

    return post;
  }

  async function uniqueSlug(candidate: string): Promise<string> {
    const base = slugify(candidate);
    let slug = base;
    let suffix = 2;

    while (await posts.find({ where: (post) => post.slug === slug })) {
      slug = `${base}-${suffix++}`;
    }

    return slug;
  }

  return defineService({
    name: 'blog',
    description: 'Small blog engine with posts and comments',
    methods: {
      create: {
        description: 'Create a draft post',
        scopes: ['blog.write'],
        schema: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            body: { type: 'string' },
            author: { type: 'string' },
            slug: { type: 'string' },
            tags: { type: 'array', items: { type: 'string' } },
          },
          required: ['title', 'body', 'author'],
        },
        input: (value) => {
          const input = record(value);
          return {
            title: text(input.title, 'title', { max: 200 }),
            body: text(input.body, 'body', { max: 100_000 }),
            author: text(input.author, 'author', { max: 200 }),
            slug: input.slug === undefined
              ? undefined
              : text(input.slug, 'slug', { max: 200 }),
            tags: textList(input.tags, 'tags', { max: 20 }),
          };
        },
        handle: async (_context, input) => {
          const now = new Date();
          const post = Object.assign(new Post(), {
            slug: await uniqueSlug(input.slug ?? input.title),
            title: input.title,
            body: input.body,
            author: input.author,
            tags: input.tags,
            published: false,
            createdAt: now,
            updatedAt: now,
          });

          await posts.save(post);
          return post;
        },
      },

      update: {
        description: 'Update a draft or post (author only)',
        scopes: ['blog.write'],
        schema: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            actor: { type: 'string' },
            title: { type: 'string' },
            body: { type: 'string' },
            tags: { type: 'array', items: { type: 'string' } },
          },
          required: ['id', 'actor'],
        },
        input: (value) => {
          const input = record(value);
          return {
            id: text(input.id, 'id'),
            actor: text(input.actor, 'actor', { max: 200 }),
            title: input.title === undefined
              ? undefined
              : text(input.title, 'title', { max: 200 }),
            body: input.body === undefined
              ? undefined
              : text(input.body, 'body', { max: 100_000 }),
            tags: input.tags === undefined
              ? undefined
              : textList(input.tags, 'tags', { max: 20 }),
          };
        },
        handle: async (_context, input) => {
          const post = await loadPost(input.id);

          if (post.author !== input.actor) {
            throw new RpcError('forbidden', 'Only the author can edit a post');
          }

          if (input.title !== undefined) post.title = input.title;
          if (input.body !== undefined) post.body = input.body;
          if (input.tags !== undefined) post.tags = input.tags;

          post.updatedAt = new Date();
          await posts.save(post);
          return post;
        },
      },

      publish: {
        description: 'Publish a post (author only)',
        scopes: ['blog.write'],
        schema: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            actor: { type: 'string' },
          },
          required: ['id', 'actor'],
        },
        input: (value) => {
          const input = record(value);
          return {
            id: text(input.id, 'id'),
            actor: text(input.actor, 'actor', { max: 200 }),
          };
        },
        handle: async (_context, input) => {
          const post = await loadPost(input.id);

          if (post.author !== input.actor) {
            throw new RpcError('forbidden', 'Only the author can publish');
          }

          post.published = true;
          post.updatedAt = new Date();
          await posts.save(post);
          return post;
        },
      },

      get: {
        description: 'Get a post and its comments by id or slug',
        scopes: ['blog.read'],
        schema: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            slug: { type: 'string' },
          },
        },
        input: (value) => {
          const input = record(value ?? {});
          return {
            id: input.id === undefined ? undefined : text(input.id, 'id'),
            slug: input.slug === undefined
              ? undefined
              : text(input.slug, 'slug', { max: 200 }),
          };
        },
        handle: async (_context, input) => {
          const post = await findPostByIdentityOrSlug(input.id, input.slug);
          const list = await comments.list({
            where: (comment) => comment.postId === post.identity,
            orderBy: (comment) => comment.createdAt,
          });

          return { post, comments: list };
        },
      },

      list: {
        description: 'List posts, newest first',
        scopes: ['blog.read'],
        schema: {
          type: 'object',
          properties: {
            publishedOnly: { type: 'boolean' },
            tag: { type: 'string' },
            author: { type: 'string' },
            limit: { type: 'integer', minimum: 1, maximum: 100 },
          },
        },
        input: (value) => {
          const input = record(value ?? {});
          return {
            publishedOnly: boolean(
              input.publishedOnly,
              'publishedOnly',
              true,
            ),
            tag: input.tag === undefined
              ? undefined
              : text(input.tag, 'tag', { max: 100 }),
            author: input.author === undefined
              ? undefined
              : text(input.author, 'author', { max: 200 }),
            limit: input.limit === undefined
              ? 50
              : integer(input.limit, 'limit', { min: 1, max: 100 }),
          };
        },
        handle: async (_context, input) =>
          await posts.list({
            where: (post) =>
              (!input.publishedOnly || post.published) &&
              (!input.tag || post.tags.includes(input.tag)) &&
              (!input.author || post.author === input.author),
            orderBy: (post) => post.createdAt,
            order: 'desc',
            limit: input.limit,
          }),
      },

      addComment: {
        description: 'Add a comment to a published post',
        scopes: ['blog.write'],
        schema: {
          type: 'object',
          properties: {
            postId: { type: 'string' },
            author: { type: 'string' },
            body: { type: 'string' },
          },
          required: ['postId', 'author', 'body'],
        },
        input: (value) => {
          const input = record(value);
          return {
            postId: text(input.postId, 'postId'),
            author: text(input.author, 'author', { max: 200 }),
            body: text(input.body, 'body', { max: 10_000 }),
          };
        },
        handle: async (_context, input) => {
          const post = await loadPost(input.postId);

          if (!post.published) {
            throw new RpcError(
              'conflict',
              'Cannot comment on an unpublished post',
            );
          }

          const comment = Object.assign(new Comment(), {
            postId: post.identity,
            author: input.author,
            body: input.body,
            createdAt: new Date(),
          });

          await comments.save(comment);
          return comment;
        },
      },

      listComments: {
        description: 'List comments for a post, oldest first',
        scopes: ['blog.read'],
        schema: {
          type: 'object',
          properties: { postId: { type: 'string' } },
          required: ['postId'],
        },
        input: (value) => {
          const input = record(value);
          return { postId: text(input.postId, 'postId') };
        },
        handle: async (_context, input) =>
          await comments.list({
            where: (comment) => comment.postId === input.postId,
            orderBy: (comment) => comment.createdAt,
          }),
      },
    },
  });
}
