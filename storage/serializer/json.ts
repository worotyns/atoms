import { Serialized, Serializer } from '../../interfaces.ts';
import { isPlainObject } from '../../utils.ts';

export interface JsonSerializerOptions {
  /** `true` or a number of spaces, like `JSON.stringify`'s third argument. */
  pretty?: boolean | number;
  /** Tag `Date` values as `{ "$date": "..." }`. Enabled by default. */
  dates?: boolean;
}

/**
 * JSON stays JSON: the files are still readable with `jq`, but `Date` values
 * survive a round-trip instead of silently becoming ISO strings.
 */
export function createJson(
  options: JsonSerializerOptions = {},
): Serializer {
  const pretty = options.pretty === true ? 2 : options.pretty || 0;
  const dates = options.dates ?? true;

  return {
    serialize<T = unknown>(data: T): Promise<Serialized> {
      const value = JSON.stringify(
        data,
        dates
          // `Date.toJSON()` runs before the replacer, so inspect the original
          // holder value instead of the already-stringified item.
          ? function (this: Record<string, unknown>, key, item) {
            const original = this[key];
            return original instanceof Date
              ? { $date: original.toISOString() }
              : item;
          }
          : undefined,
        pretty,
      );

      return Promise.resolve(value ?? 'null');
    },

    deserialize<T = unknown>(data: Serialized): Promise<T> {
      return Promise.resolve(
        JSON.parse(
          data,
          dates
            ? (_key, item) => {
              if (
                isPlainObject(item) &&
                typeof item.$date === 'string' &&
                Object.keys(item).length === 1
              ) {
                return new Date(item.$date);
              }

              return item;
            }
            : undefined,
        ) as T,
      );
    },
  };
}

export const json = createJson();
