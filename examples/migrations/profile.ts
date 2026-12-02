import { Atom, PropertiesOnly } from 'atoms';

/**
 * Four schema versions with three field renames:
 *
 *   name -> fullName -> displayName -> handle
 *
 * Each class owns the migration from the previous version. `static prev`
 * builds the chain; the store runs it before `deserialize`.
 */
export class ProfileV1 extends Atom<ProfileV1> {
  static readonly type = 'profile';
  static readonly version = 1;

  public name = '';
  public email = '';

  static deserialize(value: PropertiesOnly<ProfileV1>): ProfileV1 {
    return Object.assign(new ProfileV1(), value);
  }
}

export class ProfileV2 extends Atom<ProfileV2> {
  static readonly type = 'profile';
  static readonly version = 2;
  static readonly prev = ProfileV1;

  public fullName = '';
  public email = '';

  static migrate(
    value: Record<string, unknown>,
    fromVersion: number,
  ): Record<string, unknown> {
    if (fromVersion < 2) {
      value.fullName = value.name;
      delete value.name;
    }

    return value;
  }

  static deserialize(value: PropertiesOnly<ProfileV2>): ProfileV2 {
    return Object.assign(new ProfileV2(), value);
  }
}

export class ProfileV3 extends Atom<ProfileV3> {
  static readonly type = 'profile';
  static readonly version = 3;
  static readonly prev = ProfileV2;

  public displayName = '';
  public email = '';

  static migrate(
    value: Record<string, unknown>,
    fromVersion: number,
  ): Record<string, unknown> {
    if (fromVersion < 3) {
      value.displayName = value.fullName;
      delete value.fullName;
    }

    return value;
  }

  static deserialize(value: PropertiesOnly<ProfileV3>): ProfileV3 {
    return Object.assign(new ProfileV3(), value);
  }
}

export class ProfileV4 extends Atom<ProfileV4> {
  static readonly type = 'profile';
  static readonly version = 4;
  static readonly prev = ProfileV3;

  public handle = '';
  public email = '';

  static migrate(
    value: Record<string, unknown>,
    fromVersion: number,
  ): Record<string, unknown> {
    if (fromVersion < 4) {
      value.handle = value.displayName;
      delete value.displayName;
    }

    return value;
  }

  static deserialize(value: PropertiesOnly<ProfileV4>): ProfileV4 {
    return Object.assign(new ProfileV4(), value);
  }
}
