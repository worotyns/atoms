import { Atom } from '../atom.ts';
import {
  AtomClassWithDestructor,
  DestructuredAtom,
  DestructuredValue,
  IAtom,
  Identity,
  ListOptions,
  Path,
  PropertiesOnly,
  Serializer,
  StorageDriver,
} from '../interfaces.ts';
import {
  compareValues,
  isPlainObject,
  joinPath,
  safeIdentity,
} from '../utils.ts';
import { withKeyLock } from '../utils/keyed_mutex.ts';

function hydrate<T>(
  Class: AtomClassWithDestructor<T>,
  value: PropertiesOnly<T>,
): T {
  return Class.deserialize
    ? Class.deserialize(value)
    : Object.assign(new Class() as object, value as object) as T;
}

export class AtomNotFoundError extends Error {
  constructor(
    public readonly identity: Identity,
    public readonly path: Path,
  ) {
    super(`Atom "${identity}" not found at "${path}"`);
    this.name = 'AtomNotFoundError';
  }
}

export interface StoreOptions {
  root: Path;
  driver: StorageDriver;
  serializer: Serializer;
  /** File suffix used for documents. Defaults to `.json`. */
  extension?: string;
  /**
   * Known classes by type. Registering them lets the store migrate nested
   * documents before the parent deserializes them.
   */
  types?:
    | Record<string, AtomClassWithDestructor>
    | AtomClassWithDestructor[];
}

export interface GcOptions {
  /**
   * Defaults to true. A dry run returns what would be removed without touching
   * anything, which is the safe default for a filesystem full of user data.
   */
  dryRun?: boolean;
}

export interface GcResult {
  dryRun: boolean;
  roots: Identity[];
  kept: Path[];
  deleted: Path[];
}

interface Reference {
  identity: Identity;
  type?: string;
}

/**
 * A tiny document store on top of a key/value/prefix driver.
 *
 * Layout:
 *   root/<type>/<identity>.json
 *
 * The type directory is what makes listing cheap: it is one prefix scan, not
 * "read every file and guess what is inside".
 */
export class Store {
  private readonly root: Path;
  private readonly driver: StorageDriver;
  private readonly serializer: Serializer;
  private readonly extension: string;
  private readonly types = new Map<string, AtomClassWithDestructor>();

  constructor(options: StoreOptions) {
    this.root = options.root === '/' ? '/' : options.root.replace(/\/+$/, '');
    this.driver = options.driver;
    this.serializer = options.serializer;
    this.extension = options.extension ?? '.json';

    // Keep the old, pleasant destructuring API working:
    // const { persist, restore } = createMemory();
    this.bindMethods();

    if (Array.isArray(options.types)) {
      for (const Class of options.types) this.register(Class);
    } else if (options.types) {
      for (const Class of Object.values(options.types)) this.register(Class);
    }
  }

  register<T>(Class: AtomClassWithDestructor<T>): this {
    this.types.set(
      Atom.typeOfClass(Class),
      Class as unknown as AtomClassWithDestructor,
    );
    return this;
  }

  private bindMethods(): void {
    for (const name of Object.getOwnPropertyNames(Store.prototype)) {
      if (name === 'constructor') continue;

      const descriptor = Object.getOwnPropertyDescriptor(
        Store.prototype,
        name,
      );

      if (typeof descriptor?.value !== 'function') continue;

      (this as unknown as Record<string, unknown>)[name] = descriptor.value
        .bind(this);
    }
  }

  private documentPath(
    identity: Identity,
    type: string,
  ): Path {
    return joinPath(
      this.root,
      type,
      `${safeIdentity(identity)}${this.extension}`,
    );
  }

  private legacyPath(identity: Identity): Path {
    return joinPath(this.root, safeIdentity(identity));
  }

  private typePrefix(type: string): Path {
    return joinPath(this.root, type);
  }

