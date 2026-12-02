export function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Expected an object');
  }

  return value as Record<string, unknown>;
}

export function text(
  value: unknown,
  field: string,
  options: { min?: number; max?: number } = {},
): string {
  if (typeof value !== 'string') {
    throw new Error(`${field} must be a string`);
  }

  const trimmed = value.trim();
  const min = options.min ?? 1;
  const max = options.max ?? 10_000;

  if (trimmed.length < min) {
    throw new Error(`${field} must be at least ${min} characters`);
  }
  if (trimmed.length > max) {
    throw new Error(`${field} must be at most ${max} characters`);
  }

  return trimmed;
}

export function integer(
  value: unknown,
  field: string,
  options: { min?: number; max?: number } = {},
): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new Error(`${field} must be an integer`);
  }

  const min = options.min ?? Number.MIN_SAFE_INTEGER;
  const max = options.max ?? Number.MAX_SAFE_INTEGER;

  if (value < min || value > max) {
    throw new Error(`${field} must be between ${min} and ${max}`);
  }

  return value;
}

export function optionalText(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }

  return text(value, 'value');
}

export function boolean(
  value: unknown,
  field: string,
  defaultValue = false,
): boolean {
  if (value === undefined) return defaultValue;
  if (typeof value !== 'boolean') {
    throw new Error(`${field} must be a boolean`);
  }

  return value;
}

export function textList(
  value: unknown,
  field: string,
  options: { max?: number; unique?: boolean } = {},
): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new Error(`${field} must be an array of strings`);
  }

  const max = options.max ?? 50;
  if (value.length > max) {
    throw new Error(`${field} must contain at most ${max} items`);
  }

  const items = value.map((item, index) =>
    text(item, `${field}[${index}]`, { max: 200 })
  );

  return options.unique === false ? items : [...new Set(items)];
}

export function isoDate(value: unknown, field: string): Date {
  if (value === undefined) return new Date();

  const date = value instanceof Date
    ? value
    : new Date(value as string | number);

  if (Number.isNaN(date.getTime())) {
    throw new Error(`${field} must be a valid date`);
  }

  return date;
}
