export type Identity = string;
export type LinkReference = string;
export type DestructuredValue<T = unknown> =
  | PropertiesOnly<T>
  | LinkReference
  | DestructuredValue<T>[]
  | { [key: string]: DestructuredValue<T> };

/**
 * One document produced by `Atom.destruct()`.
 *
 * `type` is part of the document because it is also part of the file layout:
 * `root/<type>/<identity>.json`. Thanks to that listing a collection is just a
 * prefix scan, both on a normal filesystem and on S3-like storage.
 */
export interface DestructuredAtom {
  identity: Identity;
  type: string;
  value: DestructuredValue;
  /** Present only when the class declares a schema version. */
  version?: number;
}

export interface AtomClassWithDestructor<T = unknown> {
  new (): T;
  /**
   * Optional custom hydrator. When omitted, the store does the equivalent of
   * `Object.assign(new Class(), value)`.
   */
  deserialize?(value: PropertiesOnly<T>): T;
  /** Optional stable name used in paths. Defaults to the class name. */
  readonly type?: string;
  /** Schema version. Defaults to 1. */
  readonly version?: number;
  /** Previous schema class, used to build a migration chain. */
  readonly prev?: AtomClassWithDestructor;
  /**
   * Upgrades a document from `fromVersion` to this class's version. It may be
   * called several times when `prev` points at an older class with its own
   * migration.
   */
  migrate?(
    value: Record<string, unknown>,
    fromVersion: number,
  ): Record<string, unknown> | Promise<Record<string, unknown>>;
}

export interface IAtom<T = unknown> {
  destruct(): DestructuredAtom[];
  identity: Identity;
}

export type Serialized = string;
export type Path = string;

export interface Serializer {
  serialize<T = unknown>(data: T): Promise<Serialized>;
  deserialize<T = unknown>(data: Serialized): Promise<T>;
}

/**
 * Minimal storage contract. `list` takes a prefix, not a directory, because
 * object stores (S3/R2/GCS) only understand prefixes.
 */
export interface StorageDriver {
  set(path: Path, data: Serialized): Promise<void>;
  get(path: Path): Promise<Serialized | undefined>;
  list(prefix: Path): Promise<Path[]>;
  delete(path: Path): Promise<void>;
  has(path: Path): Promise<boolean>;
}

export type PersistOptions = {
  storageDriver: StorageDriver;
  serializer: Serializer;
};

export interface ListOptions<T> {
  /** Client-side predicate, evaluated after deserialization. */
  where?: (item: T) => boolean;
  /** Custom comparator. Ignored when `orderBy` is provided. */
  sort?: (a: T, b: T) => number;
  /** Field or selector to sort by. */
  orderBy?: keyof T | ((item: T) => unknown);
  order?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
}

type PickKeysByValue<Type, Value> = {
  [Key in keyof Type]: Type[Key] extends Value ? Key : never;
}[keyof Type];
type PickProperties<Type, Value> = Pick<Type, PickKeysByValue<Type, Value>>;
type OmitFunctions<Type> = PickProperties<
  Type,
  // deno-lint-ignore ban-types
  Exclude<Type[keyof Type], Function>
>;

type ExtractMapType<T> = T extends Map<infer K, infer V>
  ? Array<[K, OmitFunctions<V>]>
  : T;
type ExtractSetType<T> = T extends Set<infer S> ? Array<OmitFunctions<S>> : T;
type Properties<T> = {
  [K in keyof T]: K extends PickKeysByValue<T, Map<unknown, unknown>>
    ? Properties<ExtractMapType<T[K]>>
    : K extends PickKeysByValue<T, Set<unknown>>
      ? Properties<ExtractSetType<T[K]>>
    : T[K] extends Record<string, Properties<infer Z>> ? Properties<T[K]>
    : T[K];
};

export type PropertiesOnly<T> = PickProperties<
  Properties<T>,
  // deno-lint-ignore ban-types
  Exclude<Properties<T>[keyof Properties<T>], Function>
>;