  private rootMarkerPath(identity: Identity, type: string): Path {
    return joinPath(
      this.root,
      '.meta',
      'roots',
      type,
      `${safeIdentity(identity)}${this.extension}`,
    );
  }

  private rootMarkerPrefix(): Path {
    return joinPath(this.root, '.meta', 'roots');
  }

  private relativePath(path: Path): Path {
    if (!this.root || this.root === '.') {
      return path.replace(/^\.\//, '');
    }

    const prefix = this.root.endsWith('/') ? this.root : `${this.root}/`;
    return path.startsWith(prefix) ? path.slice(prefix.length) : path;
  }

  private isManagedDocumentPath(path: Path): boolean {
    if (!this.isDocumentPath(path)) return false;

    return !this.relativePath(path).startsWith('.meta/');
  }

  private isDocumentPath(path: Path): boolean {
    return path.endsWith(this.extension) && !path.endsWith('.tmp');
  }

  /**
   * Persists the whole object graph. Children are written before their parent,
   * so a crash can leave an orphaned child but never a parent pointing at a
   * document that was not written yet.
   */
  persist<T = unknown>(object: IAtom<T>): Promise<void> {
    return withKeyLock(this.root, () => this.persistUnlocked(object));
  }

  private async persistUnlocked<T = unknown>(
    object: IAtom<T>,
  ): Promise<void> {
    this.registerObject(object);

    const documents = new Map<string, DestructuredAtom>();

    for (const document of object.destruct()) {
      documents.set(`${document.type}:${document.identity}`, document);
    }

    const all = [...documents.values()];
    const parent = all.filter((document) =>
      document.identity === object.identity
    );
    const children = all.filter((document) =>
      document.identity !== object.identity
    );

    for (const document of [...children, ...parent]) {
      const path = this.documentPath(document.identity, document.type);
      const value = document.version !== undefined &&
          isPlainObject(document.value)
        ? { ...document.value, $version: document.version }
        : document.value;
      const data = await this.serializer.serialize(value);
      await this.driver.set(path, data);
    }

    const type = Atom.typeOf(object);
    await this.driver.set(
      this.rootMarkerPath(object.identity, type),
      await this.serializer.serialize({
        identity: object.identity,
        type,
      }),
    );
  }

  private registerObject(object: IAtom<unknown>): void {
    const Class = object.constructor as unknown as AtomClassWithDestructor;

    if (typeof Class?.deserialize === 'function') {
      this.register(Class);
    }
  }

  async restore<T>(
    identityOrObject: Identity | IAtom<T>,
    Class: AtomClassWithDestructor<T>,
  ): Promise<T> {
    this.register(Class);

    const identity = typeof identityOrObject === 'string'
      ? identityOrObject
      : identityOrObject.identity;

    const type = Atom.typeOfClass(Class);
    const path = this.documentPath(identity, type);
    let raw = await this.driver.get(path);

    if (raw === undefined) {
      raw = await this.driver.get(this.legacyPath(identity));
    }

    if (raw === undefined) {
      throw new AtomNotFoundError(identity, path);
    }

    const parsed = await this.serializer.deserialize<DestructuredValue<T>>(
      raw,
    );
    const migrated = await this.migrateValue(parsed, Class);
    const resolved = await this.resolve(
      migrated as DestructuredValue,
      new Map(),
      new Set([identity]),
    );

    return hydrate(Class, resolved as PropertiesOnly<T>);
  }

  async getOrNull<T>(
    identityOrObject: Identity | IAtom<T>,
    Class: AtomClassWithDestructor<T>,
  ): Promise<T | null> {
    try {
      return await this.restore(identityOrObject, Class);
    } catch (error) {
      if (error instanceof AtomNotFoundError) return null;
      throw error;
    }
  }

  async has<T>(
    identityOrObject: Identity | IAtom<T>,
    Class: AtomClassWithDestructor<T>,
  ): Promise<boolean> {
    const identity = typeof identityOrObject === 'string'
      ? identityOrObject
      : identityOrObject.identity;
    const type = Atom.typeOfClass(Class);

    return await this.driver.has(this.documentPath(identity, type)) ||
      await this.driver.has(this.legacyPath(identity));
  }

  remove<T>(
    identityOrObject: Identity | IAtom<T>,
    Class: AtomClassWithDestructor<T>,
  ): Promise<void> {
    const identity = typeof identityOrObject === 'string'
      ? identityOrObject
      : identityOrObject.identity;
    const type = Atom.typeOfClass(Class);

    return withKeyLock(this.root, async () => {
      await this.driver.delete(this.documentPath(identity, type));
      await this.driver.delete(this.legacyPath(identity));
      await this.driver.delete(this.rootMarkerPath(identity, type));
    });
  }

  async *iterate<T>(
    Class: AtomClassWithDestructor<T>,
    options: Pick<ListOptions<T>, 'where'> = {},
  ): AsyncGenerator<T, void, unknown> {
    const type = Atom.typeOfClass(Class);
    const paths = (await this.driver.list(this.typePrefix(type)))
      .filter((path) => this.isDocumentPath(path))
      .sort();

    for (const path of paths) {
      const item = await this.restoreAt<T>(path, Class);
      if (item === null) continue;
      if (options.where && !options.where(item)) continue;
      yield item;
    }
  }

  async list<T>(
    Class: AtomClassWithDestructor<T>,
    options: ListOptions<T> = {},
  ): Promise<T[]> {
    const items: T[] = [];

    for await (const item of this.iterate(Class, { where: options.where })) {
      items.push(item);
    }

    if (options.orderBy !== undefined) {
      const selector = typeof options.orderBy === 'function'
        ? options.orderBy
        : (item: T) => item[options.orderBy as keyof T];

      items.sort((a, b) => {
        const result = compareValues(selector(a), selector(b));
        return options.order === 'desc' ? -result : result;
      });
    } else if (options.sort) {
      items.sort(options.sort);
    }

    const offset = Math.max(0, options.offset ?? 0);
    const limit = options.limit === undefined
      ? undefined
      : Math.max(0, options.limit);

    return items.slice(
      offset,
      limit === undefined ? undefined : offset + limit,
    );
  }

  async find<T>(
    Class: AtomClassWithDestructor<T>,
    options: ListOptions<T> = {},
  ): Promise<T | null> {
    const [item] = await this.list(Class, { ...options, limit: 1 });
    return item ?? null;
  }

  async count<T>(
    Class: AtomClassWithDestructor<T>,
    options: Pick<ListOptions<T>, 'where'> = {},
  ): Promise<number> {
    let count = 0;

    for await (const _ of this.iterate(Class, options)) {
      count++;
    }

    return count;
  }

  async ids<T>(Class: AtomClassWithDestructor<T>): Promise<Identity[]> {
    const prefix = this.typePrefix(Atom.typeOfClass(Class));
    const paths = (await this.driver.list(prefix))
      .filter((path) => this.isDocumentPath(path))
      .sort();

    return paths.map((path) => {
      const file = path.slice(path.lastIndexOf('/') + 1);
      return file.slice(0, file.length - this.extension.length);
    });
  }

  /**
   * Mark-and-sweep GC. Any atom persisted directly is a root; everything
   * reachable through references from those roots is kept. Documents that are
   * no longer reachable are removed.
   *
   * Diagnostics are returned even for a dry run. By default nothing is deleted.
   */
  gc(options: GcOptions = {}): Promise<GcResult> {
    const dryRun = options.dryRun ?? true;

    return withKeyLock(this.root, async () => {
      const roots = await this.readRoots();

      // Never turn an empty store (or a store written by old code without root
      // markers) into "delete everything".
      if (roots.length === 0) {
        return { dryRun, roots: [], kept: [], deleted: [] };
      }

      const visited = new Set<string>();
      const kept: Path[] = [];
      const queue: Reference[] = [...roots];

      while (queue.length > 0) {
        const reference = queue.shift()!;
        const key = this.referenceKey(reference);
        if (visited.has(key)) continue;

        const path = reference.type
          ? this.documentPath(reference.identity, reference.type)
          : this.legacyPath(reference.identity);
        const raw = await this.driver.get(path);
        if (raw === undefined) continue;

        visited.add(key);
        kept.push(path);

        const parsed = await this.serializer.deserialize<DestructuredValue>(
          raw,
        );
        this.collectReferences(parsed, queue);
      }

      const all = (await this.driver.list(this.root))
        .filter((path) => this.isManagedDocumentPath(path));
      const deleted = all.filter((path) => !visited.has(this.pathKey(path)));

      if (!dryRun) {
        for (const path of deleted) {
          await this.driver.delete(path);
        }
      }

      return {
        dryRun,
        roots: roots.map((root) => root.identity),
        kept,
        deleted,
      };
    });
  }

  private async readRoots(): Promise<Reference[]> {
    const roots = new Map<string, Reference>();
    const paths = (await this.driver.list(this.rootMarkerPrefix()))
      .filter((path) => this.isDocumentPath(path));

    for (const path of paths) {
      const raw = await this.driver.get(path);
      if (raw === undefined) continue;

      const marker = await this.serializer.deserialize<{
        identity?: unknown;
        type?: unknown;
      }>(raw);

      if (
        typeof marker.identity === 'string' &&
        typeof marker.type === 'string'
      ) {
        const reference = {
          identity: marker.identity,
          type: marker.type,
        };
        roots.set(this.referenceKey(reference), reference);
      }
    }

    return [...roots.values()];
  }

  private referenceKey(reference: Reference): string {
    return `${reference.type ?? 'legacy'}:${reference.identity}`;
  }

  private pathKey(path: Path): string {
    const relative = this.relativePath(path);

    if (!relative.endsWith(this.extension)) {
      return `legacy:${relative}`;
    }

    const withoutExtension = relative.slice(
      0,
      relative.length - this.extension.length,
    );
    const firstSlash = withoutExtension.indexOf('/');

    if (firstSlash === -1) {
      return `legacy:${withoutExtension}`;
    }

    const type = withoutExtension.slice(0, firstSlash);
    const identity = withoutExtension.slice(
      withoutExtension.lastIndexOf('/') + 1,
    );

    return `${type}:${identity}`;
  }

  private collectReferences(
    value: DestructuredValue,
    references: Reference[],
  ): void {
    if (typeof value === 'string') {
      const reference = Atom.parseRef(value);
      if (reference) references.push(reference);
      return;
    }

    if (Array.isArray(value)) {
      for (const item of value) this.collectReferences(item, references);
      return;
    }

    if (isPlainObject(value)) {
      for (const item of Object.values(value)) {
        this.collectReferences(
          item as DestructuredValue,
          references,
        );
      }
    }
  }

  /**
   * Read-modify-write with an in-process lock, so two `update()` calls in the
   * same app do not overwrite each other.
   */
  update<T>(
    identityOrObject: Identity | IAtom<T>,
    Class: AtomClassWithDestructor<T>,
    callback: (object: T) => void | Promise<void>,
  ): Promise<T>;
  update<T>(
    identityOrObject: Identity | IAtom<T>,
    Class: AtomClassWithDestructor<T>,
    patch: Partial<T>,
  ): Promise<T>;
  update<T>(
    identityOrObject: Identity | IAtom<T>,
    Class: AtomClassWithDestructor<T>,
    callbackOrPatch: ((object: T) => void | Promise<void>) | Partial<T>,
  ): Promise<T> {
    const identity = typeof identityOrObject === 'string'
      ? identityOrObject
      : identityOrObject.identity;

    return withKeyLock(this.root, async () => {
      const object = await this.restore(identity, Class);

      if (typeof callbackOrPatch === 'function') {
        await callbackOrPatch(object);
      } else {
        Object.assign(object as object, callbackOrPatch);
      }

      await this.persistUnlocked(object as unknown as IAtom<T>);
      return object;
    });
  }

  collection<T>(Class: AtomClassWithDestructor<T>): Collection<T> {
    return new Collection(this, Class);
  }

  private async restoreAt<T>(
    path: Path,
    Class: AtomClassWithDestructor<T>,
  ): Promise<T | null> {
    this.register(Class);

    const raw = await this.driver.get(path);
    if (raw === undefined) return null;

    const parsed = await this.serializer.deserialize<DestructuredValue<T>>(
      raw,
    );
    const migrated = await this.migrateValue(parsed, Class);
    const resolved = await this.resolve(
      migrated as DestructuredValue,
      new Map(),
      new Set(),
    );

    return hydrate(Class, resolved as PropertiesOnly<T>);
  }

  private migrationChain(
    Class: AtomClassWithDestructor,
  ): AtomClassWithDestructor[] {
    const chain: AtomClassWithDestructor[] = [];
    const seen = new Set<AtomClassWithDestructor>();
    let current: AtomClassWithDestructor | undefined = Class;

    while (current && !seen.has(current)) {
      seen.add(current);
      chain.unshift(current);
      current = current.prev;
    }

    return chain.sort((a, b) => (a.version ?? 1) - (b.version ?? 1));
  }

  /**
   * Strips `$version` and runs the migration chain from the document version to
   * the class version. The chain is built with `static prev = PreviousClass`.
   */
  private async migrateValue(
    value: unknown,
    Class?: AtomClassWithDestructor,
  ): Promise<unknown> {
    if (!isPlainObject(value)) return value;

    const { $version, ...data } = value;
    const from = typeof $version === 'number' ? $version : 1;

    if (!Class) return data;

    const target = Class.version ?? 1;

    if (from > target) {
      throw new Error(
        `Document version ${from} is newer than "${
          Atom.typeOfClass(Class)
        }" version ${target}. ` +
          `Refusing to load data that this code does not understand.`,
      );
    }

    if (from === target) return data;

    const chain = this.migrationChain(Class);
    let current = data;
    let at = from;

    for (const step of chain) {
      const version = step.version ?? 1;
      if (version <= at) continue;

      if (!step.migrate) {
        throw new Error(
          `Cannot migrate "${
            Atom.typeOfClass(Class)
          }" from version ${at} to ${version}: ` +
            `missing static migrate(value, fromVersion) on "${
              Atom.typeOfClass(step)
            }".`,
        );
      }

      current = (await step.migrate(current, at)) ?? current;
      at = version;
    }

    return current;
  }

  /**
   * Resolves `<@type:identity` references recursively. This is what makes deep
   * graphs (board -> task -> comment) work instead of only the first level.
   */
  private async resolve(
    value: DestructuredValue,
    cache: Map<Identity, unknown>,
    stack: Set<Identity>,
  ): Promise<unknown> {
    if (typeof value === 'string') {
      const reference = Atom.parseRef(value);
      if (!reference) return value;

      if (cache.has(reference.identity)) {
        return cache.get(reference.identity);
      }

      if (stack.has(reference.identity)) {
        throw new Error(
          `Cyclic reference detected at atom "${reference.identity}". ` +
            `Persisting cycles works, but restoring them is not supported yet.`,
        );
      }

      stack.add(reference.identity);

      try {
        const candidates: Path[] = [];

        if (reference.type) {
          candidates.push(
            this.documentPath(reference.identity, reference.type),
          );
        }
        candidates.push(this.legacyPath(reference.identity));

        let raw: string | undefined;

        for (const path of candidates) {
          raw = await this.driver.get(path);
          if (raw !== undefined) break;
        }

        if (raw === undefined) {
          throw new AtomNotFoundError(
            reference.identity,
            candidates[0] ?? this.legacyPath(reference.identity),
          );
        }

        const parsed = await this.serializer.deserialize<DestructuredValue>(
          raw,
        );
        const Class = reference.type
          ? this.types.get(reference.type)
          : undefined;
        const migrated = await this.migrateValue(parsed, Class);
        const resolved = await this.resolve(
          migrated as DestructuredValue,
          cache,
          stack,
        );
        cache.set(reference.identity, resolved);

        return resolved;
      } finally {
        stack.delete(reference.identity);
      }
    }

    if (Array.isArray(value)) {
      const resolved: unknown[] = [];

      for (const item of value) {
        resolved.push(await this.resolve(item, cache, stack));
      }

      return resolved;
    }

    if (isPlainObject(value)) {
      const resolved: Record<string, unknown> = {};

      for (const [key, item] of Object.entries(value)) {
        resolved[key] = await this.resolve(
          item as DestructuredValue,
          cache,
          stack,
        );
      }

      return resolved;
    }

    return value;
  }
}

/**
 * Ergonomic facade for one collection:
 *
 * ```ts
 * const tasks = store.collection(Task);
 * await tasks.save(task);
 * const open = await tasks.list({ where: (task) => !task.completed });
 * ```
 */
export class Collection<T> {
  constructor(
    private readonly store: Store,
    private readonly Class: AtomClassWithDestructor<T>,
  ) {}

