import {
  DestructuredAtom,
  DestructuredValue,
  IAtom,
  Identity,
  PropertiesOnly,
} from './interfaces.ts';
import {
  className,
  identity,
  isObject,
  isPlainObject,
  safeIdentity,
  sanitizeType,
  typeName,
} from './utils.ts';

const REF_PREFIX = '<@';

/**
 * Extend this class and, optionally, declare:
 *
 * ```ts
 * static readonly type = 'task';
 * ```
 *
 * The type is the collection name in the storage layout
 * (`root/<type>/<identity>.json`). When omitted, the class name is used.
 */
export abstract class Atom<T = unknown> implements IAtom<T> {
  public readonly identity: Identity = identity();

  static parse<T>(value: unknown): PropertiesOnly<T> {
    if (!isObject(value) || Array.isArray(value)) {
      throw new Error('Cannot parse a non-object atom value');
    }

    return value as PropertiesOnly<T>;
  }

  static isSerializable<T = unknown>(value: unknown): value is IAtom<T> {
    if (!isObject(value)) return false;

    const candidate = value as Partial<IAtom<T>>;
    return typeof candidate.destruct === 'function' &&
      typeof candidate.identity === 'string';
  }

  static typeOf(value: unknown): string {
    return typeName(value);
  }

  static typeOfClass(Class: { type?: string; name?: string }): string {
    return className(Class);
  }

  /** Legacy reference without a type, still readable. */
  static withIdentity(identity: Identity) {
    return `${REF_PREFIX}${identity}`;
  }

  static withRef(identity: Identity, type: string) {
    return `${REF_PREFIX}${sanitizeType(type)}:${safeIdentity(identity)}`;
  }

  static parseRef(
    value: unknown,
  ): { identity: Identity; type?: string } | null {
    if (typeof value !== 'string' || !value.startsWith(REF_PREFIX)) {
      return null;
    }

    const rest = value.slice(REF_PREFIX.length);
    const separator = rest.indexOf(':');

    if (separator === -1) {
      return { identity: rest };
    }

    const type = rest.slice(0, separator);
    return {
      identity: rest.slice(separator + 1),
      type: type ? sanitizeType(type) : undefined,
    };
  }

  public destruct(): DestructuredAtom[] {
    const documents: DestructuredAtom[] = [];
    this.collect(documents, new Set());

    return documents;
  }

  /**
   * Walks the object graph once. Shared children are written only once, and a
   * cycle is represented as a reference instead of recursing forever. Cyclic
   * graphs can be persisted, but restoring them is rejected with a clear error
   * because the current `deserialize` contract cannot hydrate cycles.
   */
  private collect(
    documents: DestructuredAtom[],
    seen: Set<Identity>,
  ): void {
    if (seen.has(this.identity)) return;
    seen.add(this.identity);

    const value = this.snapshotRoot(documents, seen);
    const version = (this.constructor as { version?: unknown }).version;

    documents.push({
      identity: this.identity,
      type: Atom.typeOf(this),
      value,
      ...(typeof version === 'number' ? { version } : {}),
    });
  }

  private snapshotRoot(
    documents: DestructuredAtom[],
    seen: Set<Identity>,
  ): DestructuredValue {
    const temporaryObject: Record<string, DestructuredValue> = {};

    const items = () => {
      if (this instanceof Map || this instanceof Set) {
        return this.entries();
      }

      return Object.entries(this);
    };

    for (const [key, value] of items()) {
      temporaryObject[String(key)] = this.snapshotValue(
        value,
        documents,
        seen,
      );
    }

    return temporaryObject as DestructuredValue;
  }

  private snapshotValue(
    value: unknown,
    documents: DestructuredAtom[],
    seen: Set<Identity>,
  ): DestructuredValue {
    if (Atom.isSerializable(value)) {
      if (value instanceof Atom) {
        value.collect(documents, seen);
      } else if (!seen.has(value.identity)) {
        seen.add(value.identity);
        documents.push(...value.destruct());
      }

      return Atom.withRef(value.identity, Atom.typeOf(value));
    }

    if (Array.isArray(value)) {
      return value.map((item) => this.snapshotValue(item, documents, seen));
    }

    if (value instanceof Set) {
      return Array.from(value).map((item) =>
        this.snapshotValue(item, documents, seen)
      );
    }

    if (value instanceof Map) {
      return Array.from(value.entries()).map(([key, item]) => [
        this.snapshotValue(key, documents, seen),
        this.snapshotValue(item, documents, seen),
      ]);
    }

    if (isPlainObject(value)) {
      const temporaryObject: Record<string, DestructuredValue> = {};

      for (const [key, item] of Object.entries(value)) {
        temporaryObject[key] = this.snapshotValue(
          item,
          documents,
          seen,
        );
      }

      return temporaryObject;
    }

    return value as DestructuredValue;
  }
}