  async save(object: IAtom<T>): Promise<T> {
    await this.store.persist(object);
    return object as unknown as T;
  }

  put(object: IAtom<T>): Promise<T> {
    return this.save(object);
  }

  get(identity: Identity | IAtom<T>): Promise<T> {
    return this.store.restore(identity, this.Class);
  }

  getOrNull(identity: Identity | IAtom<T>): Promise<T | null> {
    return this.store.getOrNull(identity, this.Class);
  }

  has(identity: Identity | IAtom<T>): Promise<boolean> {
    return this.store.has(identity, this.Class);
  }

  remove(identity: Identity | IAtom<T>): Promise<void> {
    return this.store.remove(identity, this.Class);
  }

  list(options: ListOptions<T> = {}): Promise<T[]> {
    return this.store.list(this.Class, options);
  }

  all(): Promise<T[]> {
    return this.list();
  }

  find(options: ListOptions<T> = {}): Promise<T | null> {
    return this.store.find(this.Class, options);
  }

  first(options: ListOptions<T> = {}): Promise<T | null> {
    return this.find(options);
  }

  count(options: Pick<ListOptions<T>, 'where'> = {}): Promise<number> {
    return this.store.count(this.Class, options);
  }

  ids(): Promise<Identity[]> {
    return this.store.ids(this.Class);
  }

  update(object: IAtom<T>): Promise<T>;
  update(
    identity: Identity | IAtom<T>,
    callback: (object: T) => void | Promise<void>,
  ): Promise<T>;
  update(
    identity: Identity | IAtom<T>,
    patch: Partial<T>,
  ): Promise<T>;
  update(
    identity: Identity | IAtom<T>,
    callbackOrPatch?: ((object: T) => void | Promise<void>) | Partial<T>,
  ): Promise<T> {
    if (callbackOrPatch === undefined) {
      if (typeof identity === 'string') {
        throw new Error('update(id) requires a callback or patch');
      }

      return this.save(identity);
    }

    if (typeof callbackOrPatch === 'function') {
      return this.store.update(identity, this.Class, callbackOrPatch);
    }

    return this.store.update(identity, this.Class, callbackOrPatch);
  }

  iterate(
    options: Pick<ListOptions<T>, 'where'> = {},
  ): AsyncGenerator<T, void, unknown> {
    return this.store.iterate(this.Class, options);
  }
}
